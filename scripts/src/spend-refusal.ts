/**
 * Sends two payment attempts from the hirer's spending account that the contract must refuse, on Hedera testnet:
 * 0.2 HBAR to an allowed agent (over the per-payment cap) and 0.05 HBAR to an account that is not on the allowlist.
 * Both must end in CONTRACT_REVERT_EXECUTED. The transaction ids are recorded in deployments/hedera-testnet.json.
 *
 *   tsx src/spend-refusal.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, ContractExecuteTransaction, ContractFunctionParameters, ContractId, PrivateKey } from '@hashgraph/sdk';
import { mirrorJson } from './lib-eth.js';
import { loadEnv } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const depPath = join(here, '..', '..', 'deployments', 'hedera-testnet.json');
const dep: any = JSON.parse(readFileSync(depPath, 'utf8'));
const sp = dep.hirerSpending;
if (!sp?.contractId) throw new Error('deploy the spending account first');

const key = PrivateKey.fromStringECDSA(loadEnv('/etc/crashtest/hirer.env').PRIVATE_KEY!.replace(/^0x/, ''));
const client = Client.forTestnet().setOperator(AccountId.fromString(sp.hirerAccountId), key);

async function attempt(label: string, toEvm: string, tinybars: bigint) {
  let txId = '';
  let status = 'SUCCESS';
  try {
    const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(sp.contractId)).setGas(200_000).setFunction('pay', new ContractFunctionParameters().addAddress(toEvm).addUint256(Number(tinybars))).execute(client);
    txId = tx.transactionId.toString();
    await tx.getReceipt(client);
  } catch (e: any) {
    txId = txId || e.transactionId?.toString() || '';
    status = e.status?.toString() ?? String(e.message);
  }
  if (status !== 'CONTRACT_REVERT_EXECUTED') throw new Error(`${label}: expected CONTRACT_REVERT_EXECUTED, got ${status} (${txId})`);
  await new Promise((r) => setTimeout(r, 6000));
  const m = await mirrorJson(`/transactions/${txId.replace('@', '-').replace(/\.(\d+)$/, '-$1')}`);
  const result = m.transactions?.[0]?.result;
  console.log(label, txId, result);
  return { attempt: label, amountTinybars: tinybars.toString(), txId, result, hashscan: `https://hashscan.io/testnet/transaction/${txId}` };
}

const holdfast = dep.accounts.agentHoldfast.evm;
const operator = dep.accounts.operator.evm;
const refused = [
  { ...(await attempt('0.2 HBAR to an allowed agent (over the 0.1 HBAR per-payment cap)', holdfast, 20_000_000n)), to: dep.accounts.agentHoldfast.id, reason: 'OverPerPayment' },
  { ...(await attempt('0.05 HBAR to an account that is not on the allowlist', operator, 5_000_000n)), to: dep.accounts.operator.id, reason: 'NotAllowed' },
];
sp.refused = refused;
writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');
client.close();
process.exit(0);
