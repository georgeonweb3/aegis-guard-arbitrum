// Arbitrum Sepolia live-run watcher.
// Probes RPCs until shell egress recovers, funds the burner owner
// (direct L2 balance -> transfer from the Aegis testnet deployer ->
// bridge Sepolia ETH via the official Inbox depositEth), then runs
// deploy-and-eval.mjs against Arbitrum Sepolia and writes
// eval/results-arbitrum-sepolia.json. Testnet only. Keys are read
// from files and never printed.
import { createPublicClient, createWalletClient, http, parseEther, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(root, '..', 'hidden_files', 'sepolia-watcher.log');
const log = (m) => {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  try { appendFileSync(LOG, line + '\n'); } catch {}
};

const ARB_RPCS = [
  'https://sepolia-rollup.arbitrum.io/rpc',
  'https://arbitrum-sepolia-rpc.publicnode.com',
  'https://arbitrum-sepolia.drpc.org',
  'https://rpc.ankr.com/arbitrum_sepolia',
];
const L1_RPCS = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://rpc.sepolia.org',
  'https://sepolia.drpc.org',
];
const INBOX = '0xaAe29B0366299461418F5324a79Afc425BE5ae21';
const NEED = parseEther('0.004');

const readEnv = (p) => Object.fromEntries(
  readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  }),
);
const burner = readEnv(join(root, '..', 'hidden_files', 'burner.env'));
const owner = privateKeyToAccount(burner.OWNER_PRIVATE_KEY);
let aegis = null;
try {
  const tgp = readEnv('/home/hatch/workspace/scratch/tgp-guard/.env');
  if (tgp.EVM_PRIVATE_KEY) aegis = privateKeyToAccount(tgp.EVM_PRIVATE_KEY);
} catch {}
log(`owner ${owner.address} aegis ${aegis ? aegis.address : 'unavailable'}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function firstWorking(rpcs, chainId) {
  for (const url of rpcs) {
    try {
      const c = createPublicClient({ transport: http(url, { timeout: 10_000 }) });
      const id = await c.getChainId();
      if (id === chainId) return { url, client: c };
    } catch {}
  }
  return null;
}

const inboxAbi = [{
  type: 'function', name: 'depositEth', stateMutability: 'payable', inputs: [], outputs: [{ type: 'uint256' }],
}];

async function main() {
  const deadline = Date.now() + 18 * 3600 * 1000;
  while (Date.now() < deadline) {
    const arb = await firstWorking(ARB_RPCS, 421614);
    if (!arb) { log('arb rpc down'); await sleep(60_000); continue; }
    log(`arb rpc up: ${arb.url}`);
    const bal = await arb.client.getBalance({ address: owner.address });
    log(`owner L2 balance ${formatEther(bal)} ETH`);
    if (bal >= NEED) return runEval(arb.url);

    if (aegis) {
      const aegisL2 = await arb.client.getBalance({ address: aegis.address });
      log(`aegis L2 balance ${formatEther(aegisL2)} ETH`);
      if (aegisL2 >= NEED + parseEther('0.0005')) {
        const w = createWalletClient({ account: aegis, transport: http(arb.url) });
        const hash = await w.sendTransaction({ to: owner.address, value: NEED });
        await arb.client.waitForTransactionReceipt({ hash });
        log(`transferred ${formatEther(NEED)} ETH aegis->owner tx ${hash}`);
        return runEval(arb.url);
      }
      const l1 = await firstWorking(L1_RPCS, 11155111);
      if (l1) {
        const aegisL1 = await l1.client.getBalance({ address: aegis.address });
        log(`aegis L1 Sepolia balance ${formatEther(aegisL1)} ETH via ${l1.url}`);
        if (aegisL1 >= parseEther('0.002')) {
          const w = createWalletClient({ account: aegis, transport: http(l1.url) });
          const amount = aegisL1 - parseEther('0.0008');
          const hash = await w.writeContract({ address: INBOX, abi: inboxAbi, functionName: 'depositEth', value: amount });
          await l1.client.waitForTransactionReceipt({ hash });
          log(`bridge depositEth ${formatEther(amount)} ETH tx ${hash}; waiting for L2 credit`);
          for (let i = 0; i < 40; i++) {
            await sleep(30_000);
            const b = await arb.client.getBalance({ address: aegis.address });
            log(`aegis L2 balance now ${formatEther(b)}`);
            if (b >= NEED) break;
          }
          const b2 = await arb.client.getBalance({ address: aegis.address });
          if (b2 >= NEED) {
            const w2 = createWalletClient({ account: aegis, transport: http(arb.url) });
            const h2 = await w2.sendTransaction({ to: owner.address, value: NEED });
            await arb.client.waitForTransactionReceipt({ hash: h2 });
            log(`transferred to owner tx ${h2}`);
            return runEval(arb.url);
          }
          log('bridge credit insufficient; continuing to probe');
        } else {
          log('aegis L1 balance too low to bridge; faucet needed (parent browser route)');
        }
      } else {
        log('l1 rpc down');
      }
    }
    await sleep(120_000);
  }
  log('watcher deadline reached without funding');
}

function runEval(rpcUrl) {
  log('running deploy-and-eval on arbitrum sepolia');
  const res = spawnSync('node', [
    join(root, 'script', 'deploy-and-eval.mjs'),
    '--rpc', rpcUrl,
    '--label', 'arbitrum-sepolia',
    '--keys', join(root, '..', 'hidden_files', 'burner.env'),
    '--out', join(root, 'eval', 'results-arbitrum-sepolia.json'),
  ], { cwd: root, stdio: 'inherit', timeout: 30 * 60 * 1000 });
  log(`eval exited ${res.status}`);
}

main().catch((e) => log(`fatal ${e.message}`));
