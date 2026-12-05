/**
 * Creates the two HCS decision topics on Hedera mainnet (once). Each agent pays for and controls its own topic:
 * its key is the only key that may submit. Records them in deployments/hedera-mainnet.json.
 *   tsx src/mainnet-topics.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import { loadEnv } from './lib-sdk.js';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deployments', 'hedera-mainnet.json');
const dep = JSON.parse(readFileSync(path, 'utf8'));
dep.topics ??= {};
for (const name of ['plain', 'holdfast'] as const) {
  if (dep.topics[name]) {
    console.log(`${name}: topic ${dep.topics[name].topicId} already recorded`);
    continue;
  }
  const env = loadEnv(`/etc/crashtest/agent-${name}-mainnet.env`);
  const key = PrivateKey.fromStringECDSA(env.PRIVATE_KEY!.replace(/^0x/, ''));
  const acc = (await (await fetch(`https://mainnet.mirrornode.hedera.com/api/v1/accounts/${env.EVM_ADDRESS}`)).json()) as { account: string };
  const client = Client.forMainnet().setOperator(AccountId.fromString(acc.account), key);
  const tx = await new TopicCreateTransaction().setTopicMemo(`Crash Test decision log: ${name} (mainnet)`).setAdminKey(key.publicKey).setSubmitKey(key.publicKey).execute(client);
  const rc = await tx.getReceipt(client);
  dep.topics[name] = { topicId: rc.topicId!.toString(), createTx: tx.transactionId.toString() };
  console.log(`${name}: created topic ${dep.topics[name].topicId} (${dep.topics[name].createTx})`);
  writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');
  client.close();
}
