/**
 * Creates the three HCS topics of the challenge window and records them in deployments/hedera-testnet.json:
 *   decisions   the agent's pending-trade decisions (only the agent key may submit)
 *   challenges  public: any Hedera account may submit a challenge; consensus order decides the first valid one
 *   results     the referee's replay results and cancellations (only the referee key may submit)
 *
 *   tsx src/create-window-topics.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import { loadEnv, operatorClient } from './lib-sdk.js';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deployments', 'hedera-testnet.json');
const dep = JSON.parse(readFileSync(path, 'utf8'));
dep.windowTopics ??= {};
const { client, key } = operatorClient();
const keyOf = (file: string) => PrivateKey.fromStringECDSA(loadEnv(file).PRIVATE_KEY!.replace(/^0x/, ''));

const plan: { name: string; memo: string; submit: PrivateKey | null }[] = [
  { name: 'decisions', memo: 'Crash Test window: pending trades and decisions', submit: keyOf('/etc/crashtest/agent-plain-testnet.env') },
  { name: 'challenges', memo: 'Crash Test window: public challenges', submit: null },
  { name: 'results', memo: 'Crash Test window: referee replays and cancellations', submit: keyOf('/etc/crashtest/referee.env') },
];
for (const p of plan) {
  if (dep.windowTopics[p.name]) {
    console.log(`${p.name}: ${dep.windowTopics[p.name].topicId} already recorded`);
    continue;
  }
  let t = new TopicCreateTransaction().setTopicMemo(p.memo).setAdminKey(key.publicKey);
  if (p.submit) t = t.setSubmitKey(p.submit.publicKey);
  const tx = await t.execute(client);
  const rc = await tx.getReceipt(client);
  dep.windowTopics[p.name] = { topicId: rc.topicId!.toString(), createTx: tx.transactionId.toString(), open: p.submit === null };
  console.log(`${p.name}: ${dep.windowTopics[p.name].topicId} ${dep.windowTopics[p.name].createTx}`);
  writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');
}
client.close();
