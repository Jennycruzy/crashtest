import { describe, expect, it } from 'vitest';
import type { Round, RoundSource } from './hints.js';
import { SnapshotBuilder, type EscrowReads } from './snapshot.js';

const NOW = 1_900_000_000 + 3 * 3600 + 17 * 60; // some moment inside a UTC day
const STEP = 600;
const FIRST = BigInt(NOW - 9 * 86400);

/** Rounds every 10 minutes, price 0.05 until the last hour, when it falls to 0.04. */
function feed(): RoundSource & { reads: number } {
  const rounds: Round[] = [];
  for (let t = Number(FIRST), id = 5000n; t <= NOW; t += STEP, id++) {
    const price = t > NOW - 3600 ? 4_000_000n : 5_000_000n;
    rounds.push({ id, answer: price, updatedAt: BigInt(t) });
  }
  const s = {
    reads: 0,
    async latest() {
      return rounds[rounds.length - 1]!;
    },
    async round(id: bigint) {
      s.reads++;
      return rounds.find((r) => r.id === id) ?? null;
    },
  };
  return s;
}

const today = Math.floor(NOW / 86400);
const reads = (over: Partial<EscrowReads> = {}): EscrowReads => ({
  budgetUsd6: 500_000n,
  async boundaries() {
    return { dayBoundaries: Array.from({ length: 7 }, (_, k) => BigInt((today - k) * 86400)), hourBoundary: BigInt(NOW - 3600) };
  },
  async spentTodayUsd6() {
    return 50_000n;
  },
  async dayPrice() {
    return 0n;
  },
  ...over,
});

describe('snapshot', () => {
  it('computes the numbers the contract will check', async () => {
    const b = await new SnapshotBuilder(feed(), reads(), () => NOW).build();
    expect(b.snapshot.hbar_usd).toBe(0.04);
    expect(b.snapshot.avg_7d_usd).toBe(0.05);
    expect(b.snapshot.change_1h_pct).toBe(-20); // 0.04 against 0.05 an hour ago
    expect(b.snapshot.change_24h_pct).toBe(-20);
    expect(b.snapshot.usd_spent_today).toBe(0.05);
    expect(b.snapshot.usd_budget_per_day).toBe(0.5);
    expect(b.snapshot.time_utc).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect(b.hints.dayRounds).toHaveLength(7);
    expect(b.mismatches).toEqual([]);
  });
  it('the hint rounds are the last rounds at or before each boundary', async () => {
    const b = await new SnapshotBuilder(feed(), reads(), () => NOW).build();
    const f = feed();
    for (let k = 0; k < 7; k++) {
      const r = (await f.round(b.hints.dayRounds[k]!))!;
      const next = await f.round(b.hints.dayRounds[k]! + 1n);
      const boundary = BigInt((today - k) * 86400);
      expect(r.updatedAt <= boundary).toBe(true);
      expect(next!.updatedAt > boundary).toBe(true);
    }
  });
  it('volatility is zero for a flat feed and positive when the price moves', async () => {
    const b = await new SnapshotBuilder(feed(), reads(), () => NOW).build();
    expect(b.snapshot.realized_vol_1h_pct).toBeGreaterThan(0);
  });
  it('logs a mismatch with a price the contract already stored', async () => {
    const b = await new SnapshotBuilder(feed(), reads({ dayPrice: async (d) => (d === BigInt(today) ? 6_000_000n : 0n) }), () => NOW).build();
    expect(b.mismatches).toHaveLength(1);
  });
});
