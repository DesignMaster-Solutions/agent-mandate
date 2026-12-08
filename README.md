# Agent Mandate

Entry for the **Concordium Trusted Agents Hackathon** (Encode Club, final submissions 9 December 2026, 23:59 UTC).

## Problem

AI agents are starting to pay, book and sign on behalf of people. Today the merchant on the other side has no way to know
(a) that a real, verified person stands behind the agent and (b) what that person actually allowed the agent to do.

## What we are building

A small, working loop on **Concordium testnet**:

1. **Mandate contract** (Rust, `concordium-std`): a person registers a mandate for an agent account, with a spending cap,
   an expiry and an allowed merchant. Only the owner can create or revoke it.
2. **Identity gate**: the person proves with a Concordium ID proof (zero-knowledge, e.g. "18 or older") that a verified
   human owns the mandate, without revealing who they are.
3. **Agent**: a CLI agent that, before paying, asks the contract whether the action fits the mandate; within the cap it
   pays and records the action on-chain, outside it refuses and says why.
4. **Merchant view**: a single page that shows, for a payment, the mandate it was made under and the testnet transaction.

## Status

Scope written 08/12/2026. Code, testnet deployment, demo video and the testnet link land in this repo before submission.
Nothing here existed before the hackathon.

## License

MIT
