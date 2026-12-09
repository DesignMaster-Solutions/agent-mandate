// x402 over HTTP for Agent Mandate: the merchant answers 402 Payment Required with x402 payment requirements,
// the agent pays through its on-chain mandate and retries with an X-PAYMENT header, the merchant checks the
// payment in the mandate contract's state before serving the resource.
// Scheme "mandate" is ours (not the @x402/concordium "exact" scheme): settlement is the mandate contract's `pay`,
// so the owner's per-payment limit, cap, expiry, revocation and Agent Registry checks apply to every x402 payment.
import http from 'node:http';
import crypto from 'node:crypto';

export const NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27'; // CAIP-2 id of Concordium testnet
export const SCHEME = 'mandate';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
export const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString());

/** Payment requirements for one sku; orderRef is single-use and binds the payment to this request. */
export function requirements({ catalog, sku, qty, contract, resource }) {
  const item = catalog.items.find((i) => i.sku === sku);
  if (!item) return null;
  const orderRef = `${sku}x${qty}#x402-${crypto.randomBytes(5).toString('hex')}`;
  return {
    scheme: SCHEME, network: NETWORK, maxAmountRequired: String(item.price * qty * 1e6), asset: 'CCD (microCCD)',
    payTo: catalog.merchant, resource, description: `${qty} x ${item.name}`, mimeType: 'application/json',
    maxTimeoutSeconds: 300, extra: { contract: `<${contract},0>`, orderRef, entrypoint: 'agent_mandate.pay' },
  };
}

export const paymentHeader = (req, paymentId, tx) => b64({ x402Version: 1, scheme: SCHEME, network: NETWORK, payload: { paymentId, tx, orderRef: req.extra.orderRef } });

/**
 * Checks an X-PAYMENT header against the requirements issued for its orderRef.
 * lookup(paymentId) returns the payment from the contract state ({ amount, merchant, order_ref }) or null.
 */
export async function checkPayment(header, issued, used, lookup) {
  let p;
  try { p = unb64(header); } catch { return { ok: false, error: 'malformed X-PAYMENT' }; }
  if (p.scheme !== SCHEME || p.network !== NETWORK) return { ok: false, error: 'unsupported scheme or network' };
  const req = issued.get(p.payload?.orderRef);
  if (!req) return { ok: false, error: 'unknown orderRef' };
  if (used.has(p.payload.orderRef)) return { ok: false, error: 'payment already used' };
  const onChain = await lookup(Number(p.payload.paymentId));
  if (!onChain) return { ok: false, error: 'payment not found in the mandate contract' };
  if (onChain.order_ref !== req.extra.orderRef) return { ok: false, error: 'payment is for another order' };
  if (onChain.merchant !== req.payTo) return { ok: false, error: 'payment went to another merchant' };
  if (BigInt(onChain.amount) < BigInt(req.maxAmountRequired)) return { ok: false, error: 'amount below price' };
  used.add(p.payload.orderRef);
  return { ok: true, req, payment: p.payload, mandateId: onChain.mandate_id };
}

/** Standard x402 `exact` requirements (@x402/concordium): a plain CCD transfer to the merchant, gas paid by feePayer. */
export const exactRequirements = (req, feePayer) => ({
  scheme: 'exact', network: NETWORK, amount: req.maxAmountRequired, asset: 'CCD', payTo: req.payTo, resource: req.resource,
  description: req.description, mimeType: req.mimeType, maxTimeoutSeconds: req.maxTimeoutSeconds, extra: { feePayer },
});

/**
 * Settles an `exact` payment through the facilitator against requirements the server derives itself from the URL,
 * never the ones the client sent. Replays fail on chain: the sender's nonce is already used.
 */
export async function settleExact(p, req, facilitator) {
  const v = await facilitator.verify(p, req);
  if (!v.isValid) return { ok: false, error: `exact payment invalid: ${v.invalidReason ?? 'rejected'}` };
  const s = await facilitator.settle(p, req);
  if (!s.success) return { ok: false, error: `exact settlement failed: ${s.errorReason ?? 'rejected'}` };
  return { ok: true, tx: s.transaction, payer: s.payer };
}

/**
 * Merchant HTTP server: GET /item/<sku>?qty=N is paywalled with x402.
 * With `exact: { facilitator, feePayer }` the 402 also offers the standard `exact` scheme, so any x402 client
 * (no mandate) can buy; a mandate-bound agent keeps using `mandate`.
 */
export function serve({ catalog, contract, lookup, port = 4020, onEvent = () => {}, exact = null }) {
  const issued = new Map(); const used = new Set();
  const srv = http.createServer(async (rq, rs) => {
    const u = new URL(rq.url, `http://${rq.headers.host}`);
    const m = u.pathname.match(/^\/item\/([\w-]+)$/);
    const send = (code, body, headers = {}) => { rs.writeHead(code, { 'content-type': 'application/json', ...headers }); rs.end(JSON.stringify(body)); };
    if (!m) return send(404, { error: 'not found' });
    const header = rq.headers['x-payment'] ?? rq.headers['payment-signature'];
    const fresh = () => requirements({ catalog, sku: m[1], qty: Number(u.searchParams.get('qty') ?? 1), contract, resource: u.href });
    if (!header) {
      const req = fresh();
      if (!req) return send(404, { error: 'unknown sku' });
      issued.set(req.extra.orderRef, req);
      onEvent({ action: 'x402_challenge', orderRef: req.extra.orderRef, amount: req.maxAmountRequired });
      const accepts = exact ? [req, exactRequirements(req, exact.feePayer)] : [req];
      return send(402, { x402Version: 1, error: 'X-PAYMENT header is required', accepts });
    }
    let parsed = null;
    try { parsed = unb64(header); } catch {}
    if (exact && (parsed?.accepted?.scheme ?? parsed?.scheme) === 'exact') {
      const req = fresh();
      if (!req) return send(404, { error: 'unknown sku' });
      const ex = exactRequirements(req, exact.feePayer);
      const r = await settleExact(parsed, ex, exact.facilitator).catch((e) => ({ ok: false, error: String(e.message ?? e) }));
      if (!r.ok) { onEvent({ action: 'x402_refused', scheme: 'exact', error: r.error }); return send(402, { x402Version: 2, error: r.error, accepts: [] }); }
      onEvent({ action: 'x402_served', scheme: 'exact', item: req.description, tx: r.tx, payer: r.payer });
      const receipt = b64({ success: true, transaction: r.tx, network: NETWORK, payer: r.payer });
      return send(200, { item: req.description, payer: r.payer, status: 'paid, shipping' }, { 'x-payment-response': receipt, 'payment-response': receipt });
    }
    const r = await checkPayment(header, issued, used, lookup);
    if (!r.ok) { onEvent({ action: 'x402_refused', error: r.error }); return send(402, { x402Version: 1, error: r.error, accepts: [] }); }
    onEvent({ action: 'x402_served', orderRef: r.req.extra.orderRef, paymentId: r.payment.paymentId, tx: r.payment.tx });
    const receipt = b64({ success: true, transaction: r.payment.tx, network: NETWORK, paymentId: r.payment.paymentId });
    return send(200, { order: r.req.extra.orderRef, item: r.req.description, mandate: String(r.mandateId), status: 'paid, shipping' }, { 'x-payment-response': receipt });
  });
  return new Promise((ok) => srv.listen(port, () => ok(srv)));
}
