// Step 2: deploy a credential from the test identity => new testnet account, then ask the faucet for CCD.
// usage: node scripts/create-account.mjs <credNumber> <label>
import fs from 'node:fs';
import bip39 from 'bip39';
import {
  ConcordiumHdWallet, createCredentialPayload, signCredentialTransaction, serializeCredentialDeploymentPayload,
  getAccountAddress, TransactionExpiry,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const [credNumber, label] = [Number(process.argv[2]), process.argv[3]];
if (!Number.isInteger(credNumber) || !label) throw new Error('usage: create-account.mjs <credNumber> <label>');
const DIR = `${process.env.HOME}/Backups/agent-mandate`;
const w = JSON.parse(fs.readFileSync(`${DIR}/wallet.json`));
const idObject = JSON.parse(fs.readFileSync(`${DIR}/idobj.json`)).token.identityObject.value;
const seedAsHex = bip39.mnemonicToSeedSync(w.mnemonic).toString('hex');

const ips = await (await fetch('https://wallet-proxy.testnet.concordium.com/v1/ip_info')).json();
const ip = ips.find((x) => x.ipInfo.ipIdentity === 0);
const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const globalContext = await client.getCryptographicParameters();

const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 5 * 60_000));
const payload = createCredentialPayload({
  ipInfo: ip.ipInfo, arsInfos: ip.arsInfos, globalContext, idObject,
  revealedAttributes: [], credNumber, seedAsHex, net: 'Testnet', identityIndex: 0,
}, expiry);
const hd = ConcordiumHdWallet.fromHex(seedAsHex, 'Testnet');
const signingKey = hd.getAccountSigningKey(0, 0, credNumber).toString('hex');
const signature = await signCredentialTransaction(payload, signingKey);
const address = getAccountAddress(payload.unsignedCdi.credId).address;
const hash = await client.sendCredentialDeploymentTransaction(serializeCredentialDeploymentPayload([signature], payload), expiry);
console.log(label, address, 'credential tx', hash.toString?.() ?? hash);
await client.waitForTransactionFinalization(hash);
w.accounts = { ...(w.accounts || {}), [label]: { address, credNumber } };
fs.writeFileSync(`${DIR}/wallet.json`, JSON.stringify(w, null, 2), { mode: 0o600 });
const drop = await fetch(`https://wallet-proxy.testnet.concordium.com/v0/testnetGTUDrop/${address}`, { method: 'PUT' });
console.log('faucet', drop.status, await drop.text());
