// Network test against Concordium testnet: the committed proof for mandate #0 verifies, and tampering is caught.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { challengeFor, verify } from '../identity.mjs';
import { ROOT } from '../lib.mjs';

const { terms, presentation } = JSON.parse(fs.readFileSync(`${ROOT}docs/proofs/mandate-0.json`));

test('committed proof verifies for the owner and the terms', async () => {
  const r = await verify(presentation, { owner: terms.owner, challenge: challengeFor(terms) });
  assert.equal(r.ok, true, JSON.stringify(r.checks));
});

test('proof cannot be reused for different terms (higher cap)', async () => {
  const r = await verify(presentation, { owner: terms.owner, challenge: challengeFor({ ...terms, cap: '5000000000' }) });
  assert.equal(r.checks.challengeMatches, false);
  assert.equal(r.ok, false);
});

test('proof does not vouch for another account', async () => {
  const r = await verify(presentation, { owner: terms.agent, challenge: challengeFor(terms) });
  assert.equal(r.checks.credentialBelongsToOwner, false);
});

test('tampered proof is rejected', async () => {
  const bad = presentation.replace(/"lower":"18000101"/, '"lower":"18000102"');
  assert.notEqual(bad, presentation);
  const r = await verify(bad, { owner: terms.owner, challenge: challengeFor(terms) }).catch(() => ({ ok: false }));
  assert.equal(r.ok, false);
});
