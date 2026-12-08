// Zero-knowledge identity gate: the owner proves "18 or older, ID issued by a Concordium identity provider"
// for the credential of the owner account, bound to a challenge derived from the mandate terms. Nothing else is revealed.
import fs from 'node:fs';
import crypto from 'node:crypto';
import bip39 from 'bip39';
import {
  ConcordiumHdWallet, createAccountCommitmentInputWithHdWallet, createAccountDID, getVerifiablePresentation, Web3StatementBuilder,
} from '@concordium/web-sdk';
import { challengeFor as challengeForCore, verifyIdentity } from './verify-core.mjs';
import { client } from './lib.mjs';

const DIR = `${process.env.HOME}/Backups/agent-mandate`;
export const MIN_AGE = 18;
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export const challengeFor = (t) => challengeForCore(t, sha256);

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

/** Verifier side (merchant, anyone). */
export const verify = (json, expected) => verifyIdentity(client, json, expected, async (x) => sha256(x));
