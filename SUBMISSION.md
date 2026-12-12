# HackQuest submission texts: Arbitrum Open House São Paulo, Online Buildathon

Adapted Dec 11, 2026 from the Dubai package after George chose the São Paulo edition. Official window: registration to Mar 1, 2027 02:59; submission Feb 8, 2027 03:01 – Mar 1, 2027 02:59; rewards Mar 8, 2027. Open Category $55K USDG (30/15/10) within $100K prizes + milestone grants. Category: Tools. Existing product: yes (Aegis / tgp-guard spend-guard stack, ported on-chain).

## Project title

Aegis Guard on Arbitrum: spend-control vault for AI agents

## Short description (one line)

A deterministic on-chain vault that caps what a compromised AI agent can steal: in our stolen-key eval the unguarded vault loses 500.00 in one transaction, the guarded vault loses 0.00.

## Full description

AI agents are starting to pay for things: API calls, invoices, data, compute. The moment an agent holds a key that can move money, a prompt injection or a leaked session key becomes a drain. Most "agent safety" today is prompt-level: ask the model nicely and hope. Aegis Guard moves the safety boundary into a contract.

Aegis Guard is a spend-control vault on Arbitrum. The owner funds the vault, approves payees, and issues each agent session a mandate: a per-transaction cap, a daily cap, an expiry, and instant revocation. The agent proposes payments (directly, or via EIP-712 session signatures any relayer can submit). The contract decides, deterministically, and every refusal carries a named reason: PER_TX_CAP, DAILY_CAP, PAYEE_NOT_APPROVED, REPLAY, BAD_SIGNATURE, REVOKED. Every attempt, settled or refused, extends an on-chain receipt hash chain that anyone can recompute from event logs.

We prove it with an adversary eval, not a claim. We hand the attacker the agent's session key. Against an unguarded baseline vault, the attacker takes 500.00 mUSDC in one transaction. Against Aegis Guard: single-shot drains blocked by the per-tx cap, an in-cap payment to the attacker's wallet blocked by the payee list, cap-splitting (50 x 4.99) settles exactly 49.90 to the approved supplier then hits the daily cap, invoice replay blocked, a forged signature blocked, revoked-session reuse blocked. Attacker take: 0.00. Honest control payments settle 10/10. The receipt chain (67 receipts) recomputes from logs and matches the on-chain head.

The honest bound: under full key compromise, at most the daily cap can leave per day, and only to owner-approved payees. That is the product: bounded, logged, revocable loss instead of total loss.

Why Arbitrum: agent payments are frequent and small, so per-payment on-chain enforcement only works where fees are tiny. A guarded payment costs about 122k gas and a refusal 42k-83k gas (measured), which on Arbitrum is a fraction of a cent. The build runs on Arbitrum Sepolia today; the bytecode is chain-agnostic and ready for Arbitrum One with real USDC (the vault is token-agnostic; the eval uses a 6-decimal test token).

Roadmap against the milestone structure: (1) this buildathon: vault + eval + demo on Sepolia; (2) 1-month check-in: rolling-window caps, owner alerting on Blocked events, Stylus port of the receipt verification path; (3) mainnet: deploy on Arbitrum One with USDC, onboard the first agent teams, publish KPI dashboard (payments guarded, value protected, refusals by reason).

## Problem

Agents that can pay can be robbed. Prompt-level guardrails fail under injection, and a leaked session key is a blank cheque. Teams need enforcement that does not depend on the model behaving: hard caps, payee allowlists, replay protection, and an audit trail, enforced where the money moves.

## Solution / how it works

Owner-issued mandates per agent session (per-tx cap, daily cap, expiry, revocation); owner-confirmed payee registry; deterministic checkMandate with named refusal reasons; EIP-712 session signatures with single-use invoice IDs; per-owner receipt hash chain over every attempt; plain-language preflight for agent UIs.

## Tracks / category

Tools (DeFi safety secondary). Built with Solidity on Arbitrum (Sepolia testnet for the eval, One-ready).

## Links (fill at filing)

- Repo: https://github.com/georgeonweb3/aegis-guard-arbitrum
- Demo: https://georgeonweb3.github.io/aegis-guard-arbitrum/
- Contracts (Arbitrum Sepolia, live eval 2026-12-12): AegisGuardVault 0x14e1ec6a5eec8cc9a91e38d7290d171cfe5c68c4, PayeeRegistry 0x1448a75c5cc80d116305c2f4bc1a1d6c2f33d16f, MockUSDC 0x7712da614257982ea3ebc8a648b4bf91e85a6b97, UnguardedVault 0x017613aa7ed79981add243c1023f45f45cfcd6bc. Live result matches local: unguarded attacker take 500 mUSDC, guarded 0, legit 10/10, 67 receipts, hash chain recomputed from event logs matches on-chain head. Full table with explorer links: eval/RESULTS.md.
- Eval: eval/RESULTS.md in repo.

## Team

George Agbe (solo), freelance Web3 developer, Nigeria. Builder of Aegis / tgp-guard (agent pre-flight guard: screening, spend controls, receipts).

## Milestone plan (prize structure: 25% on win / 25% at 1-month check-in / 50% on mainnet + KPI)

- Milestone 1 (win): Sepolia deployment + public eval + demo (this submission).
- Milestone 2 (1 month): rolling-window daily caps, Blocked-event alerting for owners, session-key rotation UX, Stylus feasibility for receipt verification.
- Milestone 3 (mainnet + KPI): Arbitrum One deployment with USDC, first 3 agent teams onboarded, public KPI dashboard (payments guarded, value at risk bounded, refusals by reason).
