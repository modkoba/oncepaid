#![no_std]
//! OncePaid: aid agencies catch double payments to the same household
//! without telling each other who they help.
//!
//! The contract never sees a name, phone or ID. It sees a `Tag`: a code that
//! two agencies can only compute together, and that changes every round.
//! A second payment to the same tag is held for people to review, never rejected
//! automatically.

mod types;
pub use types::*;

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, Address, Env, IntoVal, TryFromVal, Val, Vec,
};

/// Keeps a batch well inside the network's per-transaction limits.
pub const MAX_BATCH: u32 = 20;

#[contract]
pub struct OncePaid;

#[contractimpl]
impl OncePaid {
    pub fn __constructor(env: Env, agencies: Vec<Address>, token: Address) -> Result<(), Error> {
        let mut unique: Vec<Address> = Vec::new(&env);
        for a in agencies.iter() {
            if !unique.contains(&a) {
                unique.push_back(a);
            }
        }
        if unique.len() < 2 || unique.len() != agencies.len() {
            return Err(Error::NeedTwoAgencies);
        }
        env.storage().instance().set(&Key::Agencies, &agencies);
        env.storage().instance().set(&Key::Token, &token);
        Ok(())
    }

    /// Add money to an agency's own balance.
    pub fn fund(env: Env, agency: Address, amount: i128) -> Result<(), Error> {
        authorize(&env, &agency)?;
        check_amount(amount)?;
        if !send(&env, &agency, &env.current_contract_address(), amount) {
            return Err(Error::WalletTooLow);
        }
        set_balance(&env, &agency, balance(&env, &agency) + amount);
        Ok(())
    }

    /// Take back money that is neither spent nor held for review.
    pub fn withdraw(env: Env, agency: Address, amount: i128) -> Result<(), Error> {
        authorize(&env, &agency)?;
        check_amount(amount)?;
        spend(&env, &agency, amount)?;
        pay_out(&env, &agency, amount)
    }

    /// Pay households. Anyone another agency already served is held, not paid.
    /// Submitting the same household again is safe: it returns `Repeat`.
    /// A wallet that cannot receive the token returns `Unpayable` and nothing is recorded for it.
    pub fn pay(env: Env, agency: Address, round: u32, payments: Vec<Payment>) -> Result<Vec<Outcome>, Error> {
        authorize(&env, &agency)?;
        check_batch(payments.len())?;
        use_round(&env, &agency, round)?;
        let mut stats = stats(&env, round);
        let mut outcomes = Vec::new(&env);
        for p in payments.iter() {
            check_amount(p.amount)?;
            let outcome = pay_one(&env, &agency, round, &p, &mut stats)?;
            Served { round, agency: agency.clone(), tag: p.tag, amount: p.amount, outcome }.publish(&env);
            outcomes.push_back(outcome);
        }
        write(&env, &Key::Stats(round), &stats);
        Ok(outcomes)
    }

    /// Reserve households that will be paid by another system, such as the
    /// Stellar Disbursement Platform. Pay only those that return `Recorded`.
    pub fn record(env: Env, agency: Address, round: u32, records: Vec<Record>) -> Result<Vec<Outcome>, Error> {
        authorize(&env, &agency)?;
        check_batch(records.len())?;
        use_round(&env, &agency, round)?;
        let mut stats = stats(&env, round);
        let mut outcomes = Vec::new(&env);
        for r in records.iter() {
            check_amount(r.amount)?;
            let key = Key::Claim(round, r.tag.clone());
            let outcome = match read::<Claim>(&env, &key) {
                None => {
                    write(&env, &key, &Claim { agency: agency.clone(), amount: r.amount, external: true });
                    stats.recorded_count += 1;
                    stats.recorded_total += r.amount;
                    Outcome::Recorded
                }
                Some(c) if c.agency == agency => Outcome::Repeat,
                Some(_) => {
                    stats.blocked_count += 1;
                    stats.blocked_total += r.amount;
                    Outcome::Duplicate
                }
            };
            Served { round, agency: agency.clone(), tag: r.tag, amount: r.amount, outcome }.publish(&env);
            outcomes.push_back(outcome);
        }
        write(&env, &Key::Stats(round), &stats);
        Ok(outcomes)
    }

