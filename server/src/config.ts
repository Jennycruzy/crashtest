import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type NetKey = 'testnet' | 'mainnet';

export interface Net {
  key: NetKey;
  chainId: number;
  rpc: string;
  mirror: string;
  explorer: string;
}

export const NETS: Record<NetKey, Net> = {
  testnet: { key: 'testnet', chainId: 296, rpc: 'https://testnet.hashio.io/api', mirror: 'https://testnet.mirrornode.hedera.com/api/v1', explorer: 'https://hashscan.io/testnet' },
  mainnet: { key: 'mainnet', chainId: 295, rpc: 'https://mainnet.hashio.io/api', mirror: 'https://mainnet.mirrornode.hedera.com/api/v1', explorer: 'https://hashscan.io/mainnet' },
};

export const ENS_PARENT = 'jennycruzy.eth';
export const AGENT_NAMES = ['plain', 'holdfast'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface AgentDeployment {
  name: AgentName;
  network: NetKey;
  escrow: string;
  contractId: string;
  agentEvm: string;
  agentAccountId: string | null;
  topicId: string | null;
  fingerprint: string | null;
  feeTinybars: bigint;
  agentShareBps: number;
  budgetUsd6: bigint;
  feed: string;
  usd: string;
  usdSymbol: string;
}

export interface Deployments {
  referee: { address: string; topicId: string; accountId?: string } | null;
  agents: AgentDeployment[];
  raw: Record<NetKey, any>;
}

export function loadDeployments(dir = join(repo, 'deployments')): Deployments {
  const raw: Record<NetKey, any> = {
    testnet: JSON.parse(readFileSync(join(dir, 'hedera-testnet.json'), 'utf8')),
    mainnet: JSON.parse(readFileSync(join(dir, 'hedera-mainnet.json'), 'utf8')),
  };
  const agents: AgentDeployment[] = [];
  for (const network of ['testnet', 'mainnet'] as NetKey[]) {
    const d = raw[network];
    for (const name of AGENT_NAMES) {
      const e = d.escrows?.[name];
      if (!e || e.superseded) continue;
      const acct = network === 'testnet' ? d.accounts?.[name === 'plain' ? 'agentPlain' : 'agentHoldfast'] : d.accounts?.[name === 'plain' ? 'plainAgent' : 'holdfastAgent'];
      agents.push({
        name,
        network,
        escrow: e.address,
        contractId: e.contractId ?? '',
        agentEvm: String(e.agent).startsWith('0x') ? e.agent : acct?.evm,
        agentAccountId: acct?.id ?? null,
        topicId: d.topics?.[name]?.topicId ?? null,
        fingerprint: d.fingerprints?.[name]?.current ?? null,
        feeTinybars: BigInt(e.params.fee),
        agentShareBps: Number(e.params.agentShareBps),
        budgetUsd6: BigInt(e.params.dailyBudgetUsd6),
        feed: e.params.feed,
        usd: e.params.usd,
        usdSymbol: network === 'testnet' ? 'tUSD' : 'USDC',
      });
    }
  }
  const ref = raw.testnet.referee;
  return { referee: ref ? { address: ref.address, topicId: ref.topicId, accountId: ref.accountId } : null, agents, raw };
}

export function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!.replace(/^"|"$/g, '');
  }
  return out;
}

export function envNum(name: string, d: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && process.env[name] ? v : d;
}

export const repoRoot = repo;
