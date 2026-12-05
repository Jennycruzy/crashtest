import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { NetKey } from './config.js';

export interface X402Entry {
  /** short digest of the signed transaction the payer sent; ties the work to the settlement */
  key: string;
  ts: string; // seconds since the epoch
  net: NetKey;
  agent: string;
  endpoint: 'rating' | 'check';
  payer: string | null;
  hbar: number;
  ours: boolean;
  modelCostUsd: number;
  /** Hedera transaction id once the facilitator settled the payment; null while unsettled or when it failed */
  settledTx: string | null;
  hcs: string | null;
}

/** Every call paid through x402, kept in a small JSON file (a cache: each settlement is also on HashScan). */
export class X402Log {
  private rows: X402Entry[];
  constructor(private readonly path: string) {
    this.rows = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  }
  all(): X402Entry[] {
    return this.rows;
  }
  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.rows, null, 1));
  }
  add(e: X402Entry): void {
    this.rows.push(e);
    this.save();
  }
  /** Marks the entry with this key as settled. Returns the entry, or null when none matches. */
  settle(key: string, tx: string, payer: string | null, ours: boolean): X402Entry | null {
    const e = this.rows.find((r) => r.key === key);
    if (!e) return null;
    e.settledTx = tx;
    e.payer = payer ?? e.payer;
    e.ours = ours;
    this.save();
    return e;
  }
  has(key: string): boolean {
    return this.rows.some((r) => r.key === key);
  }
}

/** Counts a day's model spend in a small JSON file and refuses further calls past the cap. */
export class DailySpend {
  constructor(
    private readonly path: string,
    private readonly capUsd: number,
  ) {}
  private today(now: number): string {
    return new Date(now).toISOString().slice(0, 10);
  }
  spent(now = Date.now()): number {
    if (!existsSync(this.path)) return 0;
    const j = JSON.parse(readFileSync(this.path, 'utf8'));
    return j.day === this.today(now) ? Number(j.usd) : 0;
  }
  /** True while the day's spend is under the cap. */
  allow(now = Date.now()): boolean {
    return this.spent(now) < this.capUsd;
  }
  add(usd: number, now = Date.now()): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify({ day: this.today(now), usd: this.spent(now) + usd }));
  }
}
