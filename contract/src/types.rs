use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN};

/// A household's private code for one aid round. Both agencies' keys are needed to compute it.
pub type Tag = BytesN<32>;

#[contracttype]
#[derive(Clone)]
pub enum Key {
    Agencies,
    Token,
    Balance(Address),
    /// (round, tag) -> the first agency to serve this household in this round.
    Claim(u32, Tag),
    /// (round, tag, holding agency) -> a second payment waiting for people to decide.
    Hold(u32, Tag, Address),
    /// (round, n) -> pointer to the n-th hold, so reviewers can list them without an indexer.
    HoldAt(u32, u32),
    Stats(u32),
    /// The highest round this agency has used, so partners can notice when they are out of step.
    LastRound(Address),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Payment {
    pub tag: Tag,
    pub to: Address,
    pub amount: i128,
}

/// A payment made outside this contract, e.g. by the Stellar Disbursement Platform.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub tag: Tag,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Claim {
    pub agency: Address,
    pub amount: i128,
    /// True when the money moved outside this contract.
    pub external: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Outcome {
    /// Money sent.
    Paid = 0,
    /// Another agency already served this household; the money is set aside for review.
    Held = 1,
    /// This agency already submitted this household this round. Nothing changed.
    Repeat = 2,
    /// Noted as paid outside the contract.
    Recorded = 3,
    /// Another agency already served this household; do not pay outside the contract.
    Duplicate = 4,
    /// The wallet cannot receive this token. Nothing changed, so it can be sent again once fixed.
    Unpayable = 5,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum HoldStatus {
    Pending = 0,
    Released = 1,
    Declined = 2,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Hold {
    pub to: Address,
    pub amount: i128,
    /// The agency that served the household first.
    pub first_agency: Address,
    pub holder_approved: bool,
    pub first_approved: bool,
    pub status: HoldStatus,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct HoldRef {
    pub tag: Tag,
    pub holder: Address,
}

#[contracttype]
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Stats {
    pub paid_count: u32,
    pub paid_total: i128,
    pub recorded_count: u32,
    pub recorded_total: i128,
    /// Duplicates caught before an outside payment.
    pub blocked_count: u32,
    pub blocked_total: i128,
    pub held_count: u32,
    pub held_total: i128,
    pub released_count: u32,
    pub released_total: i128,
    pub declined_count: u32,
    pub declined_total: i128,
}

/// The descriptions are shown to staff as they are.
#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    /// A programme needs at least two different agencies
    NeedTwoAgencies = 1,
    /// Only agencies in this programme can do this
    NotAnAgency = 2,
    /// The amount must be more than zero
    BadAmount = 3,
    /// Not enough money on deposit. Nothing in this batch was paid
    LowBalance = 4,
    /// A batch must have between 1 and 20 payments
    BadBatchSize = 5,
    /// That held payment does not exist
    NoSuchHold = 6,
    /// This case was already decided
    AlreadyDecided = 7,
    /// Only the two agencies involved can decide this case
    NotYourHold = 8,
    /// You already approved this case
    AlreadyApproved = 9,
    /// The wallet cannot receive the money. Nothing changed
    CannotReceive = 10,
    /// The agency's own wallet does not hold that much
    WalletTooLow = 11,
    /// Rounds go up one at a time. Check the round number with the other agency
    BadRound = 12,
}

#[contractevent]
pub struct Served {
    #[topic]
    pub round: u32,
    #[topic]
    pub agency: Address,
    pub tag: Tag,
    pub amount: i128,
    pub outcome: Outcome,
}

#[contractevent]
pub struct Reviewed {
    #[topic]
    pub round: u32,
    #[topic]
    pub reviewer: Address,
    pub tag: Tag,
    pub approved: bool,
    pub status: HoldStatus,
}
