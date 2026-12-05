import { NETS, type NetKey } from './config.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Entry {
  at: number;
  value?: unknown;
  pending?: Promise<unknown>;
}
const cache = new Map<string, Entry>();

/** GET JSON from a mirror node with a short cache, one in-flight request per URL, and backoff on 429/5xx. */
export async function mirrorGet<T = any>(net: NetKey, path: string, ttlMs = 4000): Promise<T> {
  const url = path.startsWith('http') ? path : `${NETS[net].mirror}${path}`;
  const hit = cache.get(url);
  if (hit && hit.pending) return hit.pending as Promise<T>;
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const p = (async () => {
    for (let i = 0; i < 5; i++) {
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (r.status === 429 || r.status >= 500) {
        await sleep(600 * (i + 1));
        continue;
      }
      if (!r.ok) throw new Error(`mirror ${r.status} for ${path}`);
      return (await r.json()) as T;
    }
    throw new Error(`mirror kept failing for ${path}`);
  })();
  cache.set(url, { at: Date.now(), pending: p });
  try {
    const v = await p;
    cache.set(url, { at: Date.now(), value: v });
    return v;
  } catch (e) {
    cache.delete(url);
    throw e;
  }
}

/** Follows `links.next` and collects `key` rows. */
export async function mirrorAll<T = any>(net: NetKey, firstPath: string, key: string, ttlMs = 8000, maxPages = 40): Promise<T[]> {
  const origin = new URL(NETS[net].mirror).origin;
  const out: T[] = [];
  let next: string | null = firstPath;
  for (let i = 0; next && i < maxPages; i++) {
    const j: any = await mirrorGet(net, next.startsWith('/api') ? `${origin}${next}` : next, ttlMs);
    out.push(...(j[key] ?? []));
    next = j.links?.next ?? null;
  }
  return out;
}

export const tsNum = (t: string): bigint => {
  const [s, n = '0'] = t.split('.');
  return BigInt(s!) * 1_000_000_000n + BigInt(n.padEnd(9, '0').slice(0, 9));
};
export const isoOf = (t: string): string => new Date(Number(tsNum(t) / 1_000_000n)).toISOString();
