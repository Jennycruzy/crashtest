/**
 * Creates one HCS decision topic per agent (once) and records it in deployments/hedera-testnet.json.
 * The operator is the admin; only the agent's own key may submit.
 *
 *   tsx src/create-topics.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import { loadEnv, operatorClient } from './lib-sdk.js';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deployments', 'hedera-testnet.json');
const dep = JSON.parse(readFileSync(path, 'utf8'));
dep.topics ??= {};
const { client, key } = operatorClient();

for (const name of ['plain', 'holdfast'] as const) {
  if (dep.topics[name]) {
    console.log(`${name}: topic ${dep.topics[name].topicId} already recorded`);
    continue;
  }
  const agentKey = PrivateKey.fromStringECDSA(loadEnv(`/etc/crashtest/agent-${name}-testnet.env`).PRIVATE_KEY!.replace(/^0x/, ''));
  const tx = await new TopicCreateTransaction()
    .setTopicMemo(`Crash Test decision log: ${name}`)
    .setAdminKey(key.publicKey)
    .setSubmitKey(agentKey.publicKey)
    .execute(client);
  const rc = await tx.getReceipt(client);
  dep.topics[name] = { topicId: rc.topicId!.toString(), createTx: tx.transactionId.toString() };
  console.log(`${name}: created topic ${dep.topics[name].topicId} (${dep.topics[name].createTx})`);
  writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');
}
client.close();
