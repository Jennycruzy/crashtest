/**
 * Deploys the hirer agent's on-chain spending account on Hedera testnet.
 *
 *   tsx src/deploy-spending.ts
 *
 * Creates the hirer's Hedera account (an alias of its key) if it has none, deploys SpendingAccount with the
 * operator as owner and the hirer key as agent, allows only the two agents' earnings accounts, and funds it.
 * The hirer's gas and the contract's balance come from the sponsor account so the operator keeps its reserve.
 * Ids are written to deployments/hedera-testnet.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountCreateTransaction, ContractId, Hbar, PrivateKey, TransferTransaction } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { mirrorJson, readArtifact, walletFromEnv } from './lib-eth.js';
import { loadEnv, operatorClient } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const depPath = join(repo, 'deployments', 'hedera-testnet.json');
const dep: any = JSON.parse(readFileSync(depPath, 'utf8'));
const save = () => writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');

const PER_PAYMENT = 10_000_000n; // 0.1 HBAR in tinybars
const PER_DAY = 100_000_000n; // 1 HBAR in tinybars
const MIN_OPERATOR_TINYBARS = 200_000_000; // never let the operator fall below 2 HBAR

const balanceOf = async (id: string): Promise<number> => (await mirrorJson(`/accounts/${id}`)).balance.balance;

const hirerEnv = loadEnv('/etc/crashtest/hirer.env');
const hirerKey = PrivateKey.fromStringECDSA(hirerEnv.PRIVATE_KEY!.replace(/^0x/, ''));
const hirerEvm = new ethers.Wallet(`0x${hirerEnv.PRIVATE_KEY!.replace(/^0x/, '')}`).address.toLowerCase();

const { accountId: operatorId } = operatorClient();
if ((await balanceOf(operatorId.toString())) < MIN_OPERATOR_TINYBARS + 150_000_000) throw new Error('operator balance is too low to deploy safely');

const rec: any = (dep.hirerSpending ??= {});

// 1. the hirer's Hedera account
let hirerAccount: string | null = null;
try {
  hirerAccount = (await mirrorJson(`/accounts/${hirerEvm}`)).account;
} catch {
  hirerAccount = null;
}
if (!hirerAccount) {
  const { client } = operatorClient('/etc/crashtest/sponsor-testnet.env');
  const tx = await new AccountCreateTransaction().setECDSAKeyWithAlias(hirerKey.publicKey).setInitialBalance(new Hbar(1)).execute(client);
  const r = await tx.getReceipt(client);
  hirerAccount = r.accountId!.toString();
  rec.hirerCreateTx = tx.transactionId.toString();
  client.close();
}
rec.hirerAccountId = hirerAccount;
rec.hirerEvm = hirerEvm;
save();
console.log('hirer account', hirerAccount);

// 2. the contract
const wallet = walletFromEnv('/etc/crashtest/operator-testnet.env');
if (!rec.contractId) {
  const allowed = [dep.accounts.agentHoldfast, dep.accounts.agentPlain];
  const art = readArtifact(join(repo, 'contracts', 'out', 'SpendingAccount.sol', 'SpendingAccount.json'));
  const c = await new ethers.ContractFactory(art.abi, art.bytecode, wallet).deploy(wallet.address, hirerEvm, PER_PAYMENT, PER_DAY, allowed.map((a: any) => a.evm), { gasLimit: 1_500_000 });
  const rc = await c.deploymentTransaction()!.wait();
  const address = await c.getAddress();
  const contractId = ((await mirrorJson(`/contracts/${address}`)) as any).contract_id as string;
  Object.assign(rec, {
    contractId,
    address,
    deployTx: rc!.hash,
    owner: wallet.address.toLowerCase(),
    ownerAccountId: operatorId.toString(),
    perPaymentTinybars: PER_PAYMENT.toString(),
    perDayTinybars: PER_DAY.toString(),
    allowlist: allowed.map((a: any) => ({ account: a.id, evm: a.evm })),
  });
  save();
  console.log('spending account', contractId, address, rc!.hash);
}

// 3. funding from the sponsor account
if (!rec.fundTx) {
  const { client, accountId } = operatorClient('/etc/crashtest/sponsor-testnet.env');
  if ((await balanceOf(accountId.toString())) < 400_000_000) throw new Error('sponsor balance is too low to fund');
  const tx = await new TransferTransaction().addHbarTransfer(accountId, new Hbar(-2)).addHbarTransfer(ContractId.fromString(rec.contractId).toString(), new Hbar(2)).execute(client);
  await tx.getReceipt(client);
  rec.fundTx = tx.transactionId.toString();
  rec.fundedHbar = 2;
  client.close();
  save();
  console.log('funded 2 HBAR', rec.fundTx);
}
console.log('operator balance (HBAR)', (await balanceOf(operatorId.toString())) / 1e8);
process.exit(0);
