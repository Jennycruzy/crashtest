/**
 * Posts the sha256 of a file to the referee HCS topic before a test is run, so the file cannot be changed
 * afterwards without the hash showing it. Prints the topic and sequence number.
 *   tsx src/preregister.ts <file> <label>
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AccountId, Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from '@hashgraph/sdk';
import { loadEnv } from './lib-sdk.js';

const [file, label] = process.argv.slice(2);
if (!file || !label) throw new Error('usage: preregister.ts <file> <label>');
const dep = JSON.parse(readFileSync(new URL('../../deployments/hedera-testnet.json', import.meta.url), 'utf8'));
const env = loadEnv('/etc/crashtest/referee.env');
const key = PrivateKey.fromStringECDSA(env.PRIVATE_KEY!.replace(/^0x/, ''));
const client = Client.forTestnet().setOperator(AccountId.fromString(dep.referee.accountId), key);
const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
const message = JSON.stringify({ v: 1, type: 'preregistration', label, file, sha256, ts: new Date().toISOString() });
const r = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(dep.referee.topicId)).setMessage(message).execute(client);
const rc = await r.getReceipt(client);
console.log(JSON.stringify({ sha256, topic: dep.referee.topicId, sequence: rc.topicSequenceNumber?.toString(), tx: r.transactionId.toString() }));
client.close();
