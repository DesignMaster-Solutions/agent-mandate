# Agent Mandate

**A person lets an AI agent spend, within limits they set, and any merchant can check, before shipping, that a real
verified person stands behind the agent, without learning who they are.** Built on Concordium testnet for the
Concordium Trusted Agents Hackathon (Encode Club, December 2026).

- Demo video (2:52, updated 9 Dec with x402 and sponsored gas): https://youtu.be/BRlXZo7oWrE (first cut: https://youtu.be/bf8NwRylcB4)
- Merchant view (live, reads testnet from your browser): https://designmaster-solutions.github.io/agent-mandate/
- Mandate contract on testnet: `<13336,0>`, module `2be5dfdd5a7cb342dd134d63924cba2e81f3ceb412c1f8a1c1f6e17d5b353aec`
  ([CCDScan](https://testnet.ccdscan.io/?dcount=1&dentity=contract&dcontractAddressIndex=13336&dcontractAddressSubIndex=0))
- The agent in the Concordium Agent Registry (CIS-8004 `<12802,0>`, testnet): token 2029, Verified by Concordium badge
  `JyP9YMq4UiZxs4QuxbXuQ` ([badge check](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9YMq4UiZxs4QuxbXuQ),
  [Agent Card](https://designmaster-solutions.github.io/agent-mandate/.well-known/agent-card.json))

## The problem

AI agents are starting to pay and book on behalf of people. The merchant on the other side cannot tell (a) whether a
real, verified person is behind the agent and (b) what that person actually allowed the agent to do. Giving the agent
a funded wallet or a card number means trusting the agent with everything.

## How it works

```
 owner (verified person)                 mandate contract (testnet)                 merchant
 ───────────────────────                 ──────────────────────────                 ────────
 1. ZK proof: "I am 18+,      ──hash──▶  create_mandate: escrows the cap in CCD,
    ID from a Concordium IdP"            agent, merchant, per-payment limit,
    bound to the mandate terms           expiry, purpose, proof hash
                                                 │
 AI agent (CLI)                                  │
 2. task: "buy beans, 12 CCD"  ──check──▶ check (dry run): OK or the reason
    within mandate  → pay       ──pay───▶ pay: contract moves CCD to the  ───────▶  3. merchant page reads payment
    outside mandate → refuses,            merchant, records the payment             + mandate from chain and verifies
    says why, sends nothing               (outside it: rejected, nothing moves)     the ZK proof in the browser
 4. owner can revoke any time ─────────▶  revoke: unspent CCD back to owner
```

- **The agent is a registered, accountable agent.** It is minted in the official Concordium Agent Registry
  (CIS-8004, ERC-8004 compatible) by the owner's account, with its payment wallet bound on chain by a signature from
  the agent's own key, and an Agent Card carrying the Verified by Concordium badge. The mandate contract calls the
  registry **on chain** (`agentOf`): it accepts a mandate only if the agent NFT is owned by the person creating it and
  its `agentWallet` is the paying account, and it re-checks on every payment that the agent is still Active. Revoking
  the agent in the registry stops every mandate at once.
- **The agent never holds the owner's money.** The CCD sits in the contract; the contract pays only the named merchant,
  only from the named agent account, only within the per-payment limit, the total cap and the expiry. Even an agent
  that ignores its own check (`--force`) gets rejected on chain, and nothing moves.
- **Identity without disclosure.** The owner proves with a Concordium zero-knowledge proof that the account's identity
  credential was issued by a Concordium identity provider and that the holder is 18 or older. Name, date of birth and
  every other attribute stay hidden. The proof's challenge is the SHA-256 of the mandate terms, so it cannot be reused
  for other terms; its SHA-256 is stored in the mandate on chain.
- **Anyone can verify.** The merchant page (static, GitHub Pages) uses the Concordium gRPC-web endpoint to read the
  contract and verify the proof against the credential commitments on chain: proof hash matches the chain, terms match,
  ZK proof valid, challenge bound to the mandate, age statement, credential active, credential belongs to the owner,
  and the agent's badge (valid, owned by the same person, the token the mandate names).

## What works today (tested on testnet, 8 December 2026)

| Piece | Status |
|---|---|
| Rust contract (`contract/`), 8 integration tests (`cargo concordium test`), two of them against the real CIS-8004 registry module downloaded from testnet | deployed and initialized on testnet |
| Agent registered in the Concordium Agent Registry, agentWallet bound with a signature, Agent Card with the badge re-anchored by hash (`agent/scripts/register-agent.mjs`, `set-agent-wallet.mjs`, built with the hosted Agent Registry MCP service) | `badge_valid: true` on the official resolver |
| Cross-contract check of the registry at mandate creation and at every payment | works on testnet |
| Testnet accounts created from code: identity request to the Test IdP, credential deployment, faucet (`agent/scripts/`) | done, 3 accounts (owner, agent, merchant) |
| ZK identity proof (age 18+, bound to the mandate) generated with the owner's seed and verified against chain | works; 4 network tests incl. tampered proof, other terms, other account (`npm test`) |
| CLI agent: buys from the demo catalog, checks the mandate, pays through the contract or refuses with the reason | works; actions logged in `docs/log/actions.jsonl` |
| Merchant view: payment, mandate, live ZK verification in the browser, agent activity | live on GitHub Pages |
| Revoke with refund of the unspent escrow | in the contract and tests, shown in the demo |
| Sponsored transactions (protocol 10, account transaction v1): `agent buy ... --sponsor owner` has the agent sign the payment and the owner co-sign and pay the gas, so the agent wallet needs no CCD for fees | works on testnet: [payment of mandate #2](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=477050e652be33d59873ebb8461e20ed0a5d069fef7cbc2d4e173c576dc7fdca), agent balance identical before and after (19,913.886486 CCD), fee 26.713426 CCD charged to the owner (added 8 December 2026, shown in the updated video) |
| x402 over HTTP (`agent/x402.mjs`): `merchant serve` answers `402 Payment Required` with x402 payment requirements (CAIP-2 `ccd:4221332d...`, price in microCCD, `payTo`, single-use `orderRef`); `agent fetch` pays through its mandate and retries with `X-PAYMENT`; the merchant serves the item only after finding that payment in the contract state, for that order, merchant and price, once | works on testnet: [x402 payment #4 under mandate #2](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=bfd72190156c2f37c64ead36c19b244e415ee1f1b222d3351d23a2befb3c1079) (gas sponsored by the owner), 200 with `X-PAYMENT-RESPONSE`, replay of the same header refused (402 `payment already used`), a 12 CCD item over the 5 CCD per-payment limit refused by the agent with no transaction; run log in `docs/log/x402-run-20261209.log`, 6 offline tests in `agent/test/x402.test.mjs` (added 9 December 2026, shown in the updated video) |
| Standard x402 `exact` scheme (`@x402/concordium` 2.33): `merchant serve --exact-sponsor owner` also offers `exact` in the 402; the merchant runs the official facilitator in-process (verify + settle a V1 sponsored transfer, gas paid by the sponsor) against requirements it derives from the URL, never the ones the client sends; `buyer fetch` is a plain x402 client with no mandate. Exact has no mandate limits: an agent under a mandate keeps using `mandate` | works on testnet: [12 CCD exact transfer](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=19b9b1ea287ff7ab60e148ad8584f46e0b34373bda743bb8b0017e635bcaff77), 200 with `PAYMENT-RESPONSE`, replay refused (`preflight_nonce_mismatch`); run log in `docs/log/x402-exact-run-20261209.log`, offline test that a client-side price is ignored (added 9 December 2026, after the video) |

The "agent" is a deterministic CLI (task → price from the merchant catalog → mandate check → pay or refuse). Any LLM
planner can sit in front of it; the mandate is the guardrail, not the model.

## Run it yourself

Requirements: Rust with `wasm32v1-none`, `cargo-concordium`, Node 20+.

```bash
# contract
cd contract && cargo concordium test --out dist/module.wasm.v1 --schema-embed --schema-out dist/schema.bin

# your own testnet accounts (writes the seed to ~/Backups/agent-mandate/wallet.json, outside the repo)
cd ../agent && npm install
node scripts/id-request.mjs          # identity request to the Concordium Test IdP; then fill the test form it returns
node scripts/create-account.mjs 0 owner && node scripts/create-account.mjs 1 agent && node scripts/create-account.mjs 2 merchant
node scripts/deploy.mjs              # deploys and initializes your own instance (trusting registry <12802,0>)
node scripts/register-agent.mjs      # mints the agent in the Agent Registry, publishes + anchors the Agent Card
node scripts/set-agent-wallet.mjs    # binds the agent account as agentWallet (signed by the agent key)

# the loop
node cli.mjs owner create --cap 50 --per 20 --days 7 --purpose "Weekly coffee supplies for the office"
node cli.mjs agent buy 0 beans-1kg 1     # within mandate: pays through the contract
node cli.mjs agent buy 0 grinder 1       # 45 CCD > 20 per payment: refuses, sends nothing
node cli.mjs agent buy 0 grinder 1 --force   # sends anyway: the contract rejects it on chain
node cli.mjs agent buy 0 filters-100 1 --sponsor owner   # sponsored: the owner pays the gas, the agent pays no fee
node cli.mjs merchant serve &            # x402 paywall on http://localhost:4020/item/<sku>
node cli.mjs agent fetch 0 http://localhost:4020/item/filters-100   # 402 -> pay via mandate -> X-PAYMENT -> 200
node cli.mjs merchant serve --port 4021 --exact-sponsor owner &      # also offers the standard exact scheme
node cli.mjs buyer fetch http://localhost:4021/item/filters-100      # plain x402 client, exact scheme, no mandate
node cli.mjs merchant verify 0           # merchant side, same checks as the web page
node cli.mjs owner revoke 0              # unspent CCD back to the owner
npm test                                 # proof verification tests against testnet
```

The merchant page is `docs/` (build `app.js` with `npx esbuild web/merchant.mjs --bundle --format=esm --minify
--platform=browser --outfile=../docs/app.js` from `agent/`).

## Concordium components used

- Smart contract in Rust with `concordium-std` 11 (escrow, events, payable entrypoint, views, read-only cross-contract
  call to the registry), tested with `concordium-smart-contract-testing`, built and schema-embedded with `cargo-concordium` 5.
- Concordium Agent Registry: CIS-8004 (`register`, `setAgentWallet`, `setAgentURI`, `agentOf`), the Agent Card with the
  Verified by Concordium badge (A2A extension + ERC-8004 registration), the hosted Agent Registry MCP service and its
  badge resolver.
- Concordium identity layer: Test identity provider (identity object V1), credential deployment to create accounts.
- Zero-knowledge proofs over identity attributes (Web3 ID verifiable presentation for an account credential, range
  statement on date of birth), verified with `getPublicData` and `verifyPresentation`.
- Sponsored transactions (protocol 10): the agent's `pay` is an account transaction v1 with the owner as sponsor
  (`Transaction.updateContract(...).addSponsor(owner)`, signed by the agent, co-signed by the sponsor).
- `@concordium/web-sdk` 12 (gRPC on Node, gRPC-web in the browser), wallet-proxy faucet, CCDScan for the public record.

## Toward mainnet (honest plan)

What changes, in order:

1. **Owner keys in the owner's wallet.** Today the CLI derives the owner's keys and builds the proof from a seed (as a
   wallet does). On mainnet the owner signs `create_mandate` and produces the proof in the Concordium wallet through
   WalletConnect / the browser wallet's proof request, and the seed never touches our code.
2. **Real identity provider.** The proof logic is unchanged; the identity comes from a mainnet IdP instead of the
   test one, and the merchant page switches network to mainnet.
3. **Stablecoin instead of CCD.** Escrow a Concordium protocol-level token (PLT) or a CIS-2 stablecoin so caps are
   in a fiat unit; the cap/limit checks stay the same.
4. **Merchant allow-list and per-category caps**, plus an audit of the contract before real money.
5. **Point at the mainnet registry** `<10082,0>` (init parameter) and register the agent there; optionally bind the
   agent's EVM/Solana key with CIS-8 so agents that pay on other chains carry the same badge.
6. **x402**: the HTTP 402 flow already works on testnet with our own `mandate` scheme (settled by the mandate
   contract, so every limit applies) and the official `@x402/concordium` `exact` scheme (facilitator inside the
   merchant); next the facilitator becomes a hosted service and the gas sponsor moves from the owner to the merchant.

Not done and not claimed: mainnet deployment, wallet-based signing, stablecoins, a hosted x402 facilitator, CIS-8 cross-chain keys,
an LLM planner. Without `--sponsor` the agent account still pays its own small fees in testnet CCD.

## Agent Card extension

The card at `docs/.well-known/agent-card.json` carries the standard Verified by Concordium badge extension and one more
A2A extension, `agent-mandate`, whose `params.mandateContract` (CAIP-10) tells any counterparty that this agent only
pays through that mandate contract, and `params.merchantView` where to verify a payment.

## Team

Alan de Bortolo, Design Master Solutions LLC. Everything in this repository was built during the hackathon.

## License

MIT
