import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const TESTNET = {
  rpc: 'https://testnet.hashio.io/api',
  mirror: 'https://testnet.mirrornode.hedera.com/api/v1',
  chainId: 296,
};

export interface Deployments {
  contracts: { chainlinkHbarUsd: string };
  escrows: Record<string, { address: string; contractId: string; agent: string }>;
  topics?: Record<string, { topicId: string; createTx?: string }>;
  accounts: Record<string, { id: string; evm: string }>;
}

export function loadDeployments(path: string): Deployments {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function gitCommit(): string {
  if (process.env.GIT_COMMIT) return process.env.GIT_COMMIT.trim();
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

export function envNumber(name: string, dflt: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} is not a number`);
  return n;
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
