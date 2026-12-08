use agent_mandate::*;
use concordium_smart_contract_testing::*;
use concordium_std::{AccountAddress, Amount, Timestamp};

const OWNER: AccountAddress = AccountAddress([1; 32]);
const AGENT: AccountAddress = AccountAddress([2; 32]);
const MERCHANT: AccountAddress = AccountAddress([3; 32]);
const STRANGER: AccountAddress = AccountAddress([4; 32]);
const START: u64 = 1_000_000;
const ENERGY: Energy = Energy { energy: 100_000 };

fn setup() -> (Chain, ContractAddress) {
    let mut chain = Chain::builder().block_time(Timestamp::from_timestamp_millis(START)).build().unwrap();
    for a in [OWNER, AGENT, MERCHANT, STRANGER] { chain.create_account(Account::new(a, Amount::from_ccd(10_000))); }
    let module = module_load_v1("dist/module.wasm.v1").expect("run cargo concordium build first");
    let m = chain.module_deploy_v1(Signer::with_one_key(), OWNER, module).unwrap().module_reference;
    let c = chain.contract_init(Signer::with_one_key(), OWNER, ENERGY, InitContractPayload {
        amount: Amount::zero(), mod_ref: m, init_name: OwnedContractName::new_unchecked("init_agent_mandate".into()),
        param: OwnedParameter::empty(),
    }).unwrap().contract_address;
    (chain, c)
}

fn update(chain: &mut Chain, c: ContractAddress, sender: AccountAddress, name: &str, amount: Amount, param: OwnedParameter)
    -> Result<ContractInvokeSuccess, ContractInvokeError> {
    chain.contract_update(Signer::with_one_key(), sender, Address::Account(sender), ENERGY, UpdateContractPayload {
        amount, address: c, receive_name: OwnedReceiveName::new_unchecked(format!("agent_mandate.{name}")), message: param,
    })
}

fn create(chain: &mut Chain, c: ContractAddress, cap: u64, per: u64, expiry_ms: u64) -> u64 {
    let p = CreateParams { agent: AGENT, merchant: MERCHANT, max_per_payment: Amount::from_ccd(per),
        expiry: Timestamp::from_timestamp_millis(expiry_ms), purpose: "coffee beans".into(), identity_proof: None };
    update(chain, c, OWNER, "create_mandate", Amount::from_ccd(cap), OwnedParameter::from_serial(&p).unwrap())
        .unwrap().parse_return_value().unwrap()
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
    let p = CreateParams { agent: AGENT, merchant: MERCHANT, max_per_payment: Amount::from_ccd(200),
        expiry: Timestamp::from_timestamp_millis(START + 1), purpose: "x".into(), identity_proof: None };
    let r = update(&mut chain, c, OWNER, "create_mandate", Amount::from_ccd(100), OwnedParameter::from_serial(&p).unwrap());
    assert_eq!(reason(r.unwrap_err()), Error::InvalidMandate);
}