    /// Decide on a held payment. Both agencies must approve to release it.
    /// Either can decline, which returns the money to the holding agency.
    pub fn review(
        env: Env,
        reviewer: Address,
        round: u32,
        tag: Tag,
        holder: Address,
        approve: bool,
    ) -> Result<HoldStatus, Error> {
        authorize(&env, &reviewer)?;
        let key = Key::Hold(round, tag.clone(), holder.clone());
        let mut hold: Hold = read(&env, &key).ok_or(Error::NoSuchHold)?;
        if hold.status != HoldStatus::Pending {
            return Err(Error::AlreadyDecided);
        }
        let approved = if reviewer == holder {
            &mut hold.holder_approved
        } else if reviewer == hold.first_agency {
            &mut hold.first_approved
        } else {
            return Err(Error::NotYourHold);
        };
        if approve && *approved {
            return Err(Error::AlreadyApproved);
        }
        *approved = approve;

        let mut stats = stats(&env, round);
        if !approve {
            hold.status = HoldStatus::Declined;
            stats.declined_count += 1;
            stats.declined_total += hold.amount;
            set_balance(&env, &holder, balance(&env, &holder) + hold.amount);
        } else if hold.holder_approved && hold.first_approved {
            hold.status = HoldStatus::Released;
            stats.released_count += 1;
            stats.released_total += hold.amount;
        }
        write(&env, &key, &hold);
        write(&env, &Key::Stats(round), &stats);
        if hold.status == HoldStatus::Released {
            pay_out(&env, &hold.to, hold.amount)?;
        }
        Reviewed { round, reviewer, tag, approved: approve, status: hold.status }.publish(&env);
        Ok(hold.status)
    }

    pub fn agencies(env: Env) -> Vec<Address> {
        env.storage().instance().get(&Key::Agencies).unwrap()
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&Key::Token).unwrap()
    }

    pub fn balance(env: Env, agency: Address) -> i128 {
        balance(&env, &agency)
    }

    /// The highest round this agency has used, or 0. Two agencies on different rounds cannot see each other's payments.
    pub fn last_round(env: Env, agency: Address) -> u32 {
        last_round(&env, &agency)
    }

    pub fn claim(env: Env, round: u32, tag: Tag) -> Option<Claim> {
        env.storage().persistent().get(&Key::Claim(round, tag))
    }

    pub fn hold(env: Env, round: u32, tag: Tag, holder: Address) -> Option<Hold> {
        env.storage().persistent().get(&Key::Hold(round, tag, holder))
    }

    /// List holds in the order they were created.
    pub fn holds(env: Env, round: u32, start: u32, limit: u32) -> Vec<HoldRef> {
        let count = stats(&env, round).held_count;
        let end = start.saturating_add(limit.min(MAX_BATCH)).min(count);
        let mut out = Vec::new(&env);
        for n in start..end {
            out.push_back(env.storage().persistent().get(&Key::HoldAt(round, n)).unwrap());
        }
        out
    }

    pub fn stats(env: Env, round: u32) -> Stats {
        stats(&env, round)
    }
}

fn pay_one(env: &Env, agency: &Address, round: u32, p: &Payment, stats: &mut Stats) -> Result<Outcome, Error> {
    let claim_key = Key::Claim(round, p.tag.clone());
    match read::<Claim>(env, &claim_key) {
        None => {
            spend(env, agency, p.amount)?;
            // One closed wallet must not stop the rest of the batch.
            if pay_out(env, &p.to, p.amount).is_err() {
                set_balance(env, agency, balance(env, agency) + p.amount);
                return Ok(Outcome::Unpayable);
            }
            write(env, &claim_key, &Claim { agency: agency.clone(), amount: p.amount, external: false });
            stats.paid_count += 1;
            stats.paid_total += p.amount;
            Ok(Outcome::Paid)
        }
        Some(claim) if claim.agency == *agency => Ok(Outcome::Repeat),
        Some(claim) => {
            let hold_key = Key::Hold(round, p.tag.clone(), agency.clone());
            if env.storage().persistent().has(&hold_key) {
                return Ok(Outcome::Repeat);
            }
            spend(env, agency, p.amount)?;
            let hold = Hold {
                to: p.to.clone(),
                amount: p.amount,
                first_agency: claim.agency,
                holder_approved: false,
                first_approved: false,
                status: HoldStatus::Pending,
            };
            write(env, &hold_key, &hold);
            let pointer = HoldRef { tag: p.tag.clone(), holder: agency.clone() };
            write(env, &Key::HoldAt(round, stats.held_count), &pointer);
            stats.held_count += 1;
            stats.held_total += p.amount;
            Ok(Outcome::Held)
        }
    }
}

