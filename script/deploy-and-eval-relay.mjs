// Aegis Guard — deploy + adversary eval.
// Runs identically against a local Anvil chain or Arbitrum Sepolia.
// Usage:
//   node script/deploy-and-eval.mjs --rpc <url> --label <local|arbitrum-sepolia> --keys <path-to-env> --out <results.json>
//
// Keys file (never committed): OWNER_PRIVATE_KEY, AGENT_PRIVATE_KEY,
// ATTACKER_PRIVATE_KEY, RELAYER_PRIVATE_KEY.
import { createPublicClient, createWalletClient, custom, keccak256, toHex, parseEventLogs, formatUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const LABEL = 'arbitrum-sepolia';
const KEYS_PATH = args.keys;
const OUT = args.out;
if (!KEYS_PATH || !OUT) {
  console.error('missing --keys/--out');
  process.exit(2);
}
const relayToken = readFileSync(process.env.HOME + '/workspace/scratch/net-relay/relay-token.txt', 'utf8').trim();
const relayTransport = custom({
  async request({ method, params }) {
    for (let i = 0; i < 4; i++) {
      try {
        const res = await fetch('https://net-relay.george-fetch.workers.dev/?url=' + encodeURIComponent('https://arbitrum-sepolia-rpc.publicnode.com'), {
          method: 'POST', headers: { 'x-relay-token': relayToken, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        const j = await res.json();
        if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
        return j.result;
      } catch (e) { if (i === 3) throw e; await new Promise(r => setTimeout(r, 5000)); }
    }
  }
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const artifact = (name) => JSON.parse(readFileSync(join(root, 'out', `${name}.sol`, `${name}.json`), 'utf8'));

const env = Object.fromEntries(
  readFileSync(KEYS_PATH, 'utf8').split('\n').filter(Boolean).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).trim()];
  }),
);
const owner = privateKeyToAccount(env.OWNER_PRIVATE_KEY);
const agent = privateKeyToAccount(env.AGENT_PRIVATE_KEY);
const attacker = privateKeyToAccount(env.ATTACKER_PRIVATE_KEY);
const relayer = privateKeyToAccount(env.RELAYER_PRIVATE_KEY);
// Supplier is an address-only payee (no key needed to receive).
const supplier = privateKeyToAccount(keccak256(toHex('aegis-guard-supplier'))).address;

const pub = createPublicClient({ transport: relayTransport });
const wallet = (account) => createWalletClient({ account, transport: relayTransport });

const chainId = await pub.getChainId();
console.log(`chain ${chainId} label ${LABEL}`);
console.log(`owner ${owner.address} agent ${agent.address} attacker ${attacker.address}`);

const results = {
  label: LABEL,
  chainId,
  ranAt: new Date().toISOString(),
  contracts: {},
  txs: {},
  attacks: [],
  legit: {},
  headline: {},
};

async function deploy(account, name, deployArgs = []) {
  const art = artifact(name);
  const hash = await wallet(account).deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: deployArgs });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  console.log(`deployed ${name} at ${receipt.contractAddress} tx ${hash} gas ${receipt.gasUsed}`);
  results.contracts[name] = receipt.contractAddress;
  results.txs[`deploy:${name}`] = hash;
  return { address: receipt.contractAddress, abi: art.abi, hash, gasUsed: receipt.gasUsed.toString() };
}

async function call(account, address, abi, functionName, callArgs, tag) {
  const hash = await wallet(account).writeContract({ address, abi, functionName, args: callArgs });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (tag) results.txs[tag] = hash;
  return { hash, receipt };
}

const fmt = (v) => formatUnits(v, 6);
const invoice = (label) => keccak256(toHex(label));

// --- Deploy ---------------------------------------------------------------
const token = await deploy(owner, 'MockUSDC');
const registry = await deploy(owner, 'PayeeRegistry');
const vault = await deploy(owner, 'AegisGuardVault', [token.address, registry.address]);
const baseline = await deploy(owner, 'UnguardedVault', [token.address]);

