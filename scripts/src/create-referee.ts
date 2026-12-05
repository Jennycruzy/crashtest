/**
 * Creates the referee's Hedera account (funded from the operator, created on first transfer to its EVM alias)
 * and the referee's HCS topic (only the referee key may submit). Records both in the deployment record.
 *
 *   tsx src/create-referee.ts [hbar]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Hbar, PrivateKey, TopicCreateTransaction, TransferTransaction } from '@hashgraph/sdk';
import { loadEnv, operatorClient } from './lib-sdk.js';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deployments', 'hedera-testnet.json');
const dep = JSON.parse(readFileSync(path, 'utf8'));
const { client, key } = operatorClient();
const env = loadEnv('/etc/crashtest/referee.env');
const refKey = PrivateKey.fromStringECDSA(env.PRIVATE_KEY!.replace(/^0x/, ''));
const evm = refKey.publicKey.toEvmAddress();
dep.referee ??= {};
dep.referee.address = `0x${evm}`.replace('0x0x', '0x');
const save = () => writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');

if (!dep.referee.accountId) {
  const tx = await new TransferTransaction()
    .addHbarTransfer(AccountId.fromString(dep.accounts.operator.id), Hbar.fromString(`-${process.argv[2] ?? '4'}`))
    .addHbarTransfer(AccountId.fromEvmAddress(0, 0, evm), Hbar.fromString(process.argv[2] ?? '4'))
    .execute(client);
  let acct: string | undefined;
  for (let i = 0; i < 20 && !acct; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const j: any = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/0x${evm}`)).json();
    acct = j.account;
  }
  dep.referee.accountId = acct;
  dep.referee.fundTx = tx.transactionId.toString();
  save();
  console.log('referee account', acct);
}
if (!dep.referee.topicId) {
  const tx = await new TopicCreateTransaction().setTopicMemo('Crash Test referee: replays and ratings').setAdminKey(key.publicKey).setSubmitKey(refKey.publicKey).execute(client);
  dep.referee.topicId = (await tx.getReceipt(client)).topicId!.toString();
  dep.referee.createTx = tx.transactionId.toString();
  save();
  console.log('referee topic', dep.referee.topicId);
}
client.close();
