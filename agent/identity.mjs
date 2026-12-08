// Zero-knowledge identity gate: the owner proves "18 or older, ID issued by a Concordium identity provider"
// for the credential of the owner account, bound to a challenge derived from the mandate terms. Nothing else is revealed.
import fs from 'node:fs';
import crypto from 'node:crypto';
import bip39 from 'bip39';
import {
  AccountAddress, CIS4, ConcordiumHdWallet, createAccountCommitmentInputWithHdWallet, createAccountDID, getPublicData,
  getVerifiablePresentation, VerifiablePresentation, verifyPresentation, Web3StatementBuilder,
} from '@concordium/web-sdk';
import { client } from './lib.mjs';

const DIR = `${process.env.HOME}/Backups/agent-mandate`;
export const MIN_AGE = 18;
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Challenge = SHA-256 of the canonical mandate terms, so a proof cannot be reused for other terms. */
export function challengeFor(t) {
  return sha256(JSON.stringify([t.contract, t.owner, t.agent, t.merchant, t.cap, t.maxPerPayment, t.expiry, t.purpose]));
}

/** Owner side: build the presentation with the owner's own seed (as a wallet would). */
export async function prove(credNumber, challenge) {
  const w = JSON.parse(fs.readFileSync(`${DIR}/wallet.json`));
  const idObject = JSON.parse(fs.readFileSync(`${DIR}/idobj.json`)).token.identityObject.value;
  const hd = ConcordiumHdWallet.fromSeedPhrase(w.mnemonic, 'Testnet');
  const globalContext = await client.getCryptographicParameters();
  const credId = hd.getCredentialId(0, 0, credNumber, globalContext).toString('hex');
  const [{ statement }] = new Web3StatementBuilder().addForIdentityCredentials([0], (b) => b.addMinimumAge(MIN_AGE)).getStatements();
  const commitment = createAccountCommitmentInputWithHdWallet(statement, 0, idObject.attributeList, hd, 0, credNumber);
  return getVerifiablePresentation({
    request: { challenge, credentialStatements: [{ id: createAccountDID('Testnet', credId), statement }] },
    globalContext, commitmentInputs: [commitment],
  });
}

/**
 * Verifier side (merchant, anyone): checks the ZK proof against the credential commitments on chain,
 * that the credential is active and belongs to `owner`, the challenge, and the statement. Returns a report.
 */
export async function verify(presentationJson, { owner, challenge }) {
  const p = VerifiablePresentation.fromString(presentationJson);
  const report = { proofHash: sha256(presentationJson), checks: {} };
  const publicData = await getPublicData(client, 'Testnet', p);
  report.checks.credentialActive = publicData.every((d) => d.status === CIS4.CredentialStatus.Active);
  const globalContext = await client.getCryptographicParameters();
  const request = verifyPresentation(p, globalContext, publicData.map((d) => d.inputs)); // throws if the ZK proof is invalid
  report.checks.zkProofValid = true;
  report.checks.challengeMatches = request.challenge === challenge;
  const cred = p.verifiableCredential[0];
  const credId = cred.credentialSubject.id.split(':').pop();
  const info = await client.getAccountInfo(AccountAddress.fromBase58(owner));
  report.checks.credentialBelongsToOwner = Object.values(info.accountCredentials)
    .some((c) => (c.value.contents.credId ?? c.value.contents.regId) === credId);
  const stmt = JSON.stringify(cred.credentialSubject.statement);
  report.statement = cred.credentialSubject.statement;
  report.checks.ageStatement = stmt.includes('"dob"') && stmt.includes('AttributeInRange');
  report.issuer = cred.issuer;
  report.ok = Object.values(report.checks).every(Boolean);
  return report;
}
