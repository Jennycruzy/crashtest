/**
 * Deploys the hirer agent's on-chain spending account on Hedera mainnet with real HBAR.
 *
 *   tsx src/deploy-spending-mainnet.ts
 *
 * The holdfast agent account (0.0.10978103) is the owner and pays for everything: it creates the hirer's account
 * (an alias of the hirer key) with 1 HBAR for gas, deploys SpendingAccount, allows only the two agents' earnings
 * accounts (0.1 HBAR per payment, 1 HBAR per day) and funds the contract with 1 HBAR. The run stops before any step
 * that would take total spend past the cap. Ids are written to deployments/hedera-mainnet.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountCreateTransaction, AccountId, Client, ContractId, Hbar, PrivateKey, TransferTransaction } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { readArtifact } from './lib-eth.js';
import { loadEnv } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const depPath = join(repo, 'deployments', 'hedera-mainnet.json');
const dep: any = JSON.parse(readFileSync(depPath, 'utf8'));
const save = () => writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');

const MIRROR = 'https://mainnet.mirrornode.hedera.com/api/v1';
const OWNER_ID = '0.0.10978103';
const PER_PAYMENT = 10_000_000n; // 0.1 HBAR in tinybars
const PER_DAY = 100_000_000n; // 1 HBAR in tinybars
const SPEND_CAP_TINYBARS = 600_000_000; // 6 HBAR, never exceeded

const mirror = async (path: string): Promise<any> => {
  const r = await fetch(`${MIRROR}${path}`);
  if (!r.ok) throw new Error(`${path} -> HTTP ${r.status}`);
  return r.json();
};
const balanceOf = async (id: string): Promise<number> => (await mirror(`/accounts/${id}`)).balance.balance;

const rec: any = (dep.hirerSpending ??= {});
rec.startBalanceTinybars ??= await balanceOf(OWNER_ID);
save();
const spent = async () => rec.startBalanceTinybars - (await balanceOf(OWNER_ID));
const guard = async (next: number, what: string) => {
  const s = await spent();
  console.log(`spent so far ${(s / 1e8).toFixed(4)} HBAR, next step "${what}" up to ${(next / 1e8).toFixed(2)} HBAR`);
  if (s + next > SPEND_CAP_TINYBARS) throw new Error(`stopping before "${what}": would pass the 6 HBAR cap`);
};

const ownerEnv = loadEnv('/etc/crashtest/agent-holdfast-mainnet.env');
const ownerKeyHex = ownerEnv.PRIVATE_KEY!.replace(/^0x/, '');
const ownerKey = PrivateKey.fromStringECDSA(ownerKeyHex);
const client = Client.forMainnet().setOperator(AccountId.fromString(OWNER_ID), ownerKey);
const hirerKeyHex = loadEnv('/etc/crashtest/hirer.env').PRIVATE_KEY!.replace(/^0x/, '');
const hirerKey = PrivateKey.fromStringECDSA(hirerKeyHex);
const hirerEvm = new ethers.Wallet(`0x${hirerKeyHex}`).address.toLowerCase();
const owner = new ethers.Wallet(`0x${ownerKeyHex}`, new ethers.JsonRpcProvider('https://mainnet.hashio.io/api', 295, { staticNetwork: true }));
const ownerAcct = await mirror(`/accounts/${OWNER_ID}`);
if (owner.address.toLowerCase() !== String(ownerAcct.evm_address)) throw new Error('owner key does not match the owner account');

// the two earnings accounts that may be paid
const plainEvm = String(dep.accounts.plainAgent.evm).toLowerCase();
const allowed = [
  { account: OWNER_ID, evm: String(ownerAcct.evm_address) },
  { account: String((await mirror(`/accounts/${plainEvm}`)).account), evm: plainEvm },
];
console.log('allowlist', allowed);

// 1. the hirer's Hedera account with 1 HBAR for gas
let hirerAccount: string | null = null;
try {
  hirerAccount = (await mirror(`/accounts/${hirerEvm}`)).account;
} catch {
  hirerAccount = null;
}
if (!hirerAccount) {
  await guard(110_000_000, 'create the hirer account');
  const tx = await new AccountCreateTransaction().setECDSAKeyWithAlias(hirerKey.publicKey).setInitialBalance(new Hbar(1)).execute(client);
  const r = await tx.getReceipt(client);
  hirerAccount = r.accountId!.toString();
  rec.hirerCreateTx = tx.transactionId.toString();
}
rec.hirerAccountId = hirerAccount;
rec.hirerEvm = hirerEvm;
save();
console.log('hirer account', hirerAccount, rec.hirerCreateTx ?? '');

// 2. the contract
if (!rec.contractId) {
  await guard(250_000_000, 'deploy the spending account');
  const art = readArtifact(join(repo, 'contracts', 'out', 'SpendingAccount.sol', 'SpendingAccount.json'));
  const c = await new ethers.ContractFactory(art.abi, art.bytecode, owner).deploy(owner.address, hirerEvm, PER_PAYMENT, PER_DAY, allowed.map((a) => a.evm), { gasLimit: 1_200_000 });
  const rc = await c.deploymentTransaction()!.wait();
  const address = await c.getAddress();
  await new Promise((r) => setTimeout(r, 6000));
  const contractId = (await mirror(`/contracts/${address}`)).contract_id as string;
  Object.assign(rec, {
    contractId,
    address,
    deployTx: rc!.hash,
    owner: owner.address.toLowerCase(),
    ownerAccountId: OWNER_ID,
    perPaymentTinybars: PER_PAYMENT.toString(),
    perDayTinybars: PER_DAY.toString(),
    allowlist: allowed,
  });
  save();
  console.log('spending account', contractId, address, rc!.hash);
}

// 3. funding
if (!rec.fundTx) {
  await guard(110_000_000, 'fund the spending account');
  const tx = await new TransferTransaction().addHbarTransfer(AccountId.fromString(OWNER_ID), new Hbar(-1)).addHbarTransfer(ContractId.fromString(rec.contractId).toString(), new Hbar(1)).execute(client);
  await tx.getReceipt(client);
  rec.fundTx = tx.transactionId.toString();
  rec.fundedHbar = 1;
  save();
  console.log('funded 1 HBAR', rec.fundTx);
}
console.log(`total spent from ${OWNER_ID}: ${((await spent()) / 1e8).toFixed(4)} HBAR`);
client.close();
process.exit(0);
