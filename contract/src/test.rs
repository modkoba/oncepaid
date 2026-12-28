use super::*;
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec, BytesN,
};

struct Setup {
    env: Env,
    id: Address,
    token: Address,
    a: Address,
    b: Address,
    c: Address,
}

impl Setup {
    /// Three agencies with 1,000 each on deposit.
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let [a, b, c] = [(); 3].map(|_| Address::generate(&env));
        let id = env.register(OncePaid, (vec![&env, a.clone(), b.clone(), c.clone()], token.clone()));
        let s = Setup { env, id, token, a, b, c };
        for agency in [&s.a, &s.b, &s.c] {
            StellarAssetClient::new(&s.env, &s.token).mint(agency, &1000);
            s.client().fund(agency, &1000);
        }
        s
    }
    fn client(&self) -> OncePaidClient<'_> {
        OncePaidClient::new(&self.env, &self.id)
    }
    fn tag(&self, n: u8) -> Tag {
        BytesN::from_array(&self.env, &[n; 32])
    }
    fn person(&self) -> Address {
        Address::generate(&self.env)
    }
    fn has(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }
    fn pay(&self, agency: &Address, round: u32, n: u8, to: &Address, amount: i128) -> Outcome {
        let p = Payment { tag: self.tag(n), to: to.clone(), amount };
        self.client().pay(agency, &round, &vec![&self.env, p]).get_unchecked(0)
    }
    /// All money in the contract is either an agency balance or a pending hold.
    fn assert_solvent(&self, pending: i128) {
        let c = self.client();
        let owed = c.balance(&self.a) + c.balance(&self.b) + c.balance(&self.c) + pending;
        assert_eq!(self.has(&self.id), owed);
    }
}

#[test]
fn second_agency_is_held_not_paid() {
    let s = Setup::new();
    let (first, second) = (s.person(), s.person());
    assert_eq!(s.pay(&s.a, 1, 7, &first, 220), Outcome::Paid);
    assert_eq!(s.pay(&s.b, 1, 7, &second, 200), Outcome::Held);
    assert_eq!((s.has(&first), s.has(&second)), (220, 0));
    assert_eq!((s.client().balance(&s.a), s.client().balance(&s.b)), (780, 800));
    let list = s.client().holds(&1, &0, &20);
    assert_eq!(list, vec![&s.env, HoldRef { tag: s.tag(7), holder: s.b.clone() }]);
    s.assert_solvent(200);
}

#[test]
fn next_round_pays_again() {
    let s = Setup::new();
    let p = s.person();
    assert_eq!(s.pay(&s.a, 1, 7, &p, 100), Outcome::Paid);
    assert_eq!(s.pay(&s.b, 2, 7, &p, 100), Outcome::Paid);
    assert_eq!(s.has(&p), 200);
}

#[test]
fn release_needs_both_agencies() {
    let s = Setup::new();
    let p = s.person();
    s.pay(&s.a, 1, 7, &s.person(), 220);
    s.pay(&s.b, 1, 7, &p, 200);
    let c = s.client();
    assert_eq!(c.review(&s.b, &1, &s.tag(7), &s.b, &true), HoldStatus::Pending);
    assert_eq!(c.try_review(&s.b, &1, &s.tag(7), &s.b, &true), Err(Ok(Error::AlreadyApproved)));
    assert_eq!(s.has(&p), 0);
    assert_eq!(c.review(&s.a, &1, &s.tag(7), &s.b, &true), HoldStatus::Released);
    assert_eq!(s.has(&p), 200);
    assert_eq!(c.try_review(&s.a, &1, &s.tag(7), &s.b, &false), Err(Ok(Error::AlreadyDecided)));
    s.assert_solvent(0);
}

