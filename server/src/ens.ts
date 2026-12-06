import { ensReader } from '../../cli/src/ens.js';
import { ENS_PARENT } from './config.js';

export const ENS_KEYS = ['description', 'agent-context', 'agent-endpoint[web]', 'agent-endpoint[mcp]', 'crashtest.rule', 'crashtest.fingerprint', 'crashtest.rating', 'crashtest.referee', 'crashtest.window', 'crashtest.challenges'] as const;

export interface EnsRecords {
  name: string;
  resolved: boolean;
  resolver: string | null;
  address: string | null;
  texts: Record<string, string>;
  addresses: Record<string, string>;
  data: Record<string, string>;
}

const cache = new Map<string, { at: number; v: EnsRecords }>();
const DATA_KEYS = ['accounts[295]', 'accounts[296]', 'accounts-chains', 'payment-preference'];
const COINS: [string, number][] = [['ETH', 60], ['Hedera mainnet escrow', 0x80000000 + 295], ['Hedera testnet escrow', 0x80000000 + 296]];

/** Reads the live records of an ENS name on Ethereum mainnet. Nothing here is stored in our code. */
export async function readEns(name: string, ttlMs = 20_000): Promise<EnsRecords> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const out: EnsRecords = { name, resolved: false, resolver: null, address: null, texts: {}, addresses: {}, data: {} };
  const r = ensReader(process.env.ETH_RPC);
  await Promise.all([
    ...ENS_KEYS.map(async (k) => {
      const v = await r.text(name, k).catch(() => '');
      if (v) out.texts[k] = v;
    }),
    ...COINS.map(async ([label, coin]) => {
      const v = await r.addr(name, coin).catch(() => '');
      if (v) out.addresses[label] = v;
    }),
    ...DATA_KEYS.map(async (k) => {
      const v = await r.data(name, k).catch(() => '0x');
      if (v && v !== '0x') out.data[k] = v;
    }),
  ]);
  out.address = out.addresses.ETH ?? null;
  out.resolved = Object.keys(out.texts).length + Object.keys(out.addresses).length > 0;
  if (out.resolved) cache.set(name, { at: Date.now(), v: out });
  return out;
}

export const ensNameOf = (agent: string): string => `${agent}.${ENS_PARENT}`;
