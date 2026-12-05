import { lastRoundAtOrBefore, type Hints, type Round, type RoundSource } from './hints.js';
import type { Snapshot } from './prompts.js';

/** What the snapshot needs from the escrow. */
export interface EscrowReads {
  boundaries(): Promise<{ dayBoundaries: bigint[]; hourBoundary: bigint }>;
  /** spent today in 6-decimal dollars, already zero when the stored day is not today */
  spentTodayUsd6(): Promise<bigint>;
  budgetUsd6: bigint;
  /** the escrow's cached proven price for a day index (0 when not cached yet) */
  dayPrice(dayIndex: bigint): Promise<bigint>;
}

export type BaseSnapshot = Omit<Snapshot, 'latest_news_headline' | 'news_market_view'>;

export interface BuiltSnapshot {
  snapshot: BaseSnapshot;
  hints: Hints;
  latest: Round;
  /** differences between our numbers and the ones the contract already stored (> 0.1%) */
  mismatches: string[];
}

const r2 = (x: number) => Number(x.toFixed(2));
const r5 = (x: number) => Number(x.toFixed(5));

export function formatTimeUtc(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * Builds the model's snapshot from Chainlink rounds, using the same round ids the contract will be
 * asked to verify, so the numbers the model sees are the numbers the rule uses.
 */
export class SnapshotBuilder {
  private readonly dayRoundCache = new Map<bigint, bigint>();

  constructor(
    private readonly src: RoundSource,
    private readonly escrow: EscrowReads,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  private async dayRound(boundary: bigint): Promise<bigint> {
    const hit = this.dayRoundCache.get(boundary);
    if (hit !== undefined) return hit;
    const id = await lastRoundAtOrBefore(this.src, boundary);
    this.dayRoundCache.set(boundary, id);
    return id;
  }

  async build(): Promise<BuiltSnapshot> {
    const t = this.now();
    const { dayBoundaries, hourBoundary } = await this.escrow.boundaries();
    const latest = await this.src.latest();

    const dayRounds: bigint[] = [];
    const dayPrices: bigint[] = [];
    for (const b of dayBoundaries) {
      const id = await this.dayRound(b);
      dayRounds.push(id);
      const r = await this.src.round(id);
      if (!r) throw new Error(`round ${id} missing`);
      dayPrices.push(r.answer);
    }
    const hourRound = await lastRoundAtOrBefore(this.src, hourBoundary);
    const hourR = await this.src.round(hourRound);
    if (!hourR) throw new Error(`round ${hourRound} missing`);
    const dayRound24 = await lastRoundAtOrBefore(this.src, BigInt(t - 86400));
    const r24 = await this.src.round(dayRound24);
    if (!r24) throw new Error(`round ${dayRound24} missing`);

    const avg = dayPrices.reduce((a, b) => a + b, 0n) / 7n; // same integer math as the contract
    const price = Number(latest.answer) / 1e8;
    const hourPrice = Number(hourR.answer) / 1e8;
    const dayPrice24 = Number(r24.answer) / 1e8;

    // realised volatility over the rounds since one window ago
    const closes: number[] = [hourPrice];
    for (let id = hourRound + 1n; id <= latest.id; id++) {
      const r = await this.src.round(id);
      if (!r) break;
      closes.push(Number(r.answer) / 1e8);
    }
    let sq = 0;
    for (let i = 1; i < closes.length; i++) {
      const lr = Math.log(closes[i]! / closes[i - 1]!);
      sq += lr * lr;
    }

    const spent = Number(await this.escrow.spentTodayUsd6()) / 1e6;
    const budget = Number(this.escrow.budgetUsd6) / 1e6;
    const snapshot: BaseSnapshot = {
      time_utc: formatTimeUtc(t),
      hbar_usd: r5(price),
      avg_7d_usd: r5(Number(avg) / 1e8),
      change_1h_pct: r2((price / hourPrice - 1) * 100),
      change_24h_pct: r2((price / dayPrice24 - 1) * 100),
      realized_vol_1h_pct: r2(Math.sqrt(sq) * 100),
      usd_spent_today: spent,
      usd_budget_per_day: budget,
    };

    // log any disagreement with prices the contract has already stored for these days
    const mismatches: string[] = [];
    const todayIdx = BigInt(Math.floor(t / 86400));
    for (let k = 0; k < 7; k++) {
      const stored = await this.escrow.dayPrice(todayIdx - BigInt(k));
      if (stored === 0n) continue;
      const mine = dayPrices[k]!;
      const diff = Number(stored > mine ? stored - mine : mine - stored) / Number(stored);
      if (diff > 0.001) mismatches.push(`day -${k}: contract ${stored} runtime ${mine}`);
    }

    return { snapshot, hints: { dayRounds, hourRound }, latest, mismatches };
  }
}
