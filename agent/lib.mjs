// Shared helpers: testnet client, accounts derived from the seed (kept outside the repo), contract calls via the schema.
import fs from 'node:fs';
import bip39 from 'bip39';
import {
  AccountAddress, AccountTransactionType, buildAccountSigner, CcdAmount, ConcordiumHdWallet, ContractAddress, ContractName,
  deserializeReceiveError, deserializeReceiveReturnValue, Energy, EntrypointName, Parameter, ReceiveName, serializeUpdateContractParameters,
  signTransaction, Transaction, TransactionExpiry,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export const ROOT = new URL('..', import.meta.url).pathname;
export const CCDSCAN = 'https://testnet.ccdscan.io';
export const CONTRACT_NAME = ContractName.fromString('agent_mandate');
export const DEPLOYMENT = `${ROOT}docs/deployment.json`;
export const schema = fs.readFileSync(`${ROOT}contract/dist/schema.bin`);
export const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl(), { timeout: 30000 });

const WALLET = process.env.WALLET || `${process.env.HOME}/Backups/agent-mandate/wallet.json`;
let _w;
const wallet = () => (_w ??= JSON.parse(fs.readFileSync(WALLET)));

export function account(label) {
  const a = wallet().accounts?.[label];
  if (!a) throw new Error(`unknown account "${label}" in ${WALLET}`);
  const hd = ConcordiumHdWallet.fromHex(bip39.mnemonicToSeedSync(wallet().mnemonic).toString('hex'), 'Testnet');
  const key = hd.getAccountSigningKey(0, 0, a.credNumber).toString('hex');
  return { label, address: AccountAddress.fromBase58(a.address), signer: buildAccountSigner(key), key };
}

export const deployment = () => JSON.parse(fs.readFileSync(DEPLOYMENT));
export const contractAddress = () => ContractAddress.create(BigInt(deployment().contract.index), 0n);
export const ccd = (x) => CcdAmount.fromCcd(x);
export const txUrl = (h) => `${CCDSCAN}/?dcount=1&dentity=transaction&dhash=${h}`;

/** Sign, send and wait for finalization. Returns { hash, summary }. */
export async function send(from, type, payload, energy = 30000n) {
  const { nonce } = await client.getNextAccountNonce(from.address);
  const tx = { type, payload, header: { sender: from.address, nonce, expiry: TransactionExpiry.futureMinutes(5) } };
  const sig = await signTransaction(tx, from.signer);
  const hash = await client.sendAccountTransaction(tx, sig);
  const summary = (await client.waitForTransactionFinalization(hash)).summary;
  return { hash: hash.toString?.() ?? String(hash), summary };
}

/**
 * Sponsored transaction (protocol 10, account transaction v1): `from` signs as sender, `sponsor` co-signs and pays the fee.
 * The agent wallet never needs CCD for gas. Returns { hash, summary } like send().
 */
export async function sendSponsored(from, sponsor, payload, energy = 30000n) {
  const { nonce } = await client.getNextAccountNonce(from.address);
  let tx = Transaction.updateContract(payload, Energy.create(energy))
    .addMetadata({ sender: from.address, nonce, expiry: TransactionExpiry.futureMinutes(5) })
    .addSponsor(sponsor.address)
    .build();
  tx = await Transaction.sign(tx, from.signer);
  tx = await Transaction.sponsor(tx, sponsor.signer);
  const hash = await client.sendTransaction(Transaction.finalize(tx));
  const summary = (await client.waitForTransactionFinalization(hash)).summary;
  return { hash: hash.toString?.() ?? String(hash), summary };
}

const entry = (name) => EntrypointName.fromString(name);
export const param = (name, value) => serializeUpdateContractParameters(CONTRACT_NAME, entry(name), value, schema);

/** Contract update (state-changing). */
export function update(from, name, value, amount = 0, sponsor = null) {
  const payload = {
    amount: ccd(amount), address: contractAddress(), receiveName: ReceiveName.create(CONTRACT_NAME, entry(name)),
    message: value === undefined ? Parameter.empty() : param(name, value), maxContractExecutionEnergy: Energy.create(30000),
  };
  return sponsor ? sendSponsored(from, sponsor, payload) : send(from, AccountTransactionType.Update, payload);
}

/** Dry-run a contract entrypoint. Returns { ok, value } or { ok:false, error }. */
export async function invoke(name, value, invoker) {
  const r = await client.invokeContract({
    contract: contractAddress(), invoker, method: ReceiveName.create(CONTRACT_NAME, entry(name)),
    parameter: value === undefined ? undefined : param(name, value),
  });
  if (r.tag === 'success') {
    let v = null;
    try { if (r.returnValue?.buffer?.byteLength) v = deserializeReceiveReturnValue(r.returnValue.buffer, schema, CONTRACT_NAME, entry(name)); }
    catch (e) { if (!/no return value schema/.test(e.message)) throw e; }
    return { ok: true, value: v };
  }
  const err = r.returnValue ? deserializeReceiveError(r.returnValue.buffer, schema, CONTRACT_NAME, entry(name)) : r.reason;
  return { ok: false, error: err };
}

/** Name of a contract error from its schema-decoded form ({ NotAgent: [] } -> 'NotAgent'). */
export const errName = (e) => (e && typeof e === 'object' ? Object.keys(e)[0] : String(e));

/** Update any contract with a pre-serialized parameter (e.g. one built by the Agent Registry MCP service). */
export function updateRaw(from, { index, subindex }, receiveName, paramHex, energy = 30000, amount = 0) {
  return send(from, AccountTransactionType.Update, {
    amount: ccd(amount), address: ContractAddress.create(BigInt(index), BigInt(subindex)),
    receiveName: ReceiveName.fromString(receiveName), message: Parameter.fromHexString(paramHex),
    maxContractExecutionEnergy: Energy.create(energy),
  });
}