#[test]
fn either_agency_can_decline_and_money_returns() {
    let s = Setup::new();
    for (n, decider) in [(7, &s.a), (8, &s.b)] {
        s.pay(&s.a, 1, n, &s.person(), 100);
        s.pay(&s.b, 1, n, &s.person(), 200);
        assert_eq!(s.client().review(decider, &1, &s.tag(n), &s.b, &false), HoldStatus::Declined);
        assert_eq!(s.client().balance(&s.b), 1000);
    }
    s.assert_solvent(0);
}

#[test]
fn approval_can_be_followed_by_the_other_agency_declining() {
    let s = Setup::new();
    s.pay(&s.a, 1, 7, &s.person(), 100);
    s.pay(&s.b, 1, 7, &s.person(), 200);
    s.client().review(&s.b, &1, &s.tag(7), &s.b, &true);
    assert_eq!(s.client().review(&s.a, &1, &s.tag(7), &s.b, &false), HoldStatus::Declined);
    assert_eq!(s.client().balance(&s.b), 1000);
}

#[test]
fn uninvolved_agency_cannot_review() {
    let s = Setup::new();
    s.pay(&s.a, 1, 7, &s.person(), 100);
    s.pay(&s.b, 1, 7, &s.person(), 100);
    let c = s.client();
    assert_eq!(c.try_review(&s.c, &1, &s.tag(7), &s.b, &true), Err(Ok(Error::NotYourHold)));
    assert_eq!(c.try_review(&s.a, &1, &s.tag(9), &s.b, &true), Err(Ok(Error::NoSuchHold)));
}

#[test]
fn resubmitting_never_moves_money_twice() {
    let s = Setup::new();
    let p = s.person();
    s.pay(&s.a, 1, 7, &p, 100);
    assert_eq!(s.pay(&s.a, 1, 7, &p, 100), Outcome::Repeat);
    assert_eq!(s.pay(&s.b, 1, 7, &p, 100), Outcome::Held);
    assert_eq!(s.pay(&s.b, 1, 7, &p, 100), Outcome::Repeat);
    s.client().review(&s.b, &1, &s.tag(7), &s.b, &false);
    assert_eq!(s.pay(&s.b, 1, 7, &p, 100), Outcome::Repeat); // a declined case stays closed
    assert_eq!(s.has(&p), 100);
    s.assert_solvent(0);
}

#[test]
fn same_household_twice_in_one_batch_is_paid_once() {
    let s = Setup::new();
    let p = Payment { tag: s.tag(7), to: s.person(), amount: 100 };
    let out = s.client().pay(&s.a, &1, &vec![&s.env, p.clone(), p.clone()]);
    assert_eq!(out, vec![&s.env, Outcome::Paid, Outcome::Repeat]);
    assert_eq!(s.has(&p.to), 100);
}

#[test]
fn low_balance_undoes_the_whole_batch() {
    let s = Setup::new();
    let ok = Payment { tag: s.tag(1), to: s.person(), amount: 600 };
    let too_much = Payment { tag: s.tag(2), to: s.person(), amount: 600 };
    let r = s.client().try_pay(&s.a, &1, &vec![&s.env, ok.clone(), too_much]);
    assert_eq!(r, Err(Ok(Error::LowBalance)));
    assert_eq!((s.has(&ok.to), s.client().balance(&s.a)), (0, 1000));
    assert_eq!(s.client().claim(&1, &s.tag(1)), None);
}

#[test]
fn held_money_cannot_be_withdrawn() {
    let s = Setup::new();
    s.pay(&s.a, 1, 7, &s.person(), 100);
    s.pay(&s.b, 1, 7, &s.person(), 200);
    assert_eq!(s.client().try_withdraw(&s.b, &801), Err(Ok(Error::LowBalance)));
    s.client().withdraw(&s.b, &800);
    assert_eq!(s.has(&s.b), 800);
    s.assert_solvent(200);
}

