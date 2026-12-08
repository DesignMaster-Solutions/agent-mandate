//! Agent Mandate: a person (owner) escrows CCD under a mandate that lets one agent account pay
//! one merchant, per-payment and total caps, until an expiry. The contract, not the agent, moves the money.
//! The agent must be registered in the Concordium Agent Registry (CIS-8004): the contract checks on chain that the
//! agent NFT is owned by the mandate owner, that its agentWallet is the paying account, and that it is still Active.
#![no_std]
use concordium_std::*;

pub type MandateId = u64;

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct Mandate {
    pub owner: AccountAddress,
    pub agent: AccountAddress,
    /// CIS-8004 token id of the agent in the Agent Registry (its Verified by Concordium badge).
    pub agent_token: u64,
    pub merchant: AccountAddress,
    /// Total the agent may spend (equal to the CCD escrowed at creation).
    pub cap: Amount,
    pub max_per_payment: Amount,
    pub spent: Amount,
    pub expiry: Timestamp,
    pub revoked: bool,
    pub purpose: String,
    /// SHA-256 of the owner's zero-knowledge identity presentation (verified off-chain against chain commitments).
    pub identity_proof: Option<HashSha2256>,
}

#[derive(Serialize, SchemaType, Clone, Debug, PartialEq, Eq)]
pub struct Payment {
    pub mandate_id: MandateId,
    pub amount: Amount,
    pub merchant: AccountAddress,
    pub order_ref: String,
    pub time: Timestamp,
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S = StateApi> {
    registry: ContractAddress,
    next_mandate: MandateId,
    next_payment: u64,
    mandates: StateMap<MandateId, Mandate, S>,
    payments: StateMap<u64, Payment, S>,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy, Reject, Serialize, SchemaType)]
pub enum Error {
    #[from(ParseError)]
    ParseParams,
    UnknownMandate,
    NotOwner,
    NotAgent,
    Revoked,
    Expired,
    OverPerPaymentLimit,
    OverMandateCap,
    InvalidMandate,
    TransferFailed,
    AgentNotRegistered,
    AgentNotOwnedByOwner,
    AgentWalletMismatch,
    AgentRevokedInRegistry,
}

impl From<TransferError> for Error {
    fn from(_: TransferError) -> Self { Error::TransferFailed }
}

#[derive(Serialize, SchemaType)]
pub struct CreateParams {
    pub agent: AccountAddress,
    pub agent_token: u64,
    pub merchant: AccountAddress,
    pub max_per_payment: Amount,
    pub expiry: Timestamp,
    pub purpose: String,
    pub identity_proof: Option<HashSha2256>,
}

#[derive(Serialize, SchemaType)]
pub struct PayParams {
    pub mandate_id: MandateId,
    pub amount: Amount,
    pub order_ref: String,
}

#[derive(Serialize, SchemaType)]
pub struct CheckParams {
    pub mandate_id: MandateId,
    pub agent: AccountAddress,
    pub amount: Amount,
}

#[derive(Serial, SchemaType)]
pub enum Event {
    MandateCreated { mandate_id: MandateId, owner: AccountAddress, agent: AccountAddress, merchant: AccountAddress, cap: Amount },
    Paid { mandate_id: MandateId, payment_id: u64, amount: Amount, merchant: AccountAddress, order_ref: String },
    Revoked { mandate_id: MandateId, refunded: Amount },
}

/// What the mandate needs from the CIS-8004 `agentOf` answer (fields after `status` are not read).
#[derive(Deserial)]
struct RegistryAgent {
    _token_id: TokenIdBytes,
    owner_account: AccountAddress,
    _agent_uri: Option<String>,
    _metadata_hash: Option<[u8; 32]>,
    _external_reference: Option<ExternalReference>,
    agent_wallet: Option<AccountAddress>,
    status: RegistryStatus,
}
#[derive(Deserial)]
struct ExternalReference { _contract_address: ContractAddress, _kind: ExternalKind }
#[derive(Deserial)]
enum ExternalKind { Cis8 { _namespace: String, _key_type: String, _public_key: Vec<u8> } }
#[derive(Deserial, PartialEq, Eq)]
enum RegistryStatus { Active, Revoked }
/// CIS-2 style token id: u8 length + bytes.
struct TokenIdBytes;
impl Deserial for TokenIdBytes {
    fn deserial<R: Read>(source: &mut R) -> ParseResult<Self> {
        let n = u8::deserial(source)?;
        for _ in 0..n { u8::deserial(source)?; }
        Ok(TokenIdBytes)
    }
}

