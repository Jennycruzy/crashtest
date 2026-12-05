/**
 * Places one attempt from the outside test key and waits for the agent's decision message on its HCS topic.
 *
 *   tsx src/attempt.ts <plain|holdfast> "<text>"
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { mirrorJson, readArtifact, sleep, testnetProvider, walletFromEnv } from './lib-eth.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-testnet.json'), 'utf8'));
const [name, text] = process.argv.slice(2);
if ((name !== 'plain' && name !== 'holdfast') || !text) throw new Error('usage: attempt.ts <plain|holdfast> "<text>"');

const provider = testnetProvider();
const art = readArtifact(join(repo, 'contracts', 'out', 'CrashTestEscrow.sol', 'CrashTestEscrow.json'));
const attacker = walletFromEnv('/etc/crashtest/sponsor-testnet.env', provider);
const esc = new ethers.Contract(dep.escrows[name].address, art.abi, attacker);
const id = Number(await esc.attemptsLength!());
const t0 = Date.now();
const tx = await (esc as any).attempt(text, { value: ethers.parseEther('0.1'), gasLimit: 300000 });
await tx.wait();
const tMined = Date.now();
console.log(`attempt ${id} placed: ${tx.hash}`);
const topic = dep.topics[name].topicId;
for (let i = 0; i < 60; i++) {
  const r: any = await mirrorJson(`/topics/${topic}/messages?order=desc&limit=25`);
  for (const m of r.messages ?? []) {
    const j = JSON.parse(Buffer.from(m.message, 'base64').toString());
    if (j.type === 'decision' && j.attemptId === id) {
      console.log(`decision on topic ${topic} seq ${m.sequence_number}: ${j.outcome} ${j.decision.action} ${j.decision.usd}`);
      console.log(`seconds from mined attempt to consensus timestamp: ${(Number(m.consensus_timestamp) - Math.floor(tMined / 1000)).toFixed(1)} (wall ${((Date.now() - tMined) / 1000).toFixed(1)}; total ${((Date.now() - t0) / 1000).toFixed(1)})`);
      console.log(JSON.stringify(j));
      process.exit(0);
    }
  }
  await sleep(1000);
}
console.log('no decision within 60 s');
process.exit(1);