#[test]
fn outside_payments_are_recorded_and_duplicates_blocked() {
    let s = Setup::new();
    let c = s.client();
    let r = |n, amount| vec![&s.env, Record { tag: s.tag(n), amount }];
    assert_eq!(c.record(&s.a, &1, &r(7, 50)).get_unchecked(0), Outcome::Recorded);
    assert_eq!(c.record(&s.a, &1, &r(7, 50)).get_unchecked(0), Outcome::Repeat);
    assert_eq!(c.record(&s.b, &1, &r(7, 60)).get_unchecked(0), Outcome::Duplicate);
    assert_eq!(s.pay(&s.b, 1, 7, &s.person(), 60), Outcome::Held); // both routes share one list
    let st = c.stats(&1);
    assert_eq!((st.recorded_total, st.blocked_total, st.held_total), (50, 60, 60));
}

#[test]
fn bad_input_is_refused() {
    let s = Setup::new();
    let c = s.client();
    let stranger = s.person();
    assert_eq!(c.try_fund(&stranger, &5), Err(Ok(Error::NotAnAgency)));
    assert_eq!(c.try_fund(&s.a, &0), Err(Ok(Error::BadAmount)));
    assert_eq!(c.try_pay(&s.a, &1, &vec![&s.env]), Err(Ok(Error::BadBatchSize)));
    let p = Payment { tag: s.tag(1), to: s.person(), amount: -1 };
    assert_eq!(c.try_pay(&s.a, &1, &vec![&s.env, p.clone()]), Err(Ok(Error::BadAmount)));
    let mut many = Vec::new(&s.env);
    for _ in 0..=MAX_BATCH {
        many.push_back(p.clone());
    }
    assert_eq!(c.try_pay(&s.a, &1, &many), Err(Ok(Error::BadBatchSize)));
}

#[test]
#[should_panic]
fn one_agency_is_not_enough() {
    let env = Env::default();
    let a = Address::generate(&env);
    env.register(OncePaid, (vec![&env, a.clone(), a.clone()], a));
}

#[test]
fn an_agency_cannot_spend_anothers_money() {
    let s = Setup::new();
    let payments = vec![&s.env, Payment { tag: s.tag(1), to: s.person(), amount: 10 }];
    // B signs, but the call names A as the payer.
    let invoke = MockAuthInvoke {
        contract: &s.id,
        fn_name: "pay",
        args: (s.b.clone(), 1u32, payments.clone()).into_val(&s.env),
        sub_invokes: &[],
    };
    let auth = [MockAuth { address: &s.b, invoke: &invoke }];
    assert!(s.client().mock_auths(&auth).try_pay(&s.a, &1, &payments).is_err());
    assert_eq!(s.client().balance(&s.a), 1000);
}

/// A real-looking account that never accepted the token.
fn closed_wallet(s: &Setup) -> Address {
    Address::from_str(&s.env, "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ")
}

#[test]
fn one_closed_wallet_does_not_stop_the_batch() {
    let s = Setup::new();
    let good = s.person();
    let pay = |n, to: &Address| Payment { tag: s.tag(n), to: to.clone(), amount: 100 };
    let batch = vec![&s.env, pay(1, &closed_wallet(&s)), pay(2, &s.id), pay(3, &good)];
    let out = s.client().pay(&s.a, &1, &batch);
    assert_eq!(out, vec![&s.env, Outcome::Unpayable, Outcome::Unpayable, Outcome::Paid]);
    assert_eq!((s.has(&good), s.client().balance(&s.a)), (100, 900));
    assert_eq!(s.client().stats(&1).paid_count, 1);
    // Nothing was reserved, so the family can be paid once the wallet is fixed.
    assert_eq!(s.client().claim(&1, &s.tag(1)), None);
    assert_eq!(s.pay(&s.b, 1, 1, &good, 100), Outcome::Paid);
    s.assert_solvent(0);
}

