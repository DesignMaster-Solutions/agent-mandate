// Merchant page: reads the mandate contract on Concordium testnet from the browser and verifies the owner's ZK identity proof.
import {
  ConcordiumGRPCWebClient, ContractAddress, ContractName, deserializeReceiveError, deserializeReceiveReturnValue,
  EntrypointName, ModuleReference, ReceiveName, serializeUpdateContractParameters, toBuffer, tokenAddressToBase58,
} from '@concordium/web-sdk';
import { challengeFor, verifyAgentBadge, verifyIdentity } from '../verify-core.mjs';

const CCDSCAN = 'https://testnet.ccdscan.io';
const client = new ConcordiumGRPCWebClient('https://grpc.testnet.concordium.com', 20000);
const NAME = ContractName.fromString('agent_mandate');
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ccd = (micro) => Number(BigInt(micro)) / 1e6;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const txLink = (h, label) => `<a href="${CCDSCAN}/?dcount=1&dentity=transaction&dhash=${h}" target="_blank" rel="noopener">${label}</a>`;
const accLink = (a) => `<a class="mono" href="${CCDSCAN}/?dcount=1&dentity=account&daddress=${a}" target="_blank" rel="noopener" title="${a}">${short(a)}</a>`;
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

let deployment, schema, contract;

async function invoke(name, value) {
  const method = ReceiveName.create(NAME, EntrypointName.fromString(name));
  const parameter = value === undefined ? undefined : serializeUpdateContractParameters(NAME, EntrypointName.fromString(name), value, schema);
  const r = await client.invokeContract({ contract, method, parameter });
  if (r.tag !== 'success') {
    const e = r.returnValue ? deserializeReceiveError(r.returnValue.buffer, schema, NAME, EntrypointName.fromString(name)) : r.reason;
    throw new Error(typeof e === 'object' ? Object.keys(e)[0] : String(e));
  }
  return deserializeReceiveReturnValue(r.returnValue.buffer, schema, NAME, EntrypointName.fromString(name));
}

const CHECKS = [
  ['hashMatchesChain', 'The proof file is the one the owner committed on chain (SHA-256)'],
  ['termsMatchChain', 'The proof was made for exactly these mandate terms'],
  ['zkProofValid', 'Zero-knowledge proof is valid against the credential commitments on chain'],
  ['challengeMatches', 'Proof is bound to this mandate (challenge = hash of the terms)'],
  ['ageStatement', 'Statement proven: date of birth makes the owner 18 or older'],
  ['credentialActive', 'Identity credential is active (issued by a Concordium identity provider)'],
  ['credentialBelongsToOwner', 'Credential belongs to the account that owns the mandate'],
  ['badgeValid', 'The agent holds a valid Verified by Concordium badge (CIS-8004 Agent Registry, card hash on chain, Active)'],
  ['agentOwnedByMandateOwner', 'The registered agent is owned by that same verified person'],
  ['badgeIsMandateToken', 'The badge is the agent the mandate names (and the contract re-checks the registry on every payment)'],
];
const badgeOf = (token) => {
  const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, BigInt(token), true);
  const hex = [...new Uint8Array(v.buffer)].map((x) => x.toString(16).padStart(2, '0')).join('');
  return tokenAddressToBase58({ contract: ContractAddress.create(12802n, 0n), id: hex });
};

function renderChecks(state) {
  $('#checks').innerHTML = CHECKS.map(([k, label]) => {
    const v = state[k];
    const cls = v === undefined ? 'pending' : v ? 'pass' : 'fail';
    return `<li class="${cls}"><span class="mark" aria-hidden="true"></span><span>${label}</span><span class="tag">${v === undefined ? 'checking' : v ? 'pass' : 'fail'}</span></li>`;
  }).join('');
}

