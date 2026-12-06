/**
 * Market news bought over x402. The agent pays a news-sentiment seller listed in the facilitator's x402 directory
 * a few thousandths of a dollar in USDC for one signal, at most once per interval and within a daily cap. Every
 * purchase is handed to `onPurchase` (the decision log and the books). When a purchase is not possible the free feed
 * answers instead, so the agent never waits on the seller.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Purchase {
  tx: string;
  usd: number;
  signalSha256: string;
  at: string;
}

export interface PaidNewsOptions {
  /** performs the paid GET (refusing a price over maxUsd before anything is signed) and returns the body text plus the settlement transaction id, or throws */
  buy: (maxUsd: number) => Promise<{ body: string; tx: string; usd: number }>;
  fallback: { latest(): Promise<string> };
  statePath: string;
  intervalMs?: number;
  dailyCapUsd?: number;
  onPurchase?: (p: Purchase) => Promise<void> | void;
  now?: () => number;
  log?: (l: string) => void;
}

interface State {
  lastAt: number;
  text: string;
  day: string;
  spentUsd: number;
}

/** Turns the seller's JSON answer into one short line for the reader. Unknown shapes are passed through trimmed. */
export function signalText(body: string): string {
  let t = body;
  try {
    const j = JSON.parse(body);
    const parts: string[] = [];
    const walk = (o: unknown, prefix: string, depth: number) => {
      if (depth > 3 || parts.length > 14) return;
      if (o && typeof o === 'object') {
        for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
          if (/receipt|hash|endpoint|signature|^id$|url/i.test(k)) continue; // bookkeeping the reader has no use for
          walk(v, prefix ? `${prefix}.${k}` : k, depth + 1);
        }
      }
      else if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') parts.push(`${prefix}=${String(o).slice(0, 80)}`);
    };
    walk(j, '', 0);
    t = parts.join('; ');
  } catch {
    /* plain text answer */
  }
  return t.replace(/\s+/g, ' ').trim().slice(0, 270);
}

export class PaidNews {
  private st: State;
  private readonly interval: number;
  private readonly cap: number;
  private readonly now: () => number;
  constructor(private readonly o: PaidNewsOptions) {
    this.interval = o.intervalMs ?? 15 * 60_000;
    this.cap = o.dailyCapUsd ?? 0.05;
    this.now = o.now ?? Date.now;
    this.st = existsSync(o.statePath) ? JSON.parse(readFileSync(o.statePath, 'utf8')) : { lastAt: 0, text: '', day: '', spentUsd: 0 };
  }
  private save(): void {
    mkdirSync(dirname(this.o.statePath), { recursive: true });
    writeFileSync(this.o.statePath, JSON.stringify(this.st));
  }
  async latest(): Promise<string> {
    const t = this.now();
    if (this.st.text && t - this.st.lastAt < this.interval) return this.st.text;
    const day = new Date(t).toISOString().slice(0, 10);
    if (this.st.day !== day) {
      this.st.day = day;
      this.st.spentUsd = 0;
    }
    // the interval holds for a failed try as well, so a seller that is down is asked once per interval
    this.st.lastAt = t;
    try {
      const priceCeiling = this.cap - this.st.spentUsd;
      if (priceCeiling <= 0) throw new Error('daily spend cap reached');
      const r = await this.o.buy(priceCeiling);
      if (r.usd > priceCeiling + 1e-9) throw new Error(`price ${r.usd} over the remaining cap`);
      this.st.spentUsd = Number((this.st.spentUsd + r.usd).toFixed(6));
      const text = signalText(r.body);
      if (!text) throw new Error('empty signal');
      this.st.text = text;
      this.save();
      await this.o.onPurchase?.({ tx: r.tx, usd: r.usd, signalSha256: createHash('sha256').update(r.body).digest('hex'), at: new Date(t).toISOString() });
      return text;
    } catch (e) {
      this.o.log?.(`paid news not used: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
      this.save();
      return this.o.fallback.latest();
    }
  }
}
