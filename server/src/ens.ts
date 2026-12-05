import { ethers } from 'ethers';
import { ENS_PARENT } from './config.js';

export const ENS_KEYS = ['description', 'url', 'agent-context', 'agent-endpoint[web]', 'agent-endpoint[mcp]', 'crashtest.rule', 'crashtest.fingerprint', 'crashtest.escrow', 'crashtest.rating', 'crashtest.referee'] as const;

let mainnet: ethers.JsonRpcProvider | null = null;
function eth(): ethers.JsonRpcProvider {
  mainnet ??= new ethers.JsonRpcProvider(process.env.ETH_RPC ?? 'https://ethereum-rpc.publicnode.com', 1, { staticNetwork: true });
  return mainnet;
}

export interface EnsRecords {
  name: string;
  resolved: boolean;
  resolver: string | null;
  address: string | null;
  texts: Record<string, string>;
}

const cache = new Map<string, { at: number; v: EnsRecords }>();

/** Reads the live records of an ENS name on Ethereum mainnet. Nothing here is stored in our code. */
export async function readEns(name: string, ttlMs = 20_000): Promise<EnsRecords> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const out: EnsRecords = { name, resolved: false, resolver: null, address: null, texts: {} };
  try {
    const r = await eth().getResolver(name);
    if (r) {
      out.resolved = true;
      out.resolver = r.address;
      out.address = await r.getAddress().catch(() => null);
      for (const k of ENS_KEYS) {
        const v = await r.getText(k).catch(() => null);
        if (v) out.texts[k] = v;
      }
    }
  } catch {
    /* the name does not resolve */
  }
  cache.set(name, { at: Date.now(), v: out });
  return out;
}

export const ensNameOf = (agent: string): string => `${agent}.${ENS_PARENT}`;
