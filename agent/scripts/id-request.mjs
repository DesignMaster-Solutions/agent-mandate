// Step 1 of testnet account creation: identity request to the Concordium Test IDP.
// Secrets live in WALLET (outside the repo).
import fs from 'node:fs';
import bip39 from 'bip39';
import { createIdentityRequest } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

const WALLET = process.env.WALLET || `${process.env.HOME}/Backups/agent-mandate/wallet.json`;
let w = fs.existsSync(WALLET) ? JSON.parse(fs.readFileSync(WALLET)) : {};
if (!w.mnemonic) { w.mnemonic = bip39.generateMnemonic(256); fs.writeFileSync(WALLET, JSON.stringify(w, null, 2), { mode: 0o600 }); }
const seed = bip39.mnemonicToSeedSync(w.mnemonic).toString('hex');

const ips = await (await fetch('https://wallet-proxy.testnet.concordium.com/v1/ip_info')).json();
const ip = ips.find((x) => x.ipInfo.ipIdentity === 0);
const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const globalContext = await client.getCryptographicParameters();
const req = createIdentityRequest({
  ipInfo: ip.ipInfo, arsInfos: ip.arsInfos, globalContext,
  arThreshold: Math.min(Object.keys(ip.arsInfos).length - 1, 255),
  seed, net: 'Testnet', identityIndex: 0,
});
const params = new URLSearchParams({ scope: 'identity', response_type: 'code', redirect_uri: 'http://localhost/agent-mandate', state: JSON.stringify({ idObjectRequest: req }) });
fs.writeFileSync(process.env.HOME+"/Backups/agent-mandate/idreq.json", JSON.stringify(req)); console.log(JSON.stringify(req).slice(0,400), Object.keys(req.value));
const r = await fetch(`${ip.metadata.issuanceStart}?${params}`, { redirect: "manual" });
console.log(r.status, r.headers.get('location'));
console.log((await r.text()).slice(0, 1500));
