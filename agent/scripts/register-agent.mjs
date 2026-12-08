// Register the shopping agent in the Concordium Agent Registry (CIS-8004) on testnet, owned by the verified owner
// account, with an Agent Card that carries the Verified by Concordium badge and points to the mandate contract.
// Pass 1: register with a pre-mint card. Pass 2: card with the token address + our extension, re-anchored by hash.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { account, deployment, updateRaw, txUrl, ROOT, DEPLOYMENT } from '../lib.mjs';
import { tool, checkBadge, REGISTRY } from '../registry.mjs';

const owner = account('owner');
const agent = account('agent');
const SITE = 'https://designmaster-solutions.github.io/agent-mandate';
const CARD_PATH = `${ROOT}docs/.well-known/agent-card.json`;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const d = deployment();
const base = {
  name: 'Agent Mandate shopper',
  description: 'Shopping agent that only pays through an on-chain mandate: a verified person escrows CCD, sets the merchant, a per-payment limit, a total cap and an expiry, and the mandate contract moves the money. Outside the mandate it refuses.',
  agent_uri: `${SITE}/.well-known/agent-card.json`, owner_account: owner.address.address, agent_wallet: agent.address.address,
  skills: [{ id: 'pay-within-mandate', name: 'Pay within mandate', description: 'Buys from the allowed merchant and pays through the mandate contract, or refuses and says why.', tags: ['payments', 'mandate', 'concordium'] }],
  provider: { organization: 'Design Master Solutions LLC', url: 'https://www.designmastersolutions.com' },
  documentation_url: 'https://github.com/DesignMaster-Solutions/agent-mandate',
};

function write(cardJson, tokenId) {
  const card = JSON.parse(cardJson);
  if (tokenId !== undefined) {
    card.capabilities.extensions.push({
      uri: 'https://github.com/DesignMaster-Solutions/agent-mandate/blob/main/README.md#agent-card-extension',
      description: 'Agent Mandate: this agent pays only through the mandate contract below; merchants verify the mandate and the owner ZK identity proof.',
      required: false,
      params: { mandateContract: `ccd:4221332d34e1694168c2a0c0b3fd0f27:${d.contract.index}.0`, merchantView: SITE + '/' },
    });
  }
  const bytes = JSON.stringify(card, null, 2) + '\n';
  fs.mkdirSync(`${ROOT}docs/.well-known`, { recursive: true });
  fs.writeFileSync(CARD_PATH, bytes);
  return sha(bytes);
}

let tokenId = d.agentRegistry?.tokenId;
if (tokenId === undefined) {
  const pre = await tool('build_agent_card', base);
  const hash = write(pre.agent_card_json);
  const reg = await tool('build_register', {
    sender: owner.address.address, agent_uri: base.agent_uri, metadata_hash_hex: hash,
    initial_metadata: [{ key: 'agentMandate', value_hex: Buffer.from(`${d.contract.index},0`).toString('hex') }],
  });
  const r = await updateRaw(owner, REGISTRY, reg.receive_name, reg.parameter_hex, reg.suggested_energy);
  if (r.summary.rejectReason) throw new Error(`register rejected ${txUrl(r.hash)}`);
  const ev = r.summary.events.flatMap((e) => e.events ?? []).map((x) => x.toString?.() ?? String(x));
  const mint = ev.find((h) => h.startsWith('fe'));
  tokenId = Number(Buffer.from(mint.slice(4, 20), 'hex').readBigUInt64LE()); // fe | len(08) | u64 LE
  console.log('registered token', tokenId, txUrl(r.hash));
  d.agentRegistry = { contract: `${REGISTRY.index},${REGISTRY.subindex}`, tokenId, registerTx: r.hash };
}
const card = await tool('build_agent_card', { ...base, token_id: tokenId });
const hash = write(card.agent_card_json, tokenId);
const set = await tool('build_set_agent_uri', { token_id: tokenId, agent_uri: base.agent_uri, metadata_hash_hex: hash, sender: owner.address.address });
const s = await updateRaw(owner, REGISTRY, set.receive_name, set.parameter_hex, set.suggested_energy ?? 30000);
if (s.summary.rejectReason) throw new Error(`setAgentURI rejected ${txUrl(s.hash)}`);
d.agentRegistry = { ...d.agentRegistry, badge: card.token_address, cardHash: hash, setUriTx: s.hash };
fs.writeFileSync(DEPLOYMENT, JSON.stringify(d, null, 2) + '\n');
console.log('badge', card.token_address, 'card sha256', hash, txUrl(s.hash));