fn authorize(env: &Env, agency: &Address) -> Result<(), Error> {
    agency.require_auth();
    let agencies: Vec<Address> = env.storage().instance().get(&Key::Agencies).unwrap();
    if !agencies.contains(agency) {
        return Err(Error::NotAnAgency);
    }
    let ttl = env.storage().max_ttl();
    env.storage().instance().extend_ttl(ttl / 2, ttl);
    Ok(())
}

fn last_round(env: &Env, agency: &Address) -> u32 {
    env.storage().persistent().get(&Key::LastRound(agency.clone())).unwrap_or(0)
}

/// A mistyped round would silently miss every duplicate, so nobody can skip ahead.
fn use_round(env: &Env, agency: &Address, round: u32) -> Result<(), Error> {
    let agencies: Vec<Address> = env.storage().instance().get(&Key::Agencies).unwrap();
    let latest = agencies.iter().map(|a| last_round(env, &a)).max().unwrap_or(0);
    if round == 0 || round > latest.saturating_add(1) {
        return Err(Error::BadRound);
    }
    if round > last_round(env, agency) {
        write(env, &Key::LastRound(agency.clone()), &round);
    }
    Ok(())
}

fn check_amount(amount: i128) -> Result<(), Error> {
    if amount > 0 { Ok(()) } else { Err(Error::BadAmount) }
}

fn check_batch(len: u32) -> Result<(), Error> {
    if len > 0 && len <= MAX_BATCH { Ok(()) } else { Err(Error::BadBatchSize) }
}

/// Send money out of the contract. Paying the contract itself would strand the money, so that is refused.
fn pay_out(env: &Env, to: &Address, amount: i128) -> Result<(), Error> {
    let me = env.current_contract_address();
    if *to != me && send(env, &me, to, amount) { Ok(()) } else { Err(Error::CannotReceive) }
}

/// False when the token refuses the transfer, for example because the wallet has not accepted the token.
fn send(env: &Env, from: &Address, to: &Address, amount: i128) -> bool {
    matches!(token(env).try_transfer(from, to, &amount), Ok(Ok(())))
}

fn token(env: &Env) -> TokenClient<'_> {
    let address: Address = env.storage().instance().get(&Key::Token).unwrap();
    TokenClient::new(env, &address)
}

fn balance(env: &Env, agency: &Address) -> i128 {
    env.storage().persistent().get(&Key::Balance(agency.clone())).unwrap_or(0)
}

fn set_balance(env: &Env, agency: &Address, amount: i128) {
    write(env, &Key::Balance(agency.clone()), &amount);
}

fn spend(env: &Env, agency: &Address, amount: i128) -> Result<(), Error> {
    let left = balance(env, agency) - amount;
    if left < 0 {
        return Err(Error::LowBalance);
    }
    set_balance(env, agency, left);
    Ok(())
}

fn stats(env: &Env, round: u32) -> Stats {
    env.storage().persistent().get(&Key::Stats(round)).unwrap_or_default()
}

fn read<T: TryFromVal<Env, Val>>(env: &Env, key: &Key) -> Option<T> {
    env.storage().persistent().get(key)
}

/// Every write also renews the entry for the longest time the network allows.
fn write<T: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &T) {
    let store = env.storage().persistent();
    store.set(key, value);
    let ttl = env.storage().max_ttl();
    store.extend_ttl(key, ttl / 2, ttl);
}

#[cfg(test)]
mod test;
