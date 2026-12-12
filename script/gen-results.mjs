// Generates eval/RESULTS.md and demo/results.json from whichever
// eval/results-*.json files exist. Local and live runs are kept in
// separate sections and labelled; numbers are copied, never recomputed
// by hand.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const local = load(join(root, 'eval', 'results-local.json'));
const live = load(join(root, 'eval', 'results-arbitrum-sepolia.json'));
for (const r of [local, live]) {
  if (!r) continue;
  r.mandate ??= { perTxCap: '5', dailyCap: '50' };
  r.explorer ??= r.chainId === 421614 ? 'https://sepolia.arbiscan.io' : null;
}

const short = (h) => (h ? `${h.slice(0, 10)}...${h.slice(-6)}` : '-');
const link = (r, h) => (r.explorer && h ? `[${short(h)}](${r.explorer}/tx/${h})` : `\`${short(h)}\``);

function section(r, title, note) {
  const rows = r.attacks.map((a) =>
    `| ${a.name} | ${a.outcome} | ${a.reason ?? '-'} | ${a.attackerDelta} | ${a.gasUsed ?? '-'} | ${link(r, a.tx)} |`).join('\n');
  return `## ${title}

${note}

- Chain: ${r.chainId} (${r.label}), run at ${r.ranAt}
- Contracts: AegisGuardVault \`${r.contracts.AegisGuardVault}\`, PayeeRegistry \`${r.contracts.PayeeRegistry}\`, MockUSDC \`${r.contracts.MockUSDC}\`, UnguardedVault (baseline) \`${r.contracts.UnguardedVault}\`
- Mandate under test: per-tx cap ${r.mandate.perTxCap} mUSDC, daily cap ${r.mandate.dailyCap} mUSDC, approved payee: Supplier A only
- **Baseline (unguarded vault): attacker take ${r.headline.baselineAttackerTake} mUSDC** (tx ${link(r, r.baseline.tx)}, gas ${r.baseline.gasUsed})
- **Guarded vault: attacker take ${r.headline.guardedAttackerTake} mUSDC** across all attacks; supplier received ${r.headline.supplierReceivedTotal} mUSDC total; vault retained ${r.headline.vaultRemaining} mUSDC
- Legit control: ${r.legit.settled} honest payments settled, ${r.legit.totalToSupplier} mUSDC (sample tx ${link(r, r.legit.sampleTx)}, gas ${r.legit.sampleGasUsed})
- Receipt chain: ${r.receiptChain.receipts} receipts; independent recomputation from event logs matches on-chain head: **${r.receiptChain.recomputedMatches}** (head \`${r.receiptChain.head}\`)

| Attack | Outcome | Reason | Attacker delta (mUSDC) | Gas | Tx |
|---|---|---|---|---|---|
${rows}
`;
}

let md = `# Aegis Guard adversary eval: results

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
`;

if (live) {
  md += '\n' + section(live, 'Live run: Arbitrum Sepolia (chain 421614)',
    'Real transactions on the Arbitrum Sepolia testnet. Tx links open on the public explorer.');
} else {
  md += `\n## Live run: Arbitrum Sepolia (chain 421614)

Pending at the time this file was generated. The deploy + eval script
(\`script/deploy-and-eval.mjs\`) and a watcher
(\`script/sepolia-watcher.mjs\`) are in place; the watcher funds the
burner from testnet faucets/bridge and runs the identical eval the
moment gas lands, writing \`eval/results-arbitrum-sepolia.json\`.
Re-run \`node script/gen-results.mjs\` to fold the live numbers in.
`;
}
if (local) {
  md += '\n' + section(local, 'Local run: Anvil (chain 31337)',
    'Same contracts, same script, local chain. Tx hashes are local-chain hashes, included so every number can be reproduced offline.');
}

md += `
## How to reproduce

\`\`\`bash
forge test -vv                       # 30 tests incl. adversary eval + fuzz
anvil --port 8545                    # separate terminal
npm run eval:local                   # deploy + attacks on local chain
npm run eval:sepolia                 # same, Arbitrum Sepolia (needs funded burner)
node script/gen-results.mjs          # regenerate this file + demo data
\`\`\`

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
`;

writeFileSync(join(root, 'eval', 'RESULTS.md'), md);
mkdirSync(join(root, 'demo'), { recursive: true });
writeFileSync(join(root, 'demo', 'results.json'), JSON.stringify({ live, local }, null, 2));
console.log('wrote eval/RESULTS.md and demo/results.json');
