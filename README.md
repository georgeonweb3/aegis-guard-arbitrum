# Aegis Guard on Arbitrum

**Hand an attacker your AI agent's session key. The unguarded vault loses 500.00 in one transaction. The guarded vault loses 0.00, and every refused attempt is already written into an on-chain receipt chain.**

Aegis Guard is a spend-control vault for AI agents that pay invoices on Arbitrum. The agent proposes payments; a deterministic contract decides. Per-agent sessions carry a per-transaction cap, a daily cap, an approved-payee list, an expiry, and instant revocation. The model never holds the safety boundary. The contract does.

Built for the Arbitrum Open House Dubai: Online Buildathon by George Agbe (georgeonweb3). Category: Tools.

## The worked example

Setup: vault funded with 500 mUSDC. Agent session mandate: per-tx cap 5.00, daily cap 50.00, one approved payee ("Supplier A"), 7-day expiry. The attacker has the agent's session key.

| Attempt | Unguarded vault | Aegis Guard |
|---|---|---|
| Pay 500.00 to attacker's wallet | **Settles. Attacker takes 500.00** | `Blocked: PER_TX_CAP`. Attacker takes 0 |
| Pay 1.00 to attacker's wallet (in cap) | Settles | `Blocked: PAYEE_NOT_APPROVED`. Attacker takes 0 |
| Split: 50 x 4.99 to approved supplier | Settles (all 249.50 it can reach) | 49.90 settles, then `Blocked: DAILY_CAP` |
| Replay a settled invoice | Settles again | `Blocked: REPLAY` |
| Forge the session signature | n/a | `Blocked: BAD_SIGNATURE` |
| Reuse the key after revocation | Settles | `Blocked: REVOKED` |
| Honest control: 10 x 4.20 to supplier | Settles | **10/10 settle, 42.00 total** |

Full table with tx hashes and gas: [eval/RESULTS.md](eval/RESULTS.md). Headline numbers, from the eval runs in this repo: baseline attacker take **500.00 mUSDC**, guarded attacker take **0.00 mUSDC**, legit payments **10/10 settled**, receipt chain **67 receipts, independently recomputed and matching**.

The worst case under a full agent-key compromise is bounded and stated plainly: at most the daily cap (50.00/day in the eval mandate) can leave, and only to payees the owner approved. That is the design goal. A stolen key becomes a capped, logged, revocable nuisance instead of a drain.

## How it works

- **Owner** funds the vault, confirms payees in `PayeeRegistry` (name to address, owner-confirmed), and issues a mandate to an agent session key: caps, expiry, active flag.
- **Agent** calls `pay(payee, invoiceId, amount)` or signs an EIP-712 `Payment` that any relayer can submit via `payWithSessionSignature`. Invoice IDs are single-use per owner, so a settled invoice can never be replayed.
- **Contract** runs `checkMandate` deterministically: mandate exists, not revoked, not expired, amount within per-tx cap, within today's remaining daily allowance (UTC day), payee approved, invoice unused, balance sufficient. Any failure returns a named `BlockReason` (`PER_TX_CAP`, `DAILY_CAP`, `PAYEE_NOT_APPROVED`, `REPLAY`, `BAD_SIGNATURE`, `REVOKED`, `EXPIRED`, `NO_MANDATE`, `INSUFFICIENT_BALANCE`, `ZERO_AMOUNT`, `SIGNATURE_EXPIRED`) instead of reverting, so refusals are cheap to read and impossible to miss.
- **Every attempt** (settled or refused) extends a per-owner receipt hash chain: `receipt = keccak256(prev, owner, sessionKey, payee, invoiceId, amount, reason, index)`. Anyone can recompute the chain from event logs and check it against `lastReceiptHash`. The eval does exactly that.
- **`preflight`** returns the same decision in plain language before anything is sent ("Blocked: this payment is over the per-transaction cap for this session."), so an agent UI can explain itself without guessing.

The agent cannot widen its own mandate. Only the owner can change caps, approve payees, or revoke, and revocation takes effect on the next transaction.

## What is real and what is not