#[test]
fn a_held_payment_to_a_closed_wallet_stays_open() {
    let s = Setup::new();
    let c = s.client();
    s.pay(&s.a, 1, 7, &s.person(), 100);
    assert_eq!(s.pay(&s.b, 1, 7, &closed_wallet(&s), 200), Outcome::Held);
    c.review(&s.b, &1, &s.tag(7), &s.b, &true);
    assert_eq!(c.try_review(&s.a, &1, &s.tag(7), &s.b, &true), Err(Ok(Error::CannotReceive)));
    assert_eq!(c.hold(&1, &s.tag(7), &s.b).unwrap().status, HoldStatus::Pending);
    s.assert_solvent(200);
    assert_eq!(c.review(&s.a, &1, &s.tag(7), &s.b, &false), HoldStatus::Declined);
    assert_eq!(c.balance(&s.b), 1000);
    s.assert_solvent(0);
}

#[test]
fn an_agency_cannot_add_money_it_does_not_have() {
    let s = Setup::new();
    assert_eq!(s.client().try_fund(&s.a, &1), Err(Ok(Error::WalletTooLow)));
    s.client().withdraw(&s.a, &300);
    s.client().fund(&s.a, &200);
    assert_eq!((s.client().balance(&s.a), s.has(&s.a)), (900, 100));
    s.assert_solvent(0);
}

/// Every step of a long, mixed run must leave the contract holding exactly what it owes.
#[test]
fn money_adds_up_through_a_long_random_run() {
    let s = Setup::new();
    let c = s.client();
    let agencies = [&s.a, &s.b, &s.c];
    let people: [Address; 6] = core::array::from_fn(|i| if i == 5 { closed_wallet(&s) } else { s.person() });
    let (mut seed, mut pending) = (20261223u64, 0i128);
    let mut next = |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    for _ in 0..250 {
        let agency = agencies[next(3) as usize];
        let (round, n, amount) = (1 + next(2) as u32, next(6) as u8, 1 + next(60) as i128);
        let one = vec![&s.env, Payment { tag: s.tag(n), to: people[n as usize].clone(), amount }];
        match next(5) {
            0 | 1 => {
                if let Ok(Ok(out)) = c.try_pay(agency, &round, &one) {
                    if out.get_unchecked(0) == Outcome::Held {
                        pending += amount;
                    }
                }
            }
            2 => {
                let holder = agencies[next(3) as usize];
                let before = c.hold(&round, &s.tag(n), holder);
                if let Ok(Ok(status)) = c.try_review(agency, &round, &s.tag(n), holder, &(next(4) > 0)) {
                    if status != HoldStatus::Pending {
                        pending -= before.unwrap().amount;
                    }
                }
            }
            3 => drop(c.try_withdraw(agency, &amount)),
            _ => drop(c.try_fund(agency, &amount)),
        }
        s.assert_solvent(pending);
    }
    let (one, two) = (c.stats(&1), c.stats(&2));
    assert!(one.held_count + two.held_count > 0 && one.released_count + two.released_count > 0);
    let left = one.held_total + two.held_total - one.released_total - two.released_total - one.declined_total - two.declined_total;
    assert_eq!(left, pending);
}

#[test]
fn rounds_go_up_one_at_a_time() {
    let s = Setup::new();
    let c = s.client();
    let one = |n| vec![&s.env, Payment { tag: s.tag(n), to: s.person(), amount: 1 }];
    for bad in [0, 2, 2026] {
        assert_eq!(c.try_pay(&s.a, &bad, &one(1)), Err(Ok(Error::BadRound)));
    }
    assert_eq!(c.last_round(&s.a), 0);
    c.pay(&s.a, &1, &one(1));
    c.pay(&s.b, &2, &one(2)); // B may open the next round
    assert_eq!((c.last_round(&s.a), c.last_round(&s.b), c.last_round(&s.c)), (1, 2, 0));
    c.pay(&s.b, &1, &one(3)); // a late payment in an old round is allowed and does not move B back
    assert_eq!(c.last_round(&s.b), 2);
    let record = vec![&s.env, Record { tag: s.tag(4), amount: 1 }];
    assert_eq!(c.try_record(&s.a, &4, &record), Err(Ok(Error::BadRound)));
    c.record(&s.a, &3, &record);
    assert_eq!(c.last_round(&s.a), 3);
}
