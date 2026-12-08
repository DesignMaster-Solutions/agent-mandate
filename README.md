# Agent Mandate

**A person lets an AI agent spend, within limits they set, and any merchant can check, before shipping, that a real
verified person stands behind the agent, without learning who they are.** Built on Concordium testnet for the
Concordium Trusted Agents Hackathon (Encode Club, December 2026).

- Merchant view (live, reads testnet from your browser): https://designmaster-solutions.github.io/agent-mandate/
- Contract on testnet: `<13335,0>`, module `59ca2569ca49df920701220dc1882abf300c757352c7c2c32454d6734e99b353`
  ([CCDScan](https://testnet.ccdscan.io/?dcount=1&dentity=contract&dcontractAddressIndex=13335&dcontractAddressSubIndex=0))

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

- **The agent never holds the owner's money.** The CCD sits in the contract; the contract pays only the named merchant,
  only from the named agent account, only within the per-payment limit, the total cap and the expiry. Even an agent
  that ignores its own check (`--force`) gets rejected on chain, and nothing moves.
- **Identity without disclosure.** The owner proves with a Concordium zero-knowledge proof that the account's identity
  credential was issued by a Concordium identity provider and that the holder is 18 or older. Name, date of birth and
  every other attribute stay hidden. The proof's challenge is the SHA-256 of the mandate terms, so it cannot be reused
  for other terms; its SHA-256 is stored in the mandate on chain.
- **Anyone can verify.** The merchant page (static, GitHub Pages) uses the Concordium gRPC-web endpoint to read the
  contract and verify the proof against the credential commitments on chain: proof hash matches the chain, terms match,
  ZK proof valid, challenge bound to the mandate, age statement, credential active, credential belongs to the owner.

## What works today (tested on testnet, 8 December 2026)

| Piece | Status |
|---|---|
| Rust contract (`contract/`), 6 integration tests (`cargo concordium test`) | deployed and initialized on testnet |
| Testnet accounts created from code: identity request to the Test IdP, credential deployment, faucet (`agent/scripts/`) | done, 3 accounts (owner, agent, merchant) |
| ZK identity proof (age 18+, bound to the mandate) generated with the owner's seed and verified against chain | works; 4 network tests incl. tampered proof, other terms, other account (`npm test`) |
| CLI agent: buys from the demo catalog, checks the mandate, pays through the contract or refuses with the reason | works; actions logged in `docs/log/actions.jsonl` |
| Merchant view: payment, mandate, live ZK verification in the browser, agent activity | live on GitHub Pages |
| Revoke with refund of the unspent escrow | in the contract and tests, shown in the demo |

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
node scripts/deploy.mjs              # deploys and initializes your own instance, writes docs/deployment.json

# the loop
node cli.mjs owner create --cap 50 --per 20 --days 7 --purpose "Weekly coffee supplies for the office"
node cli.mjs agent buy 0 beans-1kg 1     # within mandate: pays through the contract
node cli.mjs agent buy 0 grinder 1       # 45 CCD > 20 per payment: refuses, sends nothing
node cli.mjs agent buy 0 grinder 1 --force   # sends anyway: the contract rejects it on chain
node cli.mjs merchant verify 0           # merchant side, same checks as the web page
node cli.mjs owner revoke 0              # unspent CCD back to the owner
npm test                                 # proof verification tests against testnet
```

The merchant page is `docs/` (build `app.js` with `npx esbuild web/merchant.mjs --bundle --format=esm --minify
--platform=browser --outfile=../docs/app.js` from `agent/`).

## Concordium components used

- Smart contract in Rust with `concordium-std` 11 (escrow, events, payable entrypoint, views), tested with
  `concordium-smart-contract-testing`, built and schema-embedded with `cargo-concordium` 5.
- Concordium identity layer: Test identity provider (identity object V1), credential deployment to create accounts.
- Zero-knowledge proofs over identity attributes (Web3 ID verifiable presentation for an account credential, range
  statement on date of birth), verified with `getPublicData` and `verifyPresentation`.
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
5. **Agent identity.** Bind the agent account to its operator with its own credential or a Web3 ID credential issued
   by the agent provider, so merchants also see who runs the agent.

Not done and not claimed: mainnet deployment, wallet-based signing, stablecoins, an LLM planner.

## Team

Alan de Bortolo, Design Master Solutions LLC. Everything in this repository was built during the hackathon.

## License

MIT
