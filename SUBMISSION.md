# Final submission fields (Encode, Concordium Trusted Agents Hackathon)

## Submission details

Agent Mandate lets a person give an AI agent a spending mandate that any merchant can verify before shipping:
a real, verified person stands behind the agent, and this is exactly what they allowed it to do.

What works today on Concordium testnet (tested 8 December 2026):

- The agent is registered in the official Concordium Agent Registry (CIS-8004 <12802,0>, token 2029) by the owner's
  account, its agentWallet bound on chain with a signature from the agent's own key, and its Agent Card carries the
  Verified by Concordium badge (JyP9YMq4UiZxs4QuxbXuQ, badge_valid: true on the official resolver).
- The owner proves with a Concordium zero-knowledge proof that their identity was issued by a Concordium identity
  provider and that they are 18 or older, nothing else. The proof's challenge is the hash of the mandate terms and its
  SHA-256 is stored in the mandate on chain.
- A Rust mandate contract (<13336,0>) holds the owner's CCD in escrow. Only the named agent account can make it pay,
  only to the named merchant, within a per-payment limit, a total cap and an expiry. It calls the Agent Registry on
  chain at mandate creation (agent owned by the same person, agentWallet = paying account) and at every payment
  (agent still Active), so revoking the agent in the registry stops every mandate. The owner can revoke a mandate and
  get the unspent escrow back.
- A CLI agent buys from a demo merchant: inside the mandate it pays through the contract; outside it refuses and says
  why without sending a transaction; if forced, the contract rejects it on chain and nothing moves.
- A static merchant page reads the contract over gRPC-web and verifies, in the browser, the ZK proof against the
  credential commitments on chain and the agent's badge.
- Sponsored transactions: with `--sponsor owner` the agent's payment is an account transaction v1 the owner
  co-signs and pays the gas for, so the agent wallet needs no CCD for fees (testnet payment 477050e6..., agent balance
  unchanged, fee charged to the owner).
- x402 over HTTP: the merchant answers 402 with x402 payment requirements, the agent pays through its mandate and
  retries with X-PAYMENT, the merchant serves only after finding that payment in the contract (order, merchant, price,
  once). Testnet payment bfd72190..., replay refused, over-limit purchase refused with no transaction. Our own
  `mandate` scheme. The same 402 also offers the official @x402/concordium `exact` scheme (V1 sponsored transfer,
  facilitator verify + settle), so any plain x402 client can buy too: testnet transfer 19b9b1ea..., replay refused
  (nonce). Exact has no mandate limits, which is why the agent pays with `mandate`.
- 8 contract integration tests (two against the real CIS-8004 module downloaded from testnet) and 4 network tests of
  the proof verification (including a tampered proof, other terms and another account).

Team: Alan de Bortolo, Design Master Solutions LLC (solo).

## Link to code

https://github.com/DesignMaster-Solutions/agent-mandate

## Demo video

https://youtu.be/BRlXZo7oWrE (2:52, updated 9 Dec with x402 and sponsored gas; first cut https://youtu.be/bf8NwRylcB4)

## Testnet link

https://testnet.ccdscan.io/?dcount=1&dentity=contract&dcontractAddressIndex=13336&dcontractAddressSubIndex=0

Merchant view (live, reads testnet): https://designmaster-solutions.github.io/agent-mandate/
Agent badge check: https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9YMq4UiZxs4QuxbXuQ

## Concordium components

- Rust smart contract with concordium-std 11 (payable escrow, events, views, read-only cross-contract call),
  cargo-concordium 5, concordium-smart-contract-testing.
- Agent Registry: CIS-8004 (register, setAgentWallet with proof of control, setAgentURI, agentOf), Agent Card with the
  Verified by Concordium badge, the hosted Agent Registry MCP service and badge resolver.
- Identity layer: Test identity provider (identity object V1), credential deployment to create accounts.
- Zero-knowledge proofs: Web3 ID verifiable presentation over an account credential (range statement on date of
  birth), verified with getPublicData and verifyPresentation.
- Sponsored transactions (protocol 10, account transaction v1 with a sponsor co-signature).
- x402 (HTTP 402 + X-PAYMENT / X-PAYMENT-RESPONSE, CAIP-2 network id of Concordium testnet), settled by the mandate contract.
- @concordium/web-sdk 12 (gRPC on Node, gRPC-web in the browser), the testnet faucet, CCDScan.

## Path to mainnet

1. Owner keys in the owner's wallet: create_mandate signed and the proof produced in the Concordium wallet
   (WalletConnect / browser wallet proof request); today the CLI derives the keys from a test seed, as a wallet does.
2. Mainnet identity providers and the mainnet Agent Registry <10082,0> (the contract takes the registry as an init
   parameter, so no code change).
3. Escrow in a stablecoin (PLT or CIS-2) instead of CCD (the `exact` path already takes PLTs through @x402/concordium); the gas sponsor
   moves from the owner (testnet today) to the merchant or a sponsor service.
4. Merchant allow-lists and per-category caps, then a contract audit before real money.
Not done and not claimed: mainnet, wallet signing, stablecoins, a hosted facilitator (ours runs inside the merchant), CIS-8 cross-chain keys, an LLM planner.
