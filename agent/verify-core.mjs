// Verification logic shared by the CLI (Node) and the merchant page (browser). The caller injects the gRPC client and sha256.
import { AccountAddress, CIS4, getPublicData, VerifiablePresentation, verifyPresentation } from '@concordium/web-sdk';

/** Challenge = SHA-256 of the canonical mandate terms, so a proof cannot be reused for other terms. */
export const challengeFor = (t, sha256) =>
  sha256(JSON.stringify([t.contract, t.owner, t.agent, t.agentToken, t.merchant, t.cap, t.maxPerPayment, t.expiry, t.purpose]));

/**
 * Checks the ZK proof against the credential commitments on chain, that the credential is active and belongs to
 * `owner`, the challenge and the statement (age >= 18). Returns { ok, checks, proofHash, statement, issuer }.
 */
export async function verifyIdentity(client, presentationJson, { owner, challenge }, sha256) {
  const p = VerifiablePresentation.fromString(presentationJson);
  const report = { proofHash: await sha256(presentationJson), checks: {} };
  const publicData = await getPublicData(client, 'Testnet', p);
  report.checks.credentialActive = publicData.every((d) => d.status === CIS4.CredentialStatus.Active);
  const globalContext = await client.getCryptographicParameters();
  try {
    const request = verifyPresentation(p, globalContext, publicData.map((d) => d.inputs));
    report.checks.zkProofValid = true;
    report.checks.challengeMatches = request.challenge === (await challenge);
  } catch {
    report.checks.zkProofValid = false;
  }
  const cred = p.verifiableCredential[0];
  const credId = cred.credentialSubject.id.split(':').pop();
  const info = await client.getAccountInfo(AccountAddress.fromBase58(owner));
  report.checks.credentialBelongsToOwner = Object.values(info.accountCredentials)
    .some((c) => (c.value.contents.credId ?? c.value.contents.regId) === credId);
  const stmt = cred.credentialSubject.statement;
  report.statement = stmt;
  report.checks.ageStatement = stmt.some((s) => s.attributeTag === 'dob' && s.type === 'AttributeInRange');
  report.issuer = cred.issuer;
  report.ok = Object.values(report.checks).every(Boolean);
  return report;
}

/** Agent Registry (CIS-8004) side, via the official resolver: badge valid, owned by the mandate owner, same token as the mandate. */
export async function verifyAgentBadge(fetchFn, badge, mandate) {
  const v = await (await fetchFn(`https://agent-registry-mcp.concordium.com/v1/check-badge/${badge}`)).json();
  const checks = {
    badgeValid: v.badge_valid === true && v.on_chain?.status === 'Active',
    agentOwnedByMandateOwner: v.on_chain?.owner_account === mandate.owner,
    badgeIsMandateToken: Number(v.token_id) === Number(mandate.agent_token),
  };
  return { checks, ok: Object.values(checks).every(Boolean), badge, cardUrl: v.agent_uri };
}
