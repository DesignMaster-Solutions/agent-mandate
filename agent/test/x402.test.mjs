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
