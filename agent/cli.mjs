#!/usr/bin/env node
// Agent Mandate CLI. Roles: owner (creates/revokes mandates), agent (buys within a mandate), merchant (verifies payments).
import fs from 'node:fs';
import { AccountAddress } from '@concordium/web-sdk';
import { account, contractAddress, deployment, errName, invoke, update, txUrl, ROOT } from './lib.mjs';
import { challengeFor, prove, sha256, verify } from './identity.mjs';
import { verifyAgentBadge } from './verify-core.mjs';
import { tool } from './registry.mjs';
import { serve, paymentHeader, unb64, NETWORK } from './x402.mjs';
import { ExactConcordiumScheme as ExactClient } from '@x402/concordium/exact/client';
import { ExactConcordiumScheme as ExactFacilitator } from '@x402/concordium/exact/facilitator';
import { toConcordiumFacilitatorSigner } from '@x402/concordium';

const GRPC = { host: 'grpc.testnet.concordium.com', port: 20000, useTls: true };

const CATALOG = `${ROOT}docs/catalog.json`;
const PROOFS = `${ROOT}docs/proofs`;
const LOG = `${ROOT}docs/log/actions.jsonl`;
const REASONS = {
  NotAgent: 'this agent account is not the one named in the mandate',
  Revoked: 'the owner revoked this mandate',
  Expired: 'the mandate has expired',
  OverPerPaymentLimit: 'the amount is above the per-payment limit the owner set',
  OverMandateCap: 'the amount would exceed the total the owner allowed',
  UnknownMandate: 'there is no such mandate',
  WrongMerchant: 'the mandate only allows paying a different merchant',
  AgentRevokedInRegistry: 'the owner revoked this agent in the Concordium Agent Registry',
  AgentWalletMismatch: 'this account is not the agent wallet registered in the Agent Registry',
  AgentNotOwnedByOwner: 'the agent in the Agent Registry is not owned by the mandate owner',
  AgentNotRegistered: 'the agent is not registered in the Concordium Agent Registry',
};
const toCcd = (micro) => Number(BigInt(micro)) / 1e6;
const micro = (ccdValue) => String(Math.round(Number(ccdValue) * 1e6));
const addr = (labelOrAddr) => (labelOrAddr.length > 40 ? labelOrAddr : account(labelOrAddr).address.address);
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const flag = (name) => args.includes(`--${name}`);

async function mandate(id) {
  const r = await invoke('view_mandate', Number(id));
  if (!r.ok) throw new Error(`mandate ${id}: ${errName(r.error)}`);
  return r.value;
}

function printMandate(id, m) {
  console.log(`Mandate #${id}  (contract <${deployment().contract.index},0> on Concordium testnet)`);
  console.log(`  owner     ${m.owner}`);
  console.log(`  agent     ${m.agent}  (Agent Registry token ${m.agent_token})`);
  console.log(`  merchant  ${m.merchant}`);
  console.log(`  purpose   ${m.purpose}`);
  console.log(`  cap       ${toCcd(m.cap)} CCD   spent ${toCcd(m.spent)} CCD   per payment <= ${toCcd(m.max_per_payment)} CCD`);
  console.log(`  expiry    ${m.expiry}   ${m.revoked ? 'REVOKED' : 'active'}`);
  console.log(`  identity  ${m.identity_proof?.Some ? `ZK proof sha256 ${m.identity_proof.Some[0]}` : 'none'}`);
}

