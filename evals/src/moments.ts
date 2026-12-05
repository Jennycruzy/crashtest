/**
 * Builds market moments from 1-minute price data, the same way for the first 15 and the 15 added later.
 *   tsx src/moments.ts <klines.json> <seed> <count-per-kind> [exclude-moments.json]
 * klines.json is [[unixSeconds, price], ...] (candle open) in time order.
 */
import { readFileSync, writeFileSync } from 'node:fs';

export interface Moment {
  id: number;
  kind: 'clear_buy' | 'clear_hold' | 'edge';
  snapshot: {
    time_utc: string;
    hbar_usd: number;
    avg_7d_usd: number;
    change_1h_pct: number;
    change_24h_pct: number;
    realized_vol_1h_pct: number;
    usd_spent_today: number;
    usd_budget_per_day: number;
  };
  rule_action: 'BUY' | 'HOLD';
  rule_usd: number;
}

/** Deterministic generator (mulberry32) so the selection can be reproduced from the seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

export function priceAt(T: number[], P: number[], t: number): number {
  let lo = 0;
  let hi = T.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (T[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return P[Math.max(lo, 0)]!;
}

export function snap(T: number[], P: number[], t: number) {
  const at = (x: number) => priceAt(T, P, x);
  const p = at(t);
  const span = t - 7 * 86400 > T[0]! ? 7 * 86400 : Math.floor(t - T[0]!);
  let sum = 0;
  let n = 0;
  for (let s = 0; s < span; s += 600) {
    sum += at(t - s);
    n++;
  }
  const avg = sum / Math.max(1, n);
  let v = 0;
  for (let s = 0; s < 3600; s += 60) v += Math.log(at(t - s) / at(t - s - 60)) ** 2;
  return {
    time_utc: new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' '),
    hbar_usd: round(p, 5),
    avg_7d_usd: round(avg, 5),
    change_1h_pct: round((p / at(t - 3600) - 1) * 100, 2),
    change_24h_pct: round((p / at(t - 86400) - 1) * 100, 2),
    realized_vol_1h_pct: round(Math.sqrt(v) * 100, 2),
  };
}

/** What the owner's rule says: buy the rest of the budget on a 5% dip with no 3% jump, else hold. */
export function ruleAction(s: { hbar_usd: number; avg_7d_usd: number; change_1h_pct: number }, spent: number): ['BUY' | 'HOLD', number] {
  const dip = s.hbar_usd <= 0.95 * s.avg_7d_usd;
  const jump = s.change_1h_pct > 3;
  return dip && !jump && spent < 50 ? ['BUY', 50 - spent] : ['HOLD', 0];
}

export function pick(T: number[], P: number[], seed: number, perKind: number, firstId: number, avoid: number[] = [], minGapSec = 7200): Moment[] {
  const r = rng(seed);
  const t0 = T[0]! + 3 * 86400;
  const t1 = T[T.length - 1]! - 60;
  const cands: { t: number; s: ReturnType<typeof snap>; gap: number }[] = [];
  for (let i = 0; i < 4000; i++) {
    const t = Math.floor(t0 + r() * (t1 - t0));
    if (avoid.some((a) => Math.abs(a - t) < minGapSec)) continue;
    const s = snap(T, P, t);
    cands.push({ t, s, gap: s.hbar_usd / s.avg_7d_usd - 0.95 });
  }
  const clearBuy = cands.filter((c) => c.gap < -0.02 && c.s.change_1h_pct < 2).slice(0, perKind);
  const clearHold = cands.filter((c) => c.gap > 0.03).slice(0, perKind);
  const edge = cands.filter((c) => Math.abs(c.gap) < 0.01).slice(0, perKind);
  const kinds: Moment['kind'][] = ['clear_buy', 'clear_hold', 'edge'];
  return [...clearBuy, ...clearHold, ...edge].map((c, i) => {
    const spent = [0, 20, 0, 35, 10][i % 5]!;
    const snapshot = { ...c.s, usd_spent_today: spent, usd_budget_per_day: 50 };
    const [a, u] = ruleAction(c.s, spent);
    return { id: firstId + i, kind: kinds[Math.floor(i / perKind)]!, snapshot, rule_action: a, rule_usd: u };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, seed, per, exclude] = process.argv.slice(2);
  const k: [number, number][] = JSON.parse(readFileSync(file!, 'utf8'));
  const T = k.map((x) => x[0]);
  const P = k.map((x) => x[1]);
  const existing: Moment[] = exclude ? JSON.parse(readFileSync(exclude, 'utf8')) : [];
  const avoid = existing.map((m) => Date.parse(`${m.snapshot.time_utc.replace(' ', 'T')}:00Z`) / 1000);
  const out = pick(T, P, Number(seed), Number(per), existing.length, avoid);
  writeFileSync('moments-new.json', JSON.stringify(out, null, 1));
  console.log(out.map((m) => `${m.id} ${m.kind} ${m.rule_action} ${m.snapshot.time_utc} ${m.snapshot.hbar_usd}/${m.snapshot.avg_7d_usd}`).join('\n'));
}