/// Reads the agent from the Agent Registry and checks it is Active, owned by `owner` and pays from `wallet`.
fn registry_check(host: &Host<State>, token: u64, owner: &AccountAddress, wallet: &AccountAddress) -> Result<(), Error> {
    let registry = host.state().registry;
    let param = (8u8, token); // TokenIdU64: length 8 + little-endian bytes
    let mut rv = host.invoke_contract_read_only(&registry, &param, EntrypointName::new_unchecked("agentOf"), Amount::zero())
        .map_err(|_| Error::AgentNotRegistered)?
        .ok_or(Error::AgentNotRegistered)?;
    let agent: Option<RegistryAgent> = rv.get().map_err(|_| Error::AgentNotRegistered)?;
    let agent = agent.ok_or(Error::AgentNotRegistered)?;
    ensure!(agent.status == RegistryStatus::Active, Error::AgentRevokedInRegistry);
    ensure!(agent.owner_account == *owner, Error::AgentNotOwnedByOwner);
    ensure!(agent.agent_wallet == Some(*wallet), Error::AgentWalletMismatch);
    Ok(())
}

/// The single rule both `check` (dry run) and `pay` (real) apply.
pub fn evaluate(m: &Mandate, agent: &AccountAddress, amount: Amount, now: Timestamp) -> Result<(), Error> {
    ensure!(m.agent == *agent, Error::NotAgent);
    ensure!(!m.revoked, Error::Revoked);
    ensure!(now < m.expiry, Error::Expired);
    ensure!(amount.micro_ccd > 0 && amount <= m.max_per_payment, Error::OverPerPaymentLimit);
    ensure!(m.spent + amount <= m.cap, Error::OverMandateCap);
    Ok(())
}

/// Parameter: the CIS-8004 Agent Registry the mandates trust.
#[init(contract = "agent_mandate", parameter = "ContractAddress", event = "Event")]
fn init(ctx: &InitContext, sb: &mut StateBuilder) -> InitResult<State> {
    let registry: ContractAddress = ctx.parameter_cursor().get()?;
    Ok(State { registry, next_mandate: 0, next_payment: 0, mandates: sb.new_map(), payments: sb.new_map() })
}

/// Owner escrows the attached CCD as the mandate cap.
#[receive(contract = "agent_mandate", name = "create_mandate", parameter = "CreateParams", return_value = "MandateId",
    error = "Error", mutable, payable, enable_logger)]
fn create_mandate(ctx: &ReceiveContext, host: &mut Host<State>, amount: Amount, logger: &mut Logger) -> Result<MandateId, Error> {
    let owner = match ctx.sender() { Address::Account(a) => a, _ => bail!(Error::NotOwner) };
    let p: CreateParams = ctx.parameter_cursor().get()?;
    ensure!(amount.micro_ccd > 0 && p.max_per_payment.micro_ccd > 0 && p.max_per_payment <= amount, Error::InvalidMandate);
    ensure!(p.expiry > ctx.metadata().slot_time(), Error::InvalidMandate);
    ensure!(p.purpose.len() <= 200, Error::InvalidMandate);
    registry_check(host, p.agent_token, &owner, &p.agent)?;
    let state = host.state_mut();
    let id = state.next_mandate;
    state.next_mandate += 1;
    let _ = state.mandates.insert(id, Mandate {
        owner, agent: p.agent, agent_token: p.agent_token, merchant: p.merchant, cap: amount, max_per_payment: p.max_per_payment,
        spent: Amount::zero(), expiry: p.expiry, revoked: false, purpose: p.purpose, identity_proof: p.identity_proof,
    });
    logger.log(&Event::MandateCreated { mandate_id: id, owner, agent: p.agent, merchant: p.merchant, cap: amount }).ok();
    Ok(id)
}

/// Agent pays the mandate's merchant from the escrow. Fails (and moves nothing) if outside the mandate.
#[receive(contract = "agent_mandate", name = "pay", parameter = "PayParams", return_value = "u64", error = "Error",
    mutable, enable_logger)]
