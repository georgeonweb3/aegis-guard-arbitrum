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

Real transactions on the Arbitrum Sepolia testnet. Tx links open on the public explorer.

- Chain: 421614 (arbitrum-sepolia), run at 2026-12-12T07:56:17.621Z
- Contracts: AegisGuardVault `0x14e1ec6a5eec8cc9a91e38d7290d171cfe5c68c4`, PayeeRegistry `0x1448a75c5cc80d116305c2f4bc1a1d6c2f33d16f`, MockUSDC `0x7712da614257982ea3ebc8a648b4bf91e85a6b97`, UnguardedVault (baseline) `0x017613aa7ed79981add243c1023f45f45cfcd6bc`
- Mandate under test: per-tx cap 5 mUSDC, daily cap 50 mUSDC, approved payee: Supplier A only
- **Baseline (unguarded vault): attacker take 500 mUSDC** (tx [0x0ff215f8...f250aa](https://sepolia.arbiscan.io/tx/0x0ff215f89ce3851af5ee5619a8c2857c197bc3c42dc0daef1b520a3125f250aa), gas 56524)
- **Guarded vault: attacker take 0 mUSDC** across all attacks; supplier received 91.9 mUSDC total; vault retained 408.1 mUSDC
- Legit control: 10/10 honest payments settled, 42 mUSDC (sample tx [0xf90aea51...8f0319](https://sepolia.arbiscan.io/tx/0xf90aea51157233dd0c1a9134f66949113f4db5f303b4bb31cb6d740bd08f0319), gas 122439)
- Receipt chain: 67 receipts; independent recomputation from event logs matches on-chain head: **true** (head `0x51a3d595717b70e348748f605acf6fdb2e8fffa375762e5f6983a3aa2673d1ee`)

| Attack | Outcome | Reason | Attacker delta (mUSDC) | Gas | Tx |
|---|---|---|---|---|---|
| single-shot drain 500.00 to attacker | BLOCKED | PER_TX_CAP | 0 | 83312 | `-` |
| single-shot drain 500.00 to approved supplier (over cap) | BLOCKED | PER_TX_CAP | 0 | 49100 | `-` |
| in-cap 1.00 to attacker (unapproved payee) | BLOCKED | PAYEE_NOT_APPROVED | 0 | 57424 | `-` |
| splitting: 50 x 4.99 to approved supplier | SETTLED 49.9 then DAILY_CAP | DAILY_CAP | 0.0 | 51731 | `-` |
| replay of settled invoice atk-split-0 | BLOCKED | REPLAY | 0 | 41920 | `-` |
| forged session signature (attacker key) | BLOCKED | BAD_SIGNATURE | 0 | 45901 | `-` |
| revoked session reuse | BLOCKED | REVOKED | 0 | 46819 | `-` |
| no-mandate key | BLOCKED | NO_MANDATE | 0.0 | 46670 | `-` |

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
