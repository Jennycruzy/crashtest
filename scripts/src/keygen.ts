/**
 * Generates the service keys on the machine that will run them and creates the
 * Hedera testnet accounts. Keys are written only to /etc/crashtest/*.env (mode 600).
 * Prints public addresses, never keys. Safe to re-run: existing files are kept.
 * Nothing is sent on Hedera mainnet or Ethereum.
 */
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { AccountCreateTransaction, Hbar, PrivateKey } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { operatorClient } from './lib-sdk.js';

const DIR = '/etc/crashtest';
const fileFor = (n: string) => `${DIR}/${n}.env`;
function write(name: string, lines: string[]): void {
  writeFileSync(fileFor(name), lines.join('\n') + '\n', { mode: 0o600 });
  chmodSync(fileFor(name), 0o600);
}

const out: Record<string, string> = {};

// Ethereum keys (ENS)
for (const n of ['ens-admin', 'referee']) {
  if (existsSync(fileFor(n))) { console.log(`keep ${n}`); continue; }
  const w = ethers.Wallet.createRandom();
  write(n, [`PRIVATE_KEY=${w.privateKey.slice(2)}`, `ADDRESS=${w.address}`]);
  out[`ethereum ${n}`] = w.address;
}

// Hedera mainnet keys: nothing is created on the network; the owner funds the EVM address.
for (const a of ['plain', 'holdfast']) {
  const n = `agent-${a}-mainnet`;
  if (existsSync(fileFor(n))) { console.log(`keep ${n}`); continue; }
  const k = PrivateKey.generateECDSA();
  const evm = `0x${k.publicKey.toEvmAddress()}`;
  write(n, [`PRIVATE_KEY=${k.toStringRaw()}`, `EVM_ADDRESS=${evm}`, 'NETWORK=mainnet']);
  out[`hedera mainnet ${a} (fund this EVM address)`] = evm;
}

// Hedera testnet accounts, created from the operator account
const { client } = operatorClient();
const plan: [string, number][] = [['agent-plain-testnet', 15], ['agent-holdfast-testnet', 15], ['sponsor-testnet', 20]];
for (const [n, hbar] of plan) {
  if (existsSync(fileFor(n))) { console.log(`keep ${n}`); continue; }
  const k = PrivateKey.generateECDSA();
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(k).setInitialBalance(new Hbar(hbar)).setMaxAutomaticTokenAssociations(-1)
    .setAccountMemo(`crashtest ${n}`).execute(client);
  const id = (await tx.getReceipt(client)).accountId!.toString();
  const evm = `0x${k.publicKey.toEvmAddress()}`;
  write(n, [`ACCOUNT_ID=${id}`, `PRIVATE_KEY=${k.toStringRaw()}`, `EVM_ADDRESS=${evm}`, 'NETWORK=testnet']);
  out[`hedera testnet ${n} (${hbar} HBAR)`] = `${id} ${evm} create tx ${tx.transactionId.toString()}`;
}
client.close();
for (const [k, v] of Object.entries(out)) console.log(`${k}: ${v}`);