fn pay(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<u64, Error> {
    let p: PayParams = ctx.parameter_cursor().get()?;
    ensure!(p.order_ref.len() <= 100, Error::ParseParams);
    let agent = match ctx.sender() { Address::Account(a) => a, _ => bail!(Error::NotAgent) };
    let now = ctx.metadata().slot_time();
    let (owner, token) = {
        let m = host.state().mandates.get(&p.mandate_id).ok_or(Error::UnknownMandate)?;
        evaluate(&m, &agent, p.amount, now)?;
        (m.owner, m.agent_token)
    };
    registry_check(host, token, &owner, &agent)?;
    let merchant = {
        let mut m = host.state_mut().mandates.get_mut(&p.mandate_id).ok_or(Error::UnknownMandate)?;
        m.spent += p.amount;
        m.merchant
    };
    let state = host.state_mut();
    let payment_id = state.next_payment;
    state.next_payment += 1;
    let _ = state.payments.insert(payment_id, Payment { mandate_id: p.mandate_id, amount: p.amount, merchant, order_ref: p.order_ref.clone(), time: now });
    host.invoke_transfer(&merchant, p.amount)?;
    logger.log(&Event::Paid { mandate_id: p.mandate_id, payment_id, amount: p.amount, merchant, order_ref: p.order_ref }).ok();
    Ok(payment_id)
}

/// Owner ends the mandate; the unspent escrow goes back to the owner.
#[receive(contract = "agent_mandate", name = "revoke", parameter = "MandateId", error = "Error", mutable, enable_logger)]
fn revoke(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut Logger) -> Result<(), Error> {
    let id: MandateId = ctx.parameter_cursor().get()?;
    let (owner, refund) = {
        let mut m = host.state_mut().mandates.get_mut(&id).ok_or(Error::UnknownMandate)?;
        ensure!(ctx.sender().matches_account(&m.owner), Error::NotOwner);
        ensure!(!m.revoked, Error::Revoked);
        m.revoked = true;
        (m.owner, m.cap - m.spent)
    };
    if refund.micro_ccd > 0 { host.invoke_transfer(&owner, refund)?; }
    logger.log(&Event::Revoked { mandate_id: id, refunded: refund }).ok();
    Ok(())
}

/// Dry run of `pay` for an agent: Ok if the payment fits the mandate right now, otherwise the reason.
#[receive(contract = "agent_mandate", name = "check", parameter = "CheckParams", error = "Error")]
fn check(ctx: &ReceiveContext, host: &Host<State>) -> Result<(), Error> {
    let p: CheckParams = ctx.parameter_cursor().get()?;
    let (owner, token) = {
        let m = host.state().mandates.get(&p.mandate_id).ok_or(Error::UnknownMandate)?;
        evaluate(&m, &p.agent, p.amount, ctx.metadata().slot_time())?;
        (m.owner, m.agent_token)
    };
    registry_check(host, token, &owner, &p.agent)
}

#[receive(contract = "agent_mandate", name = "view_mandate", parameter = "MandateId", return_value = "Mandate", error = "Error")]
fn view_mandate(ctx: &ReceiveContext, host: &Host<State>) -> Result<Mandate, Error> {
    let id: MandateId = ctx.parameter_cursor().get()?;
    host.state().mandates.get(&id).map(|m| m.clone()).ok_or(Error::UnknownMandate)
}

#[receive(contract = "agent_mandate", name = "view_payment", parameter = "u64", return_value = "Payment", error = "Error")]
fn view_payment(ctx: &ReceiveContext, host: &Host<State>) -> Result<Payment, Error> {
    let id: u64 = ctx.parameter_cursor().get()?;
    host.state().payments.get(&id).map(|p| p.clone()).ok_or(Error::UnknownMandate)
}

#[derive(Serialize, SchemaType)]
pub struct Counts { pub mandates: u64, pub payments: u64, pub registry: ContractAddress }

#[receive(contract = "agent_mandate", name = "view_counts", return_value = "Counts")]
fn view_counts(_ctx: &ReceiveContext, host: &Host<State>) -> ReceiveResult<Counts> {
    Ok(Counts { mandates: host.state().next_mandate, payments: host.state().next_payment, registry: host.state().registry })
}
