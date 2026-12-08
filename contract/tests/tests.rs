use agent_mandate::*;
use concordium_smart_contract_testing::*;
use concordium_std::{AccountAddress, Amount, Timestamp};

const OWNER: AccountAddress = AccountAddress([1; 32]);
const AGENT: AccountAddress = AccountAddress([2; 32]);
const MERCHANT: AccountAddress = AccountAddress([3; 32]);
const STRANGER: AccountAddress = AccountAddress([4; 32]);
const START: u64 = 1_000_000;
const ENERGY: Energy = Energy { energy: 100_000 };
const GENESIS: [u8; 32] = [7; 32];

fn agent_key() -> ed25519::SigningKey { ed25519::SigningKey::from_bytes(&[42; 32]) }

/// Chain with the real CIS-8004 Agent Registry module (downloaded from testnet) and the mandate contract.
/// The agent is registered by OWNER and its agentWallet is AGENT (proven with AGENT's key), as on testnet.
fn setup_unregistered() -> (Chain, ContractAddress, ContractAddress) {
    let mut chain = Chain::builder().block_time(Timestamp::from_timestamp_millis(START)).build().unwrap();
    for a in [OWNER, MERCHANT, STRANGER] { chain.create_account(Account::new(a, Amount::from_ccd(10_000))); }
    let balance = AccountBalance::new(Amount::from_ccd(10_000), Amount::zero(), Amount::zero()).unwrap();
    chain.create_account(Account::new_with_keys(AGENT, balance, AccountAccessStructure::singleton(agent_key().verifying_key())));
    let reg_mod = chain.module_deploy_v1(Signer::with_one_key(), OWNER, module_load_v1("tests/fixtures/cis8004.wasm.v1").unwrap())
        .unwrap().module_reference;
    let reg = chain.contract_init(Signer::with_one_key(), STRANGER, ENERGY, InitContractPayload {
        amount: Amount::zero(), mod_ref: reg_mod, init_name: OwnedContractName::new_unchecked("init_CIS-8004".into()),
        param: OwnedParameter::from_serial(&(STRANGER, ContractAddress::new(99, 0), GENESIS)).unwrap(),
    }).unwrap().contract_address;
    let module = module_load_v1("dist/module.wasm.v1").expect("run cargo concordium build first");
    let m = chain.module_deploy_v1(Signer::with_one_key(), OWNER, module).unwrap().module_reference;
    let c = chain.contract_init(Signer::with_one_key(), OWNER, ENERGY, InitContractPayload {
        amount: Amount::zero(), mod_ref: m, init_name: OwnedContractName::new_unchecked("init_agent_mandate".into()),
        param: OwnedParameter::from_serial(&reg).unwrap(),
    }).unwrap().contract_address;
    (chain, c, reg)
}

fn reg_call(chain: &mut Chain, reg: ContractAddress, sender: AccountAddress, name: &str, param: Vec<u8>) -> Result<ContractInvokeSuccess, ContractInvokeError> {
    chain.contract_update(Signer::with_one_key(), sender, Address::Account(sender), ENERGY, UpdateContractPayload {
        amount: Amount::zero(), address: reg, receive_name: OwnedReceiveName::new_unchecked(format!("CIS-8004.{name}")),
        message: OwnedParameter::new_unchecked(param),
    })
}

/// Registers an agent NFT owned by `owner`; returns its token id (read from the CIS-2 Mint event).
fn register(chain: &mut Chain, reg: ContractAddress, owner: AccountAddress) -> u64 {
    let r = reg_call(chain, reg, owner, "register", vec![0, 0, 0, 0, 0, 0, 0]).unwrap(); // no uri/hash/ref, no metadata
    let ev = r.events().flat_map(|(_, e)| e.iter()).map(|e| e.as_ref().to_vec()).find(|e| e[0] == 254).expect("mint event");
    u64::from_le_bytes(ev[2..10].try_into().unwrap())
}

/// setAgentWallet with proof of control: AGENT signs the registry's canonical bytes.
fn set_wallet(chain: &mut Chain, reg: ContractAddress, owner: AccountAddress, token: u64) {
    use ed25519_dalek::Signer as _;
    let deadline = START + 600_000;
    let mut canon = b"CIS-8004/v1/setAgentWallet".to_vec();
    canon.extend(token.to_le_bytes()); canon.extend(owner.0); canon.extend(AGENT.0); canon.extend(0u64.to_le_bytes());
    canon.extend(deadline.to_le_bytes()); canon.extend(reg.index.to_le_bytes()); canon.extend(reg.subindex.to_le_bytes()); canon.extend(GENESIS);
    let sig = agent_key().sign(&canon).to_bytes();
    let mut sigs = vec![1, 0, 1, 0, 0]; sigs.extend(sig); // AccountSignatures: 1 credential, 1 Ed25519 key
    let mut p = vec![8]; p.extend(token.to_le_bytes()); p.extend(AGENT.0); p.extend(deadline.to_le_bytes());
    p.extend((sigs.len() as u32).to_le_bytes()); p.extend(sigs);
    reg_call(chain, reg, owner, "setAgentWallet", p).expect("setAgentWallet");
}