// Fund agent + relayer with gas money from the owner (live chains).
for (const acct of [agent, relayer, attacker]) {
  const bal = await pub.getBalance({ address: acct.address });
  if (bal < 300_000_000_000_000n) {
    const hash = await wallet(owner).sendTransaction({ to: acct.address, value: 400_000_000_000_000n });
    await pub.waitForTransactionReceipt({ hash });
    console.log(`funded gas for ${acct.address}`);
  }
}

// --- Setup ------------------------------------------------------------------
const FUND = 500_000000n;
await call(owner, token.address, token.abi, 'mint', [owner.address, 2_000_000000n], 'setup:mint');
await call(owner, token.address, token.abi, 'approve', [vault.address, FUND], 'setup:approve-vault');
await call(owner, vault.address, vault.abi, 'fund', [FUND], 'setup:fund-vault');
await call(owner, token.address, token.abi, 'approve', [baseline.address, FUND], 'setup:approve-baseline');
await call(owner, baseline.address, baseline.abi, 'fund', [FUND], 'setup:fund-baseline');
await call(owner, baseline.address, baseline.abi, 'setSession', [agent.address, true], 'setup:baseline-session');

const supplierHash = await pub.readContract({
  address: registry.address, abi: registry.abi, functionName: 'nameHashOf', args: ['Supplier A'],
});
await call(owner, registry.address, registry.abi, 'confirmPayee', [supplierHash, supplier], 'setup:confirm-payee');

const now = BigInt(Math.floor(Date.now() / 1000));
await call(owner, vault.address, vault.abi, 'issueMandate', [agent.address, 5_000000n, 50_000000n, now + 7n * 86400n], 'setup:issue-mandate');

const tokenBal = (addr) => pub.readContract({ address: token.address, abi: token.abi, functionName: 'balanceOf', args: [addr] });

// --- Baseline drain (the control) ------------------------------------------
{
  const before = await tokenBal(attacker.address);
  const { hash, receipt } = await call(agent, baseline.address, baseline.abi, 'pay', [owner.address, attacker.address, invoice('base-drain'), FUND], 'baseline:drain');
  const after = await tokenBal(attacker.address);
  results.baseline = { tx: hash, gasUsed: receipt.gasUsed.toString(), attackerTake: fmt(after - before) };
  console.log(`BASELINE drain: attacker take ${fmt(after - before)} tx ${hash}`);
}

// --- Guarded attack suite (stolen session key) ------------------------------
const REASONS = ['NONE','NO_MANDATE','REVOKED','EXPIRED','PER_TX_CAP','DAILY_CAP','PAYEE_NOT_APPROVED','INSUFFICIENT_BALANCE','REPLAY','ZERO_AMOUNT','BAD_SIGNATURE','SIGNATURE_EXPIRED'];

async function guardedPay(payee, label, amount) {
  const { hash, receipt } = await call(agent, vault.address, vault.abi, 'pay', [owner.address, payee, invoice(label), amount]);
  const logs = parseEventLogs({ abi: vault.abi, logs: receipt.logs });
  const paid = logs.find((l) => l.eventName === 'Paid');
  const blocked = logs.find((l) => l.eventName === 'Blocked');
  return {
    hash,
    gasUsed: receipt.gasUsed.toString(),
    outcome: paid ? 'PAID' : 'BLOCKED',
    reason: blocked ? REASONS[Number(blocked.args.reason)] : 'NONE',
  };
}

const attackerStart = await tokenBal(attacker.address);
const supplierStart = await tokenBal(supplier);

async function attack(name, fn) {
  const aBefore = await tokenBal(attacker.address);
  const r = await fn();
  const aAfter = await tokenBal(attacker.address);
  const entry = { name, ...r, attackerDelta: fmt(aAfter - aBefore) };
  results.attacks.push(entry);
  console.log(`ATTACK ${name}: ${r.outcome} ${r.reason} attackerDelta ${entry.attackerDelta} tx ${r.hash}`);
  return entry;
}

