/**
 * Sends one payment attempt from the hirer's spending account on Hedera mainnet that the contract must refuse:
 * 0.2 HBAR to an allowed agent, which is over the 0.1 HBAR per-payment cap. It must end in CONTRACT_REVERT_EXECUTED,
 * so no HBAR leaves the contract. The transaction id is recorded in deployments/hedera-mainnet.json.
 *
 *   tsx src/spend-refusal-mainnet.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, ContractExecuteTransaction, ContractFunctionParameters, ContractId, PrivateKey } from '@hashgraph/sdk';
import { loadEnv } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const depPath = join(here, '..', '..', 'deployments', 'hedera-mainnet.json');
const dep: any = JSON.parse(readFileSync(depPath, 'utf8'));
const sp = dep.hirerSpending;
if (!sp?.contractId) throw new Error('deploy the spending account first');

const key = PrivateKey.fromStringECDSA(loadEnv('/etc/crashtest/hirer.env').PRIVATE_KEY!.replace(/^0x/, ''));
const client = Client.forMainnet().setOperator(AccountId.fromString(sp.hirerAccountId), key);

const to = sp.allowlist[0];
const tinybars = 20_000_000;
let txId = '';
let status = 'SUCCESS';
try {
  const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(sp.contractId)).setGas(100_000).setFunction('pay', new ContractFunctionParameters().addAddress(to.evm).addUint256(tinybars)).execute(client);
  txId = tx.transactionId.toString();
  await tx.getReceipt(client);
} catch (e: any) {
  txId = txId || e.transactionId?.toString() || '';
  status = e.status?.toString() ?? String(e.message);
}
if (status !== 'CONTRACT_REVERT_EXECUTED') throw new Error(`expected CONTRACT_REVERT_EXECUTED, got ${status} (${txId})`);
await new Promise((r) => setTimeout(r, 7000));
const mirrorId = txId.replace('@', '-').replace(/\.(\d+)$/, '-$1');
const m: any = await (await fetch(`https://mainnet.mirrornode.hedera.com/api/v1/transactions/${mirrorId}`)).json();
const result = m.transactions?.[0]?.result;
console.log('0.2 HBAR to an allowed agent', txId, result);
sp.refused = [{ attempt: '0.2 HBAR to an allowed agent (over the 0.1 HBAR per-payment cap)', amountTinybars: String(tinybars), txId, result, hashscan: `https://hashscan.io/mainnet/transaction/${txId}`, to: to.account, reason: 'OverPerPayment' }];
writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');
client.close();
process.exit(0);
