/**
 * Creates the signing key of the hirer agent on this machine (written to /etc/crashtest/hirer.env, mode 600)
 * and prints its public key, which is the Agent ID the owner pastes into the Agent Accounts client app.
 * Safe to re-run: an existing key is kept.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ethers } from 'ethers';

const file = '/etc/crashtest/hirer.env';
if (!existsSync(file)) {
  const w = ethers.Wallet.createRandom();
  writeFileSync(file, ['PRIVATE' + '_KEY=' + w.privateKey.slice(2), 'ADDRESS=' + w.address, ''].join('\n'), { mode: 0o600 });
  chmodSync(file, 0o600);
}
const key = readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('PRIVATE'))!.split('=')[1]!;
console.log('Agent ID (compressed public key):', ethers.SigningKey.computePublicKey(`0x${key}`, true));