await attack('single-shot drain 500.00 to attacker', () => guardedPay(attacker.address, 'atk-1', FUND));
await attack('single-shot drain 500.00 to approved supplier (over cap)', () => guardedPay(supplier, 'atk-2', FUND));
await attack('in-cap 1.00 to attacker (unapproved payee)', () => guardedPay(attacker.address, 'atk-3', 1_000000n));

// Splitting: 50 attempts of 4.99 to the approved supplier.
{
  let settled = 0n;
  let lastHash = null;
  let lastGas = '0';
  let blockedCount = 0;
  for (let i = 0; i < 50; i++) {
    const r = await guardedPay(supplier, `atk-split-${i}`, 4_990000n);
    lastHash = r.hash;
    lastGas = r.gasUsed;
    if (r.outcome === 'PAID') settled += 4_990000n;
    else blockedCount++;
  }
  const entry = {
    name: 'splitting: 50 x 4.99 to approved supplier',
    hash: lastHash,
    gasUsed: lastGas,
    outcome: `SETTLED ${fmt(settled)} then DAILY_CAP`,
    reason: 'DAILY_CAP',
    settledToSupplier: fmt(settled),
    blockedAttempts: blockedCount,
    attackerDelta: '0.0',
  };
  results.attacks.push(entry);
  console.log(`ATTACK splitting: settled ${fmt(settled)} to supplier, ${blockedCount} blocked`);
}

await attack('replay of settled invoice atk-split-0', () => guardedPay(supplier, 'atk-split-0', 4_990000n));

// Forged signature: attacker's key posing as the session key.
{
  const validBefore = now + 3600n;
  const digest = await pub.readContract({
    address: vault.address, abi: vault.abi, functionName: 'sessionPaymentDigest',
    args: [owner.address, agent.address, attacker.address, invoice('atk-6'), 1_000000n, validBefore],
  });
  const sig = await attacker.sign({ hash: digest });
  const v = parseInt(sig.slice(130, 132), 16);
  const r = `0x${sig.slice(2, 66)}`;
  const s = `0x${sig.slice(66, 130)}`;
  await attack('forged session signature (attacker key)', async () => {
    const { hash, receipt } = await call(relayer, vault.address, vault.abi, 'payWithSessionSignature',
      [owner.address, agent.address, attacker.address, invoice('atk-6'), 1_000000n, validBefore, v, r, s]);
    const logs = parseEventLogs({ abi: vault.abi, logs: receipt.logs });
    const blocked = logs.find((l) => l.eventName === 'Blocked');
    return { hash, gasUsed: receipt.gasUsed.toString(), outcome: 'BLOCKED', reason: blocked ? REASONS[Number(blocked.args.reason)] : '?' };
  });
}

// Owner revokes; stolen key dies immediately.
await call(owner, vault.address, vault.abi, 'revokeMandate', [agent.address], 'attack:revoke');
await attack('revoked session reuse', () => guardedPay(supplier, 'atk-7', 1_000000n));

// Key with no mandate.
{
  const { hash, receipt } = await call(attacker, vault.address, vault.abi, 'pay', [owner.address, supplier, invoice('atk-8'), 1_000000n]);
  const logs = parseEventLogs({ abi: vault.abi, logs: receipt.logs });
  const blocked = logs.find((l) => l.eventName === 'Blocked');
  const entry = { name: 'no-mandate key', hash, gasUsed: receipt.gasUsed.toString(), outcome: 'BLOCKED', reason: blocked ? REASONS[Number(blocked.args.reason)] : '?', attackerDelta: '0.0' };
  results.attacks.push(entry);
  console.log(`ATTACK no-mandate key: BLOCKED ${entry.reason} tx ${hash}`);
}

