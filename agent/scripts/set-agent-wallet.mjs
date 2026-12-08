// Bind the agent account as the registry's on-chain agentWallet (proof of control: signed by the agent key).

import { account, deployment, updateRaw, txUrl } from '../lib.mjs';
import { tool, REGISTRY } from '../registry.mjs';

const owner = account('owner');
const agent = account('agent');
const tokenId = deployment().agentRegistry.tokenId;
const deadline = Date.now() + 10 * 60_000;
const args = { token_id: tokenId, new_wallet: agent.address.address, deadline_unix_ms: deadline };
const canon = await tool('set_agent_wallet_canonical_bytes', args);
const bytes = Buffer.from(canon.bytes_hex, 'hex');

const sig = await agent.signer.sign(bytes); // the tool expects a raw ed25519 signature over the canonical bytes
const built = await tool('build_set_agent_wallet', { ...args, signature_hex: sig[0][0], sender: owner.address.address });
const r = await updateRaw(owner, REGISTRY, built.receive_name, built.parameter_hex, built.suggested_energy ?? 30000);
console.log(r.summary.rejectReason ? `rejected ${JSON.stringify(r.summary.rejectReason, (k, v) => (typeof v === 'bigint' ? `${v}` : v))}` : 'agentWallet set', txUrl(r.hash));
console.log(await tool('get_agent_wallet', { token_id: tokenId }).catch((e) => e.message));
