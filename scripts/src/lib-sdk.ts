import { readFileSync } from 'node:fs';
import { AccountId, Client, PrivateKey } from '@hashgraph/sdk';

export function loadEnv(path: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m) o[m[1]!] = m[2]!;
  }
  return o;
}

export function operatorClient(envPath = '/etc/crashtest/operator-testnet.env') {
  const env = loadEnv(envPath);
  const key = PrivateKey.fromStringECDSA(env.PRIVATE_KEY!.replace(/^0x/, ''));
  const client = Client.forTestnet().setOperator(AccountId.fromString(env.ACCOUNT_ID!), key);
  return { client, key, accountId: AccountId.fromString(env.ACCOUNT_ID!) };
}
