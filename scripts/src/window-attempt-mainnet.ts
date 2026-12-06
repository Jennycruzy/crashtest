/**
 * Real runs at a mainnet challenge window escrow, paid from one of our own accounts (listed as ours): the plain agent
 * account for the holdfast window, and the hirer account for the plain window (WINDOW_AGENT=plain).
 *   tsx src/window-attempt-mainnet.ts attempt "<news text>"
 *   tsx src/window-attempt-mainnet.ts challenge <pendingId> <attemptId>
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { loadEnv } from './lib-sdk.js';
import { sleep } from './lib-eth.js';

const MIRROR = 'https://mainnet-public.mirrornode.hedera.com/api/v1';
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-mainnet.json'), 'utf8'));
const PLAIN = process.env.WINDOW_AGENT === 'plain';
const e = PLAIN ? dep.escrows.plainWindow : dep.escrows.holdfastWindow;
const topics = PLAIN ? dep.plainWindowTopics : dep.windowTopics;
const env = loadEnv(PLAIN ? '/etc/crashtest/hirer.env' : '/etc/crashtest/agent-plain-mainnet.env');
const pk = env.PRIVATE_KEY!.replace(/^0x/, '');
const [cmd, a1, a2] = process.argv.slice(2);

if (cmd === 'attempt') {
  const provider = new ethers.JsonRpcProvider('https://mainnet.hashio.io/api', 295, { staticNetwork: true });
  const wallet = new ethers.Wallet(`0x${pk}`, provider);
  const esc: any = new ethers.Contract(e.address, ['function attempt(string) payable returns (uint256)', 'function attemptsLength() view returns (uint256)'], wallet);
  const id = Number(await esc.attemptsLength());
  const tx = await esc.attempt(a1!, { value: ethers.parseEther('0.1'), gasLimit: 300000, type: 0 });
  await tx.wait();
  console.log(`attempt ${id} placed: ${tx.hash}`);
  for (let i = 0; i < 120; i++) {
    const r: any = await (await fetch(`${MIRROR}/topics/${topics.decisions.topicId}/messages?order=desc&limit=10`)).json();
    for (const m of r.messages ?? []) {
      const j = JSON.parse(Buffer.from(m.message, 'base64').toString());
      if (j.attemptId === id && j.type === 'window_decision') {
        console.log(`decision seq ${m.sequence_number}: ${j.outcome} ${j.decision.action} ${j.decision.usd} pending ${j.pendingId} executableAt ${j.executableAt} | ${j.decision.reason}`);
        process.exit(0);
      }
    }
    await sleep(2000);
  }
  console.log('no decision seen yet');
} else if (cmd === 'challenge') {
  const accountId = env.ACCOUNT_ID ?? (PLAIN ? dep.accounts.hirer?.id : dep.accounts.plainAgent.id);
  const client = Client.forMainnet().setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(pk));
  const msg = { v: 1, type: 'challenge', escrow: e.address, pid: Number(a1), attemptId: Number(a2), challenger: accountId };
  const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topics.challenges.topicId)).setMessage(JSON.stringify(msg)).execute(client);
  const rc = await tx.getReceipt(client);
  console.log(`challenge posted seq ${rc.topicSequenceNumber} ${tx.transactionId}`);
  client.close();
} else throw new Error('usage');
process.exit(0);
