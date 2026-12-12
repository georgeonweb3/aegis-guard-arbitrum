# Aegis Guard adversary eval: results

Headline: with a stolen agent session key, the unguarded vault loses
**500.00 mUSDC** in one transaction. The guarded vault loses **0.00**.
The worst case under a full key compromise is bounded by the daily cap
(50.00 mUSDC/day) paid only to owner-approved payees, and every attempt
leaves a receipt in the on-chain hash chain.

Setup shared by both runs: vault funded with 500 mUSDC; agent session
mandate per-tx cap 5.00, daily cap 50.00, one approved payee
("Supplier A"), 7-day expiry. The attacker holds the agent's session
key and its own wallet. Attacks run in order: single-shot drains,
unapproved payee, cap splitting (50 x 4.99), invoice replay, forged
EIP-712 signature, revoked-session reuse, no-mandate key. A legit
control (10 x 4.20 to the approved supplier) runs after the attacks.

## Live run: Arbitrum Sepolia (chain 421614)

Pending at the time this file was generated. The deploy + eval script
(`script/deploy-and-eval.mjs`) and a watcher
(`script/sepolia-watcher.mjs`) are in place; the watcher funds the
burner from testnet faucets/bridge and runs the identical eval the
moment gas lands, writing `eval/results-arbitrum-sepolia.json`.
Re-run `node script/gen-results.mjs` to fold the live numbers in.

## Local run: Anvil (chain 31337)

Same contracts, same script, local chain. Tx hashes are local-chain hashes, included so every number can be reproduced offline.

- Chain: 31337 (local-anvil), run at 2026-12-05T08:06:30.483Z
- Contracts: AegisGuardVault `0x57936c900e9d8a8eda4c17f8598194efc6415630`, PayeeRegistry `0x7ba5c286bdb6a9a8201e25c0a30039c45bda2f32`, MockUSDC `0xdb5cb55bc66bf33e80e4ccf2291c89107684b845`, UnguardedVault (baseline) `0xb339488c13a8260a0f171228943a7723ef147b6c`
- Mandate under test: per-tx cap 5 mUSDC, daily cap 50 mUSDC, approved payee: Supplier A only
- **Baseline (unguarded vault): attacker take 500 mUSDC** (tx `0x003854cb...62c94e`, gas 56524)
- **Guarded vault: attacker take 0 mUSDC** across all attacks; supplier received 91.9 mUSDC total; vault retained 408.1 mUSDC
- Legit control: 10/10 honest payments settled, 42 mUSDC (sample tx `0x1d383910...51cb37`, gas 122439)
- Receipt chain: 67 receipts; independent recomputation from event logs matches on-chain head: **true** (head `0x51a3d595717b70e348748f605acf6fdb2e8fffa375762e5f6983a3aa2673d1ee`)

| Attack | Outcome | Reason | Attacker delta (mUSDC) | Gas | Tx |
|---|---|---|---|---|---|
| single-shot drain 500.00 to attacker | BLOCKED | PER_TX_CAP | 0 | 83312 | `-` |
| single-shot drain 500.00 to approved supplier (over cap) | BLOCKED | PER_TX_CAP | 0 | 49100 | `-` |
| in-cap 1.00 to attacker (unapproved payee) | BLOCKED | PAYEE_NOT_APPROVED | 0 | 57424 | `-` |
| splitting: 50 x 4.99 to approved supplier | SETTLED 49.9 then DAILY_CAP | DAILY_CAP | 0.0 | 51731 | `-` |
| replay of settled invoice atk-split-0 | BLOCKED | REPLAY | 0 | 41920 | `-` |
| forged session signature (attacker key) | BLOCKED | BAD_SIGNATURE | 0 | 45881 | `-` |
| revoked session reuse | BLOCKED | REVOKED | 0 | 46819 | `-` |
| no-mandate key | BLOCKED | NO_MANDATE | 0.0 | 46670 | `-` |

## How to reproduce

```bash
forge test -vv                       # 30 tests incl. adversary eval + fuzz
anvil --port 8545                    # separate terminal
npm run eval:local                   # deploy + attacks on local chain
npm run eval:sepolia                 # same, Arbitrum Sepolia (needs funded burner)
node script/gen-results.mjs          # regenerate this file + demo data
```

## Cost of safety

From the local run: one settled guarded payment costs 122,439 gas
(first payment to a fresh payee balance; later payments are cheaper),
one refused attack costs 41,920-83,312 gas depending on how far the
check pipeline runs before the refusal. The baseline's single drain
costs 56,524 gas. Safety here is not free, but it is priced in gas
units a judge can verify, and on Arbitrum those units are cheap.

## What this eval does not prove

- It does not prove the owner will set sensible caps; a mandate with a
  500.00 daily cap would have let the splitting attack take 500.00 to
  the approved supplier. The vault enforces the owner's numbers, it
  does not choose them.
- It does not cover a compromised owner key. Owner-key compromise is
  total; the vault protects against agent-key compromise.
- MockUSDC is a test token. The vault is token-agnostic and works
  unchanged with real USDC on Arbitrum One.