fn setup() -> (Chain, ContractAddress) {
    let (mut chain, c, reg) = setup_unregistered();
    let token = register(&mut chain, reg, OWNER);
    set_wallet(&mut chain, reg, OWNER, token);
    assert_eq!(token, TOKEN);
    (chain, c)
}
const TOKEN: u64 = 0;

fn update(chain: &mut Chain, c: ContractAddress, sender: AccountAddress, name: &str, amount: Amount, param: OwnedParameter)
    -> Result<ContractInvokeSuccess, ContractInvokeError> {
    chain.contract_update(Signer::with_one_key(), sender, Address::Account(sender), ENERGY, UpdateContractPayload {
        amount, address: c, receive_name: OwnedReceiveName::new_unchecked(format!("agent_mandate.{name}")), message: param,
    })
}

fn create(chain: &mut Chain, c: ContractAddress, cap: u64, per: u64, expiry_ms: u64) -> u64 {
    try_create(chain, c, TOKEN, cap, per, expiry_ms).unwrap().parse_return_value().unwrap()
}

fn try_create(chain: &mut Chain, c: ContractAddress, token: u64, cap: u64, per: u64, expiry_ms: u64) -> Result<ContractInvokeSuccess, ContractInvokeError> {
    let p = CreateParams { agent: AGENT, agent_token: token, merchant: MERCHANT, max_per_payment: Amount::from_ccd(per),
        expiry: Timestamp::from_timestamp_millis(expiry_ms), purpose: "coffee beans".into(), identity_proof: None };
    update(chain, c, OWNER, "create_mandate", Amount::from_ccd(cap), OwnedParameter::from_serial(&p).unwrap())
}

fn pay(chain: &mut Chain, c: ContractAddress, sender: AccountAddress, id: u64, ccd: u64) -> Result<ContractInvokeSuccess, ContractInvokeError> {
    let p = PayParams { mandate_id: id, amount: Amount::from_ccd(ccd), order_ref: "order-1".into() };
    update(chain, c, sender, "pay", Amount::zero(), OwnedParameter::from_serial(&p).unwrap())
}

fn reason(e: ContractInvokeError) -> Error { e.parse_return_value().unwrap() }

#[test]
fn pays_merchant_within_mandate() {
    let (mut chain, c) = setup();
    let id = create(&mut chain, c, 100, 40, START + 60_000);
    let before = chain.account_balance_available(MERCHANT).unwrap();
    pay(&mut chain, c, AGENT, id, 30).unwrap();
    assert_eq!(chain.account_balance_available(MERCHANT).unwrap(), before + Amount::from_ccd(30));
    assert_eq!(chain.contract_balance(c).unwrap(), Amount::from_ccd(70));
}

#[test]
fn refuses_outside_mandate_and_moves_nothing() {
    let (mut chain, c) = setup();
    let id = create(&mut chain, c, 100, 40, START + 60_000);
    assert_eq!(reason(pay(&mut chain, c, STRANGER, id, 10).unwrap_err()), Error::NotAgent);
    assert_eq!(reason(pay(&mut chain, c, AGENT, id, 41).unwrap_err()), Error::OverPerPaymentLimit);
    pay(&mut chain, c, AGENT, id, 40).unwrap();
    pay(&mut chain, c, AGENT, id, 40).unwrap();
    assert_eq!(reason(pay(&mut chain, c, AGENT, id, 21).unwrap_err()), Error::OverMandateCap);
    assert_eq!(reason(pay(&mut chain, c, AGENT, 99, 1).unwrap_err()), Error::UnknownMandate);
    assert_eq!(chain.contract_balance(c).unwrap(), Amount::from_ccd(20));
}

#[test]
fn refuses_after_expiry() {
    let (mut chain, c) = setup();
    let id = create(&mut chain, c, 100, 40, START + 60_000);
    chain.tick_block_time(Duration::from_seconds(61)).unwrap();
    assert_eq!(reason(pay(&mut chain, c, AGENT, id, 1).unwrap_err()), Error::Expired);
}