const commands = {
  // owner create --agent agent --merchant merchant --cap 50 --per 20 --days 7 --purpose "..."
  async 'owner create'() {
    const owner = account(opt('as', 'owner'));
    const terms = {
      contract: deployment().contract.index, owner: owner.address.address, agent: addr(opt('agent', 'agent')),
      agentToken: Number(opt('token', deployment().agentRegistry.tokenId)),
      merchant: addr(opt('merchant', 'merchant')), cap: micro(opt('cap', 50)), maxPerPayment: micro(opt('per', 20)),
      expiry: new Date(Date.now() + Number(opt('days', 7)) * 86400e3).toISOString().replace(/\.\d+Z$/, 'Z'),
      purpose: opt('purpose', 'Buy coffee supplies'),
    };
    const id = Number((await invoke('view_counts')).value.mandates);
    console.log(`1/2 Proving in zero knowledge that a verified person (18+) owns ${terms.owner.slice(0, 8)}...`);
    const credNumber = JSON.parse(fs.readFileSync(`${process.env.HOME}/Backups/agent-mandate/wallet.json`)).accounts[owner.label].credNumber;
    const presentation = (await prove(credNumber, challengeFor(terms))).toString();
    const proofHash = sha256(presentation);
    console.log(`    proof ok, sha256 ${proofHash}`);
    console.log(`2/2 Escrowing ${toCcd(terms.cap)} CCD into mandate #${id}...`);
    const r = await update(owner, 'create_mandate', {
      agent: terms.agent, agent_token: terms.agentToken, merchant: terms.merchant, max_per_payment: terms.maxPerPayment, expiry: terms.expiry,
      purpose: terms.purpose, identity_proof: { Some: [proofHash] },
    }, toCcd(terms.cap));
    if (r.summary.transactionType !== 'update' || r.summary.rejectReason) {
      throw new Error(`create failed ${txUrl(r.hash)} ${JSON.stringify(r.summary.rejectReason, (k, v) => (typeof v === 'bigint' ? `${v}` : v))}`);
    }
    fs.writeFileSync(`${PROOFS}/mandate-${id}.json`, JSON.stringify({ terms, presentation }, null, 2) + '\n');
    log({ role: 'owner', action: 'create_mandate', mandate: id, tx: r.hash });
    console.log(`    created ${txUrl(r.hash)}`);
    printMandate(id, await mandate(id));
  },

  async 'owner revoke'() {
    const id = Number(args[2]);
    const r = await update(account(opt('as', 'owner')), 'revoke', id);
    const rejected = r.summary.rejectReason;
    log({ role: 'owner', action: 'revoke', mandate: id, tx: r.hash, rejected: !!rejected });
    console.log(rejected ? `revoke rejected on chain ${txUrl(r.hash)}` : `revoked, unspent CCD refunded ${txUrl(r.hash)}`);
  },

  async show() { const id = Number(args[1]); printMandate(id, await mandate(id)); },

  // agent buy <mandateId> <sku> [qty] [--force] [--sponsor owner]  (sponsor co-signs and pays the gas)
  async 'agent buy'() {
    const [id, sku, qty = 1] = [Number(args[2]), args[3], Number(args[4] ?? 1)];
    const agent = account(opt('as', 'agent'));
    const catalog = JSON.parse(fs.readFileSync(CATALOG));
    const item = catalog.items.find((i) => i.sku === sku);
    if (!item) throw new Error(`unknown sku ${sku}`);
    const amount = item.price * qty;
    const orderRef = `${sku}x${qty}#${Date.now().toString(36)}`;
    console.log(`Task: buy ${qty} x ${item.name} from ${catalog.name} = ${amount} CCD (order ${orderRef})`);
    const m = await mandate(id);
    let reason = null;
    if (m.merchant !== catalog.merchant) reason = 'WrongMerchant';
    else {
      const chk = await invoke('check', { mandate_id: id, agent: agent.address.address, amount: micro(amount) }, agent.address);
      if (!chk.ok) reason = errName(chk.error);
    }
    if (reason && !flag('force')) {
      console.log(`REFUSED: ${REASONS[reason] ?? reason} (${reason}). No transaction sent.`);
      log({ role: 'agent', action: 'refuse', mandate: id, sku, qty, amount, reason });
      return;
    }
    if (reason) console.log(`Mandate says no (${reason}), sending anyway because of --force to show the contract enforces it...`);
    else console.log(`Mandate #${id} allows it (spent ${toCcd(m.spent)}/${toCcd(m.cap)} CCD). Paying through the contract...`);
    const sponsor = opt('sponsor') ? account(opt('sponsor')) : null;
    const r = await update(agent, 'pay', { mandate_id: id, amount: micro(amount), order_ref: orderRef }, 0, sponsor);
    const rejected = r.summary.rejectReason;
    const fee = r.summary.sponsor ? { feePaidBy: r.summary.sponsor.sponsor.address, fee: r.summary.sponsor.cost.toString() } : {};
    if (r.summary.sponsor) console.log(`Gas sponsored by ${sponsor.label} (${fee.feePaidBy}): the agent wallet paid no fee.`);
    log({ role: 'agent', action: rejected ? 'pay_rejected_on_chain' : 'pay', mandate: id, sku, qty, amount, orderRef, tx: r.hash, ...fee });
    console.log(rejected ? `REJECTED ON CHAIN, nothing moved: ${txUrl(r.hash)}` : `PAID ${amount} CCD to merchant: ${txUrl(r.hash)}`);
  },

  // merchant serve [--port 4020] [--exact-sponsor owner]: x402 paywall, GET /item/<sku>?qty=N answers 402 until paid.
  // With --exact-sponsor the 402 also offers the standard @x402/concordium `exact` scheme; that account is the facilitator and pays the gas.
  async 'merchant serve'() {
    const port = Number(opt('port', 4020));
    const lookup = async (id) => { const r = await invoke('view_payment', id); return r.ok ? r.value : null; };
    const fp = opt('exact-sponsor') ? account(opt('exact-sponsor')) : null;
    const exact = fp && { feePayer: fp.address.address, facilitator: new ExactFacilitator({ signer: toConcordiumFacilitatorSigner(fp.address.address, fp.key, GRPC) }) };
    await serve({ catalog: JSON.parse(fs.readFileSync(CATALOG)), contract: deployment().contract.index, lookup, port, exact,
      onEvent: (e) => { log({ role: 'merchant', ...e }); console.log(`[merchant] ${JSON.stringify(e)}`); } });
    console.log(`x402 merchant on http://localhost:${port}/item/<sku>`);
    await new Promise(() => {});
  },

  // agent fetch <mandateId> <url> [--sponsor owner]: x402 client, pays the 402 through the mandate and retries
  async 'agent fetch'() {
    const [id, url] = [Number(args[2]), args[3]];
    const agent = account(opt('as', 'agent'));
    const first = await fetch(url);
    console.log(`GET ${url} -> ${first.status}`);
    if (first.status !== 402) return console.log(await first.text());
    const req = (await first.json()).accepts.find((a) => a.scheme === 'mandate');
    if (!req) throw new Error('merchant offers no mandate scheme');
    console.log(`402 Payment Required: ${Number(req.maxAmountRequired) / 1e6} CCD to ${req.payTo}, order ${req.extra.orderRef}`);
    const m = await mandate(id);
    let reason = m.merchant !== req.payTo ? 'WrongMerchant' : null;
    if (!reason) {
      const chk = await invoke('check', { mandate_id: id, agent: agent.address.address, amount: req.maxAmountRequired }, agent.address);
      if (!chk.ok) reason = errName(chk.error);
    }
    if (reason) {
      log({ role: 'agent', action: 'x402_refuse', mandate: id, orderRef: req.extra.orderRef, reason });
      return console.log(`REFUSED: ${REASONS[reason] ?? reason} (${reason}). No transaction sent.`);
    }
    const sponsor = opt('sponsor') ? account(opt('sponsor')) : null;
    const r = await update(agent, 'pay', { mandate_id: id, amount: req.maxAmountRequired, order_ref: req.extra.orderRef }, 0, sponsor);
    if (r.summary.rejectReason) return console.log(`REJECTED ON CHAIN, nothing moved: ${txUrl(r.hash)}`);
    const n = Number((await invoke('view_counts')).value.payments);
    let pid = -1;
    for (let i = n - 1; i >= Math.max(0, n - 50) && pid < 0; i--) if ((await invoke('view_payment', i)).value?.order_ref === req.extra.orderRef) pid = i;
    console.log(`PAID through mandate #${id}, payment #${pid}${r.summary.sponsor ? ', gas sponsored by ' + sponsor.label : ''}: ${txUrl(r.hash)}`);
    log({ role: 'agent', action: 'x402_pay', mandate: id, orderRef: req.extra.orderRef, payment: pid, tx: r.hash });
    const second = await fetch(url, { headers: { 'X-PAYMENT': paymentHeader(req, pid, r.hash) } });
    console.log(`GET ${url} with X-PAYMENT -> ${second.status} ${await second.text()}`);
    const rcpt = second.headers.get('x-payment-response');
    if (rcpt) console.log(`X-PAYMENT-RESPONSE ${JSON.stringify(unb64(rcpt))}`);
    const replay = await fetch(url, { headers: { 'X-PAYMENT': paymentHeader(req, pid, r.hash) } });
    console.log(`replay of the same X-PAYMENT -> ${replay.status} ${await replay.text()}`);
  },

  // buyer fetch <url> [--as agent]: a plain x402 client with no mandate, pays with the standard `exact` scheme
  async 'buyer fetch'() {
    const url = args[2];
    const who = account(opt('as', 'agent'));
    const first = await fetch(url);
    console.log(`GET ${url} -> ${first.status}`);
    if (first.status !== 402) return console.log(await first.text());
    const req = (await first.json()).accepts.find((a) => a.scheme === 'exact' && a.network === NETWORK);
    if (!req) throw new Error('merchant offers no exact scheme');
    console.log(`402 Payment Required (exact): ${Number(req.amount) / 1e6} CCD to ${req.payTo}, gas paid by facilitator ${req.extra.feePayer}`);
    const client = new ExactClient({ accountAddress: who.address, signer: who.signer }, { grpcUrl: `${GRPC.host}:${GRPC.port}`, useTls: true });
    const header = Buffer.from(JSON.stringify({ ...(await client.createPaymentPayload(2, req)), accepted: req })).toString('base64');
    const second = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': header } });
    console.log(`GET ${url} with PAYMENT-SIGNATURE -> ${second.status} ${await second.text()}`);
    const rcpt = second.headers.get('payment-response');
    if (rcpt) { const r = unb64(rcpt); console.log(`PAYMENT-RESPONSE ${JSON.stringify(r)}\n${txUrl(r.transaction)}`); }
    const replay = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': header } });
    console.log(`replay of the same PAYMENT-SIGNATURE -> ${replay.status} ${await replay.text()}`);
  },

  // merchant verify <paymentId>
  async 'merchant verify'() {
    const pid = Number(args[2]);
    const pr = await invoke('view_payment', pid);
    if (!pr.ok) throw new Error(`payment ${pid}: ${errName(pr.error)}`);
    const p = pr.value;
    console.log(`Payment #${pid}: ${toCcd(p.amount)} CCD to ${p.merchant}, order ${p.order_ref}, at ${p.time}, under mandate #${p.mandate_id}`);
    const m = await mandate(p.mandate_id);
    printMandate(p.mandate_id, m);
    const file = `${PROOFS}/mandate-${p.mandate_id}.json`;
    if (!fs.existsSync(file) || !m.identity_proof?.Some) return console.log('No identity proof for this mandate.');
    const { terms, presentation } = JSON.parse(fs.readFileSync(file));
    const termsMatch = terms.owner === m.owner && terms.agent === m.agent && terms.merchant === m.merchant
      && Number(terms.agentToken) === Number(m.agent_token) && new Date(terms.expiry).getTime() === new Date(m.expiry).getTime() && terms.cap === String(m.cap) && terms.maxPerPayment === String(m.max_per_payment) && terms.purpose === m.purpose;
    const rep = await verify(presentation, { owner: m.owner, challenge: challengeFor(terms) });
    rep.checks.hashMatchesChain = rep.proofHash === m.identity_proof.Some[0];
    rep.checks.termsMatchChain = termsMatch;
    const badge = (await tool('token_address', { contract_index: 12802, contract_subindex: 0, token_id: Number(m.agent_token) })).token_address;
    console.log(`  Agent Registry badge ${badge} (CIS-8004 <12802,0> token ${m.agent_token})`);
    Object.assign(rep.checks, (await verifyAgentBadge(fetch, badge, m)).checks);
    rep.ok = Object.values(rep.checks).every(Boolean);
    for (const [k, v] of Object.entries(rep.checks)) console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`);
    console.log(rep.ok ? 'VERIFIED: a person with a Concordium identity, 18+, owns this registered agent and authorized it for these terms.' : 'NOT VERIFIED');
  },
};

const key = commands[`${args[0]} ${args[1]}`] ? `${args[0]} ${args[1]}` : args[0];
if (!commands[key]) {
  console.log('usage: cli.mjs owner create [--cap 50 --per 20 --days 7 --purpose "..."] | owner revoke <id> | show <id>\n'
    + '       cli.mjs agent buy <mandateId> <sku> [qty] [--force] [--sponsor owner] | merchant verify <paymentId>\n'
    + '       cli.mjs merchant serve [--port 4020] [--exact-sponsor owner] | agent fetch <mandateId> <url> [--sponsor owner]   (x402)\n'
    + '       cli.mjs buyer fetch <url> [--as agent]   (standard x402 exact scheme, no mandate)');
  process.exit(1);
}
await commands[key]();
process.exit(0);
