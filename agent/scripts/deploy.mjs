// Deploy the compiled module (if new) and initialize one contract instance on testnet; writes deployment.json.
import fs from 'node:fs';
import { AccountTransactionType, CcdAmount, Energy, ModuleReference, ContractName, Parameter } from '@concordium/web-sdk';
import { account, send, ROOT, DEPLOYMENT, txUrl } from '../lib.mjs';

const owner = account('owner');
const source = fs.readFileSync(`${ROOT}contract/dist/module.wasm.v1`);
let moduleRef = process.env.MODULE_REF, moduleTx = process.env.MODULE_TX;
if (!moduleRef) {
  const d = await send(owner, AccountTransactionType.DeployModule, { source }, 0n);
  if (d.summary.transactionType !== 'deployModule' || !d.summary.moduleDeployed) throw new Error(`deploy failed: ${d.hash}`);
  moduleRef = d.summary.moduleDeployed.contents; moduleTx = d.hash;
  console.log('module', moduleRef, txUrl(moduleTx));
}
const i = await send(owner, AccountTransactionType.InitContract, {
  amount: CcdAmount.zero(), moduleRef: ModuleReference.fromHexString(moduleRef),
  initName: ContractName.fromString('agent_mandate'), param: Parameter.empty(), maxContractExecutionEnergy: Energy.create(10000),
});
const addr = i.summary.contractInitialized?.address;
if (!addr) throw new Error(`init failed: ${i.hash} ${JSON.stringify(i.summary, (k, v) => (typeof v === 'bigint' ? `${v}` : v))}`);
const out = { network: 'testnet', module: { ref: moduleRef, tx: moduleTx }, contract: { index: `${addr.index}`, subindex: 0, initTx: i.hash } };
fs.writeFileSync(DEPLOYMENT, JSON.stringify(out, null, 2) + '\n');
console.log('contract', `<${addr.index},0>`, txUrl(i.hash));