async function show(pid) {
  $('#payment').innerHTML = '<p class="muted">Reading testnet…</p>';
  $('#verdict').className = 'verdict pending'; $('#verdict').textContent = 'Verifying who stands behind the agent…';
  renderChecks({});
  const p = await invoke('view_payment', pid);
  const m = await invoke('view_mandate', p.mandate_id);
  const log = await fetch('log/actions.jsonl', { cache: 'no-store' }).then((r) => r.text()).then((t) => t.trim().split('\n').filter(Boolean).map(JSON.parse)).catch(() => []);
  const tx = log.find((l) => l.orderRef === p.order_ref && l.action === 'pay')?.tx;
  const spentPct = Math.min(100, (ccd(m.spent) / ccd(m.cap)) * 100);
  $('#payment').innerHTML = `
    <div class="amount"><span>${ccd(p.amount)}</span> CCD</div>
    <dl>
      <dt>Order</dt><dd class="mono">${esc(p.order_ref)}</dd>
      <dt>Paid to</dt><dd>${accLink(p.merchant)}</dd>
      <dt>When</dt><dd>${new Date(p.time).toUTCString()}</dd>
      <dt>Transaction</dt><dd>${tx ? txLink(tx, short(tx)) : '<span class="muted">see contract history</span>'}</dd>
    </dl>`;
  $('#mandate').innerHTML = `
    <p class="purpose">“${esc(m.purpose)}”</p>
    <div class="meter" role="img" aria-label="${ccd(m.spent)} of ${ccd(m.cap)} CCD spent"><i style="--w:${spentPct}%"></i></div>
    <p class="meter-label"><b>${ccd(m.spent)}</b> of ${ccd(m.cap)} CCD spent · max ${ccd(m.max_per_payment)} CCD per payment</p>
    <dl>
      <dt>Mandate</dt><dd>#${p.mandate_id} · ${m.revoked ? '<b class="bad">revoked</b>' : new Date(m.expiry) < new Date() ? '<b class="bad">expired</b>' : '<b class="good">active</b>'}</dd>
      <dt>Owner</dt><dd>${accLink(m.owner)}</dd>
      <dt>Agent</dt><dd>${accLink(m.agent)}</dd>
      <dt>Agent badge</dt><dd><a class="mono" href="https://agent-registry-mcp.concordium.com/v1/badge-check/${badgeOf(m.agent_token)}" target="_blank" rel="noopener">${badgeOf(m.agent_token)}</a> <span class="muted small">CIS-8004 token ${m.agent_token}</span></dd>
      <dt>Merchant</dt><dd>${accLink(m.merchant)}</dd>
      <dt>Expires</dt><dd>${new Date(m.expiry).toUTCString()}</dd>
    </dl>`;
  const state = {};
  const proofHash = m.identity_proof?.Some?.[0];
  const file = await fetch(`proofs/mandate-${p.mandate_id}.json`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!proofHash || !file) {
    CHECKS.forEach(([k]) => (state[k] = false)); renderChecks(state);
    $('#verdict').className = 'verdict fail'; $('#verdict').textContent = 'No identity proof for this mandate.';
    return;
  }
  const tick = async (k, v) => { state[k] = await v; renderChecks(state); await new Promise((r) => setTimeout(r, 180)); };
  await tick('hashMatchesChain', (await sha256(file.presentation)) === proofHash);
  const t = file.terms;
  await tick('termsMatchChain', t.owner === m.owner && t.agent === m.agent && Number(t.agentToken) === Number(m.agent_token) && t.merchant === m.merchant && t.cap === String(m.cap)
    && t.maxPerPayment === String(m.max_per_payment) && t.purpose === m.purpose && new Date(t.expiry).getTime() === new Date(m.expiry).getTime()
    && String(t.contract) === String(deployment.contract.index));
  const rep = await verifyIdentity(client, file.presentation, { owner: m.owner, challenge: challengeFor(t, sha256) }, sha256);
  for (const k of ['zkProofValid', 'challengeMatches', 'ageStatement', 'credentialActive', 'credentialBelongsToOwner']) await tick(k, !!rep.checks[k]);
  const b = await verifyAgentBadge(fetch, badgeOf(m.agent_token), m).catch(() => ({ checks: {} }));
  for (const k of ['badgeValid', 'agentOwnedByMandateOwner', 'badgeIsMandateToken']) await tick(k, !!b.checks[k]);
  const ok = CHECKS.every(([k]) => state[k]);
  $('#verdict').className = `verdict ${ok ? 'pass' : 'fail'}`;
  $('#verdict').textContent = ok
    ? 'Verified: a real person with a Concordium identity, 18 or older, owns this registered agent and authorized it for this purchase. Nothing else about them was revealed.'
    : 'Not verified. Do not ship this order.';
}

async function main() {
  deployment = await fetch('deployment.json', { cache: 'no-store' }).then((r) => r.json());
  contract = ContractAddress.create(BigInt(deployment.contract.index), 0n);
  schema = toBuffer((await client.getEmbeddedSchema(ModuleReference.fromHexString(deployment.module.ref))).buffer);
  $('#contract').innerHTML = `<a href="${CCDSCAN}/?dcount=1&dentity=contract&dcontractAddressIndex=${deployment.contract.index}&dcontractAddressSubIndex=0" target="_blank" rel="noopener">contract &lt;${deployment.contract.index},0&gt;</a>`;
  const counts = await invoke('view_counts');
  const n = Number(counts.payments);
  const sel = $('#pick');
  sel.innerHTML = [...Array(n).keys()].reverse().map((i) => `<option value="${i}">Payment #${i}</option>`).join('');
  const fromHash = Number(new URLSearchParams(location.search).get('payment'));
  const start = Number.isInteger(fromHash) && fromHash >= 0 && fromHash < n && location.search ? fromHash : n - 1;
  sel.value = String(start);
  sel.addEventListener('change', () => { history.replaceState(null, '', `?payment=${sel.value}`); show(Number(sel.value)).catch(fail); });
  const log = await fetch('log/actions.jsonl', { cache: 'no-store' }).then((r) => r.text()).then((t) => t.trim().split('\n').filter(Boolean).map(JSON.parse)).catch(() => []);
  const label = { create_mandate: 'Owner created mandate', refuse: 'Agent refused', pay: 'Agent paid', pay_rejected_on_chain: 'Contract rejected payment', revoke: 'Owner revoked mandate' };
  $('#activity').innerHTML = log.slice().reverse().map((l) => `<li class="${l.action}">
    <span class="when">${new Date(l.at).toISOString().slice(0, 16).replace('T', ' ')}</span>
    <span class="what">${label[l.action] ?? l.action} · mandate #${l.mandate}${l.amount ? ` · ${l.amount} CCD` : ''}${l.sku ? ` · ${esc(l.sku)}` : ''}${l.reason ? ` · <b>${esc(l.reason)}</b>` : ''}</span>
    <span class="where">${l.tx ? txLink(l.tx, 'on chain') : 'no transaction sent'}</span></li>`).join('');
  if (n === 0) { $('#payment').innerHTML = '<p class="muted">No payments yet.</p>'; return; }
  await show(start);
}

function fail(e) { console.error(e); $('#verdict').className = 'verdict fail'; $('#verdict').textContent = `Could not read testnet: ${e.message}`; }
main().catch(fail);
