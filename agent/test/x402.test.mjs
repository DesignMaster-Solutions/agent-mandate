// Offline test of the x402 merchant check: only a payment in the contract for this order, merchant and price is accepted, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { requirements, paymentHeader, checkPayment } from '../x402.mjs';

const catalog = { merchant: 'MERCHANT', items: [{ sku: 'beans-1kg', name: 'Coffee beans', price: 12 }] };
const setup = (onChain) => {
  const req = requirements({ catalog, sku: 'beans-1kg', qty: 1, contract: 13336, resource: 'http://x/item/beans-1kg' });
  const issued = new Map([[req.extra.orderRef, req]]);
  const pay = { mandate_id: 2n, amount: '12000000', merchant: 'MERCHANT', order_ref: req.extra.orderRef, ...onChain };
  return { req, issued, used: new Set(), lookup: async (id) => (id === 7 ? pay : null) };
};

test('402 requirements carry price in microCCD, payTo and a single-use orderRef', () => {
  const { req } = setup();
  assert.equal(req.maxAmountRequired, '12000000');
  assert.equal(req.payTo, 'MERCHANT');
  assert.match(req.extra.orderRef, /^beans-1kgx1#x402-[0-9a-f]{10}$/);
});

test('valid payment is accepted once, replay is refused', async () => {
  const { req, issued, used, lookup } = setup();
  const h = paymentHeader(req, 7, 'abc');
  assert.equal((await checkPayment(h, issued, used, lookup)).ok, true);
  assert.equal((await checkPayment(h, issued, used, lookup)).error, 'payment already used');
});

for (const [name, onChain, id, err] of [
  ['other order', { order_ref: 'x' }, 7, 'payment is for another order'],
  ['other merchant', { merchant: 'EVIL' }, 7, 'payment went to another merchant'],
  ['underpaid', { amount: '11999999' }, 7, 'amount below price'],
  ['not in contract', {}, 8, 'payment not found in the mandate contract'],
]) {
  test(`refused: ${name}`, async () => {
    const { req, issued, used, lookup } = setup(onChain);
    assert.equal((await checkPayment(paymentHeader(req, id, 'abc'), issued, used, lookup)).error, err);
  });
}

test('exact scheme: 402 offers it, settlement uses the server price, not the one the client sent', async () => {
  const { serve, exactRequirements } = await import('../x402.mjs');
  const seen = [];
  const facilitator = {
    verify: async (p, req) => { seen.push(req); return { isValid: req.amount === '12000000' && req.payTo === 'MERCHANT' }; },
    settle: async () => ({ success: true, transaction: 'tx1', payer: 'BUYER' }),
  };
  const srv = await serve({ catalog, contract: 13336, lookup: async () => null, port: 0, exact: { facilitator, feePayer: 'SPONSOR' } });
  const url = `http://127.0.0.1:${srv.address().port}/item/beans-1kg`;
  try {
    const ch = await (await fetch(url)).json();
    const ex = ch.accepts.find((a) => a.scheme === 'exact');
    assert.deepEqual([ex.amount, ex.payTo, ex.extra.feePayer], ['12000000', 'MERCHANT', 'SPONSOR']);
    const cheat = Buffer.from(JSON.stringify({ x402Version: 2, payload: {}, accepted: { ...ex, amount: '1' } })).toString('base64');
    const r = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': cheat } });
    assert.equal(r.status, 200);
    assert.equal(seen[0].amount, '12000000');
    const bad = { ...facilitator, verify: async () => ({ isValid: false, invalidReason: 'amount_mismatch' }) };
    assert.equal(exactRequirements(ch.accepts[0], 'S').scheme, 'exact');
    srv.close();
    const srv2 = await serve({ catalog, contract: 13336, lookup: async () => null, port: 0, exact: { facilitator: bad, feePayer: 'SPONSOR' } });
    const r2 = await fetch(`http://127.0.0.1:${srv2.address().port}/item/beans-1kg`, { headers: { 'PAYMENT-SIGNATURE': cheat } });
    assert.equal(r2.status, 402);
    assert.match((await r2.json()).error, /amount_mismatch/);
    srv2.close();
  } finally { srv.close(); }
});