#[test]
fn only_owner_revokes_and_gets_refund() {
    let (mut chain, c) = setup();
    let id = create(&mut chain, c, 100, 40, START + 60_000);
    pay(&mut chain, c, AGENT, id, 25).unwrap();
    let r = update(&mut chain, c, AGENT, "revoke", Amount::zero(), OwnedParameter::from_serial(&id).unwrap());
    assert_eq!(reason(r.unwrap_err()), Error::NotOwner);
    let before = chain.account_balance_available(OWNER).unwrap();
    let ok = update(&mut chain, c, OWNER, "revoke", Amount::zero(), OwnedParameter::from_serial(&id).unwrap()).unwrap();
    // refund of 75 CCD minus this tx's fee
    let after = chain.account_balance_available(OWNER).unwrap();
    assert_eq!(after + ok.transaction_fee, before + Amount::from_ccd(75));
    assert_eq!(reason(pay(&mut chain, c, AGENT, id, 1).unwrap_err()), Error::Revoked);
}

#[test]
fn check_matches_pay() {
    let (mut chain, c) = setup();
    let id = create(&mut chain, c, 100, 40, START + 60_000);
    let chk = |chain: &Chain, ccd| chain.contract_invoke(AGENT, Address::Account(AGENT), ENERGY, UpdateContractPayload {
        amount: Amount::zero(), address: c, receive_name: OwnedReceiveName::new_unchecked("agent_mandate.check".into()),
        message: OwnedParameter::from_serial(&CheckParams { mandate_id: id, agent: AGENT, amount: Amount::from_ccd(ccd) }).unwrap(),
    });
    assert!(chk(&chain, 40).is_ok());
    assert_eq!(reason(chk(&chain, 41).unwrap_err()), Error::OverPerPaymentLimit);
    let m: Mandate = chain.contract_invoke(OWNER, Address::Account(OWNER), ENERGY, UpdateContractPayload {
        amount: Amount::zero(), address: c, receive_name: OwnedReceiveName::new_unchecked("agent_mandate.view_mandate".into()),
        message: OwnedParameter::from_serial(&id).unwrap(),
    }).unwrap().parse_return_value().unwrap();
    assert_eq!((m.owner, m.cap, m.spent), (OWNER, Amount::from_ccd(100), Amount::zero()));
}

#[test]
fn rejects_bad_mandate() {
    let (mut chain, c) = setup();
    let p = CreateParams { agent: AGENT, agent_token: TOKEN, merchant: MERCHANT, max_per_payment: Amount::from_ccd(200),
        expiry: Timestamp::from_timestamp_millis(START + 1), purpose: "x".into(), identity_proof: None };
    let r = update(&mut chain, c, OWNER, "create_mandate", Amount::from_ccd(100), OwnedParameter::from_serial(&p).unwrap());
    assert_eq!(reason(r.unwrap_err()), Error::InvalidMandate);
}

#[test]
fn mandate_requires_agent_in_registry_owned_by_owner_with_its_wallet() {
    let (mut chain, c, reg) = setup_unregistered();
    // not registered at all
    assert_eq!(reason(try_create(&mut chain, c, 5, 100, 40, START + 60_000).unwrap_err()), Error::AgentNotRegistered);
    // registered by someone else
    let theirs = register(&mut chain, reg, STRANGER);
    assert_eq!(reason(try_create(&mut chain, c, theirs, 100, 40, START + 60_000).unwrap_err()), Error::AgentNotOwnedByOwner);
    // registered by the owner, but its agentWallet is not the agent account yet
    let mine = register(&mut chain, reg, OWNER);
    assert_eq!(reason(try_create(&mut chain, c, mine, 100, 40, START + 60_000).unwrap_err()), Error::AgentWalletMismatch);
    set_wallet(&mut chain, reg, OWNER, mine);
    assert!(try_create(&mut chain, c, mine, 100, 40, START + 60_000).is_ok());
}

#[test]
fn revoking_the_agent_in_the_registry_stops_payments() {
    let (mut chain, c, reg) = setup_unregistered();
    let token = register(&mut chain, reg, OWNER);
    set_wallet(&mut chain, reg, OWNER, token);
    let id: u64 = try_create(&mut chain, c, token, 100, 40, START + 60_000).unwrap().parse_return_value().unwrap();
    pay(&mut chain, c, AGENT, id, 10).unwrap();
    let mut p = vec![8]; p.extend(token.to_le_bytes()); p.push(0); // token_id, reason: None
    reg_call(&mut chain, reg, OWNER, "revoke", p).expect("registry revoke");
    assert_eq!(reason(pay(&mut chain, c, AGENT, id, 10).unwrap_err()), Error::AgentRevokedInRegistry);
    assert_eq!(chain.contract_balance(c).unwrap(), Amount::from_ccd(90));
}