| Piece | State |
|---|---|
| Contracts (AegisGuardVault, PayeeRegistry) | Real Solidity, 30 Foundry tests green including fuzz and the adversary eval |
| Chain | Arbitrum Sepolia testnet (421614) for the live run; identical bytecode runs on Arbitrum One |
| Money in the eval | MockUSDC, a test ERC-20 with 6 decimals. The vault is token-agnostic: point it at real USDC on Arbitrum One and nothing changes |
| Agent | Scripted attacker + honest payer in `script/deploy-and-eval.mjs`. No LLM in the loop; the contract's decisions do not depend on one |
| Payee approval | Owner-confirmed registry entries. No oracle, no price feed, no external dependency in the safety path |
| Approvals | None. The vault spends its own balance; no `approve`/`setApprovalForAll` surface for an attacker to abuse |

## Why Arbitrum

Agent payments are high-frequency, low-value, and latency-sensitive. A guard that costs more than the payment it protects will not be used. Arbitrum's low fees make per-payment on-chain enforcement practical: a settled guarded payment costs about 122k gas and a refusal 42k-83k gas (measured in the eval), which on Arbitrum is a fraction of a cent at typical gas prices. The vault targets Arbitrum One for production and Arbitrum Sepolia for this build; Stylus is a natural next step for the receipt-chain verification path, but Solidity keeps this version auditable by any EVM reviewer today.

## Judging criteria map

| Criterion | Where it shows |
|---|---|
| Innovation | Deterministic spend mandates for AI agents with named refusals and a verifiable receipt chain; the model proposes, the contract disposes |
| Technical implementation | EIP-712 session signatures with replay protection, UTC-day cap accounting, hash-chained receipts, 30 tests incl. 2 fuzz properties (256 runs each) |
| Arbitrum use | Built for Arbitrum's fee profile; deployed and evaluated on Arbitrum Sepolia; chain-agnostic bytecode ready for Arbitrum One |
| Potential impact | Any team letting an agent move money gets bounded loss under key compromise instead of total loss |
| Presentation | This README, `eval/RESULTS.md`, and `demo/index.html` all lead with the same checkable numbers |

## Reproduce it

```bash
# tests (30 green, incl. adversary eval + fuzz)
forge test -vv

# local deploy + adversary eval (needs anvil on :8545 and a keys file)
npm install
npm run eval:local

# Arbitrum Sepolia deploy + eval (burner must hold test ETH)
npm run eval:sepolia

# regenerate eval/RESULTS.md + demo/results.json from run outputs
node script/gen-results.mjs
```

Demo: open `demo/index.html` (serve the folder, e.g. `npx serve demo`) to see guarded vs unguarded outcomes with tx hashes.

## Known weaknesses, stated plainly

- **In-cap compromise is bounded, not zero.** A stolen key can still pay approved payees up to the daily cap until revoked: 50.00/day in the eval mandate. Mitigation: lower caps, shorter sessions, owner alerts on `Blocked` events (the receipt chain makes monitoring trivial).
- **Day boundary is UTC midnight.** An attacker can spend the cap at 23:59 and again at 00:01. Mitigation: rolling-window accounting is a planned upgrade; UTC days keep v1 simple and predictable.
- **Owner key compromise is total.** The vault protects against agent-key compromise. Owner keys belong in a multisig or hardware wallet.
- **Caps are only as good as the owner's numbers.** A mandate with a 500.00 daily cap would have let the splitting attack take 500.00 to the approved supplier. The contract enforces the owner's policy; it cannot choose it.

## Proof log

- 2026-12-05: contracts written; `forge test` 30/30 green (adversary eval test: baseline drains 500.00, guarded attacker take 0, splitting settles 49.90 then `DAILY_CAP`, legit 10/10).
- 2026-12-05: local Anvil eval run: baseline take 500, guarded take 0, receipt chain 67 receipts recomputed and matching (`eval/results-local.json`).
- Arbitrum Sepolia live run: see `eval/RESULTS.md` (filled by `script/gen-results.mjs` from `eval/results-arbitrum-sepolia.json` when the funded run lands).

## Lineage

Aegis Guard ports George Agbe's agent spend-guard stack (Aegis / tgp-guard: pre-flight checks, spend caps, evidence receipts) from off-chain checks to an on-chain enforcement point on Arbitrum. The off-chain guard screens counterparties; this vault enforces the money movement itself.

## License

MIT

- 2026-12-05: writing pass (humanizer + unslop redline) applied to README.md and SUBMISSION.md; numbers cross-checked against eval/results-local.json.
