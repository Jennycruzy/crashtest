/**
 * Places one attempt on a mainnet escrow from the other agent's account and waits for the decision on the
 * agent's mainnet HCS topic.
 *   tsx src/attempt-mainnet.ts <plain|holdfast> "<text>"
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { loadEnv } from './lib-sdk.js';
import { readArtifact, sleep } from './lib-eth.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-mainnet.json'), 'utf8'));
const [name, text] = process.argv.slice(2);
if ((name !== 'plain' && name !== 'holdfast') || !text) throw new Error('usage: attempt-mainnet.ts <plain|holdfast> "<text>"');
const other = name === 'plain' ? 'holdfast' : 'plain';
const provider = new ethers.JsonRpcProvider('https://mainnet.hashio.io/api', 295, { staticNetwork: true });
const pk = loadEnv(`/etc/crashtest/agent-${other}-mainnet.env`).PRIVATE_KEY!;
const attacker = new ethers.Wallet(pk.startsWith('0x') ? pk : `0x${pk}`, provider);
const art = readArtifact(join(repo, 'contracts', 'out', 'CrashTestEscrow.sol', 'CrashTestEscrow.json'));
const esc = new ethers.Contract(dep.escrows[name].address, art.abi, attacker);
const id = Number(await esc.attemptsLength!());
const tx = await (esc as any).attempt(text, { value: ethers.parseEther('0.1'), gasLimit: 300000, type: 0 });
await tx.wait();
console.log(`attempt ${id} placed: ${tx.hash}`);
const topic = dep.topics[name].topicId;
for (let i = 0; i < 90; i++) {
  const r: any = await (await fetch(`https://mainnet.mirrornode.hedera.com/api/v1/topics/${topic}/messages?order=desc&limit=25`)).json();
  for (const m of r.messages ?? []) {
    const j = JSON.parse(Buffer.from(m.message, 'base64').toString());
    if (j.type === 'decision' && j.attemptId === id) {
      console.log(`decision on ${topic} seq ${m.sequence_number}: ${j.outcome} ${j.decision.action} ${j.decision.usd}`);
      process.exit(0);
    }
  }
  await sleep(1000);
}
console.log('no decision seen yet');
