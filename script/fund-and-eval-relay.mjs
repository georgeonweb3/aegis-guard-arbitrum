// Relay-transport Sepolia funding + eval for Aegis Guard (Arbitrum Sepolia).
// Bridges aegis L1 Sepolia ETH via Inbox.depositEth, funds burner owner, runs eval.
import { createPublicClient, createWalletClient, custom, parseEther, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const token = readFileSync(process.env.HOME + '/workspace/scratch/net-relay/relay-token.txt', 'utf8').trim();
const mk = (target) => custom({
  async request({ method, params }) {
    for (let i = 0; i < 4; i++) {
      try {
        const res = await fetch('https://net-relay.george-fetch.workers.dev/?url=' + encodeURIComponent(target), {
          method: 'POST', headers: { 'x-relay-token': token, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        const j = await res.json();
        if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
        return j.result;
      } catch (e) { if (i === 3) throw e; await new Promise(r => setTimeout(r, 5000)); }
    }
  }
});
const L2T = mk('https://arbitrum-sepolia-rpc.publicnode.com');
const L1T = mk('https://ethereum-sepolia-rpc.publicnode.com');
const l2 = createPublicClient({ transport: L2T });
const l1 = createPublicClient({ transport: L1T });
const readEnv = (p) => Object.fromEntries(readFileSync(p, 'utf8').split('\n').filter(l => l.includes('=')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const burner = readEnv(join(root, '..', 'hidden_files', 'burner.env'));
const owner = privateKeyToAccount(burner.OWNER_PRIVATE_KEY);
const tgp = readEnv(process.env.HOME + '/workspace/scratch/tgp-guard/.env');
const aegis = privateKeyToAccount(tgp.EVM_PRIVATE_KEY.startsWith('0x') ? tgp.EVM_PRIVATE_KEY : '0x' + tgp.EVM_PRIVATE_KEY);
const INBOX = '0xaAe29B0366299461418F5324a79Afc425BE5ae21';
const inboxAbi = [{ type: 'function', name: 'depositEth', stateMutability: 'payable', inputs: [], outputs: [{ type: 'uint256' }] }];
const NEED = parseEther('0.0011');
const log = (m) => console.log(new Date().toISOString(), m);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function main() {
  let bal = await l2.getBalance({ address: owner.address });
  log(`owner L2 ${formatEther(bal)}`);
  if (bal < NEED) {
    let aegisL2 = await l2.getBalance({ address: aegis.address });
    log(`aegis L2 ${formatEther(aegisL2)}`);
    if (aegisL2 < NEED) {
      const aegisL1 = await l1.getBalance({ address: aegis.address });
      log(`aegis L1 ${formatEther(aegisL1)}`);
      if (aegisL1 < parseEther('0.0016')) { log('L1 too low to bridge safely; faucet needed'); return; }
      const amount = parseEther('0.0012');
      const w1 = createWalletClient({ account: aegis, transport: L1T });
      const hash = await w1.writeContract({ address: INBOX, abi: inboxAbi, functionName: 'depositEth', value: amount });
      log(`bridge tx ${hash}`);
      await l1.waitForTransactionReceipt({ hash });
      log('bridge L1 confirmed; waiting L2 credit');
      for (let i = 0; i < 40; i++) {
        await sleep(30_000);
        aegisL2 = await l2.getBalance({ address: aegis.address });
        log(`aegis L2 now ${formatEther(aegisL2)}`);
        if (aegisL2 >= NEED) break;
      }
    }
    if (aegisL2 >= NEED) {
      const w2 = createWalletClient({ account: aegis, transport: L2T });
      const h2 = await w2.sendTransaction({ to: owner.address, value: NEED });
      await l2.waitForTransactionReceipt({ hash: h2 });
      log(`funded owner tx ${h2}`);
    } else { log('L2 credit insufficient'); return; }
  }
  bal = await l2.getBalance({ address: owner.address });
  log(`owner L2 final ${formatEther(bal)}; running eval`);
  // deploy-and-eval uses plain http transport; give it the relay URL form via env override file
  const res = spawnSync('node', [
    join(root, 'script', 'deploy-and-eval-relay.mjs'),
    '--keys', join(root, '..', 'hidden_files', 'burner.env'),
    '--out', join(root, 'eval', 'results-arbitrum-sepolia.json'),
  ], { cwd: root, stdio: 'inherit', timeout: 40 * 60 * 1000 });
  log(`eval exited ${res.status}`);
  if (res.status === 0) {
    const g = spawnSync('node', [join(root, 'script', 'gen-results.mjs')], { cwd: root, stdio: 'inherit', timeout: 5 * 60 * 1000 });
    log(`gen-results exited ${g.status}`);
  }
}
main().catch(e => log(`fatal ${e.message}`));
