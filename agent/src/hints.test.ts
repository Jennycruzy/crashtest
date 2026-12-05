import { describe, expect, it } from 'vitest';
import { computeHints, lastRoundAtOrBefore, type Round, type RoundSource } from './hints.js';

function source(times: number[], firstId = 18446744073709551616n + 500n): RoundSource & { calls: number } {
  const rounds = times.map((t, i): Round => ({ id: firstId + BigInt(i), answer: 100n + BigInt(i), updatedAt: BigInt(t) }));
  const s = {
    calls: 0,
    async latest() {
      return rounds[rounds.length - 1]!;
    },
    async round(id: bigint) {
      s.calls++;
      return rounds.find((r) => r.id === id) ?? null;
    },
  };
  return s;
}

describe('lastRoundAtOrBefore', () => {
  const times = Array.from({ length: 500 }, (_, i) => 1_000 + i * 600); // a round every 10 minutes
  const src = source(times);

  it('finds the last round at or before an arbitrary time', async () => {
    const id = await lastRoundAtOrBefore(src, 1_000n + 600n * 123n + 5n);
    expect(id).toBe(18446744073709551616n + 500n + 123n);
  });

  it('returns the round exactly on the boundary', async () => {
    const id = await lastRoundAtOrBefore(src, 1_000n + 600n * 40n);
    expect(id).toBe(18446744073709551616n + 500n + 40n);
  });

  it('returns the newest round when the boundary is after it', async () => {
    const id = await lastRoundAtOrBefore(src, 10_000_000n);
    expect(id).toBe(18446744073709551616n + 500n + 499n);
  });

  it('uses few reads for a boundary far back', async () => {
    const s = source(times);
    await lastRoundAtOrBefore(s, 1_000n + 600n * 3n);
    expect(s.calls).toBeLessThan(40);
  });

  it('fails when history does not reach the boundary', async () => {
    await expect(lastRoundAtOrBefore(src, 10n)).rejects.toThrow('history');
  });
});

describe('computeHints', () => {
  it('returns one round per midnight and one for the hour mark', async () => {
    const times = Array.from({ length: 300 }, (_, i) => 100_000 + i * 3600);
    const src = source(times);
    const h = await computeHints(src, [200_000n, 190_000n, 180_000n, 170_000n, 160_000n, 150_000n, 140_000n], 250_000n);
    expect(h.dayRounds).toHaveLength(7);
    const at = async (id: bigint) => (await src.round(id))!.updatedAt;
    for (const [i, b] of [200_000n, 190_000n, 180_000n, 170_000n, 160_000n, 150_000n, 140_000n].entries()) {
      expect(await at(h.dayRounds[i]!)).toBeLessThanOrEqual(b);
      expect(await at(h.dayRounds[i]! + 1n)).toBeGreaterThan(b);
    }
    expect(await at(h.hourRound)).toBeLessThanOrEqual(250_000n);
  });
});