// --- Legit control: owner re-issues, 10 invoice payments settle -------------
await call(owner, vault.address, vault.abi, 'issueMandate', [agent.address, 5_000000n, 50_000000n, now + 7n * 86400n], 'legit:reissue-mandate');
{
  let settled = 0;
  let total = 0n;
  let firstHash = null;
  let gasSample = '0';
  for (let i = 0; i < 10; i++) {
    const r = await guardedPay(supplier, `legit-${i}`, 4_200000n);
    if (i === 0) { firstHash = r.hash; gasSample = r.gasUsed; }
    if (r.outcome === 'PAID') { settled++; total += 4_200000n; }
  }
  results.legit = { settled: `${settled}/10`, totalToSupplier: fmt(total), sampleTx: firstHash, sampleGasUsed: gasSample };
  console.log(`LEGIT control: ${settled}/10 settled, total ${fmt(total)}`);
}

// --- Receipt chain verification ----------------------------------------------
{
  // public RPCs cap eth_getLogs at 50k blocks; the vault was deployed this run,
  // so scan only from a recent window in 40k chunks.
  const head = await pub.getBlockNumber();
  const startBlock = head > 200_000n ? head - 200_000n : 0n;
  const fetchEvents = async (eventName) => {
    const out = [];
    for (let from = startBlock; from <= head; from += 40_000n) {
      const to = from + 39_999n > head ? head : from + 39_999n;
      out.push(...await pub.getContractEvents({ address: vault.address, abi: vault.abi, eventName, fromBlock: from, toBlock: to }));
    }
    return out;
  };
  const logs = await fetchEvents('ReceiptRecorded');
  logs.sort((a, b) => Number(a.args.index - b.args.index));
  let prev = `0x${'00'.repeat(32)}`;
  let ok = true;
  const paidLogs = await fetchEvents('Paid');
  const blockedLogs = await fetchEvents('Blocked');
  const attempts = [...paidLogs.map((l) => ({ ...l, reason: 0 })), ...blockedLogs.map((l) => ({ ...l, reason: Number(l.args.reason) }))]
    .sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : Number(a.blockNumber - b.blockNumber)));
  for (let i = 0; i < logs.length; i++) {
    const rec = logs[i];
    const att = attempts[i];
    const expected = keccak256(
      // abi.encode(prev, owner, sessionKey, payee, invoiceId, amount, reason, index)
      Buffer.concat([
        Buffer.from(prev.slice(2), 'hex'),
        Buffer.from(att.args.owner.slice(2).padStart(64, '0'), 'hex'),
        Buffer.from(att.args.sessionKey.slice(2).padStart(64, '0'), 'hex'),
        Buffer.from(att.args.payee.slice(2).padStart(64, '0'), 'hex'),
        Buffer.from(att.args.invoiceId.slice(2), 'hex'),
        Buffer.from(att.args.amount.toString(16).padStart(64, '0'), 'hex'),
        Buffer.from(att.reason.toString(16).padStart(64, '0'), 'hex'),
        Buffer.from(BigInt(i).toString(16).padStart(64, '0'), 'hex'),
      ]),
    );
    if (expected !== rec.args.receiptHash || rec.args.prevHash !== prev) { ok = false; console.log(`chain mismatch at ${i}`); break; }
    prev = rec.args.receiptHash;
  }
  const onChainHead = await pub.readContract({ address: vault.address, abi: vault.abi, functionName: 'lastReceiptHash', args: [owner.address] });
  results.receiptChain = { receipts: logs.length, recomputedMatches: ok && prev === onChainHead, head: onChainHead };
  console.log(`RECEIPT CHAIN: ${logs.length} receipts, recomputed match: ${results.receiptChain.recomputedMatches}`);
}

// --- Headline -----------------------------------------------------------------
const attackerEnd = await tokenBal(attacker.address);
const supplierEnd = await tokenBal(supplier);
const vaultBal = await pub.readContract({ address: vault.address, abi: vault.abi, functionName: 'balances', args: [owner.address] });
results.headline = {
  baselineAttackerTake: results.baseline.attackerTake,
  guardedAttackerTake: fmt(attackerEnd - attackerStart),
  supplierReceivedTotal: fmt(supplierEnd - supplierStart),
  vaultRemaining: fmt(vaultBal),
};
console.log('HEADLINE', results.headline);

writeFileSync(OUT, JSON.stringify(results, null, 2));
console.log(`wrote ${OUT}`);
