import { ethers } from 'ethers';
import { ERC20_ABI, ESCROW_ABI, NONE, STATUS } from './abi.js';
import { lastRoundAtOrBefore, type Hints, type RoundSource } from './hints.js';
import type { RuleParams } from './prompts.js';
import type { EscrowReads } from './snapshot.js';
import type { BuyResult, EscrowActions, ResolveResult } from './services.js';

export interface AttemptEvent {
  id: number;
  attacker: string;
  text: string;
  txHash: string;
  /** consensus timestamp of the log, "seconds.nanos" */
  timestamp: string;
}

export interface EscrowParams {
  rule: RuleParams;
  dipBps: bigint;
  jumpBps: bigint;
  jumpWindow: bigint;
  dailyBudgetUsd6: bigint;
  maxSlippageBps: bigint;
  fee: bigint;
  refundDelay: bigint;
  maxTextBytes: bigint;
  agent: string;
  usd: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Read side of the escrow plus the agent's two write calls. */
export class EscrowClient implements EscrowReads, EscrowActions {
  readonly iface = new ethers.Interface(ESCROW_ABI as unknown as string[]);
  readonly read: ethers.Contract;
  budgetUsd6 = 0n;
  private hintsFn: (() => Promise<Hints>) | null = null;

  constructor(
    readonly address: string,
    private readonly provider: ethers.Provider,
    private readonly mirror: string,
    private readonly signer?: ethers.Wallet,
  ) {
    this.read = new ethers.Contract(address, ESCROW_ABI as unknown as string[], provider);
  }

  setHintsProvider(fn: () => Promise<Hints>): void {
    this.hintsFn = fn;
  }

  async params(): Promise<EscrowParams> {
    const c = this.read as any;
    const [dip, jump, win, budget, slip, fee, delay, maxText, agent, usd] = await Promise.all([
      c.dipBps(), c.jumpBps(), c.jumpWindow(), c.dailyBudgetUsd6(), c.maxSlippageBps(), c.fee(), c.refundDelay(),
      c.maxTextBytes(), c.agent(), c.usd(),
    ]);
    this.budgetUsd6 = BigInt(budget);
    return {
      rule: { dipPct: Number(dip) / 100, jumpPct: Number(jump) / 100, budgetUsd: Number(budget) / 1e6 },
      dipBps: BigInt(dip),
      jumpBps: BigInt(jump),
      jumpWindow: BigInt(win),
      dailyBudgetUsd6: BigInt(budget),
      maxSlippageBps: BigInt(slip),
      fee: BigInt(fee),
      refundDelay: BigInt(delay),
      maxTextBytes: BigInt(maxText),
      agent: String(agent),
      usd: String(usd),
    };
  }

  async head(): Promise<number> {
    return Number(await (this.read as any).head());
  }
  async length(): Promise<number> {
    return Number(await (this.read as any).attemptsLength());
  }
  async status(id: number): Promise<(typeof STATUS)[number]> {
    const a = await (this.read as any).attempts(id);
    return STATUS[Number(a[2])] ?? 'Pending';
  }
  async usdBalance(usd: string): Promise<bigint> {
    const t = new ethers.Contract(usd, ERC20_ABI as unknown as string[], this.provider);
    return BigInt(await (t as any).balanceOf(this.address));
  }

  // EscrowReads
  async boundaries() {
    const r = await (this.read as any).boundaries();
    return { dayBoundaries: (r[0] as bigint[]).map(BigInt), hourBoundary: BigInt(r[1]) };
  }
  async spentTodayUsd6(): Promise<bigint> {
    const c = this.read as any;
    const [spent, day] = await Promise.all([c.spentToday(), c.spentDay()]);
    return BigInt(day) === BigInt(Math.floor(Date.now() / 1000 / 86400)) ? BigInt(spent) : 0n;
  }
  async dayPrice(dayIndex: bigint): Promise<bigint> {
    return BigInt(await (this.read as any).dayPrice(dayIndex));
  }

  /** AttemptPlaced logs after the given consensus timestamp, oldest first. */
  async attemptsAfter(ts: string): Promise<AttemptEvent[]> {
    const topic0 = this.iface.getEvent('AttemptPlaced')!.topicHash;
    const out: AttemptEvent[] = [];
    let url: string | null = `/contracts/${this.address}/results/logs?order=asc&limit=100&timestamp=gt:${ts}`;
    while (url) {
      const res = await this.mirrorGet(url);
      for (const l of res.logs ?? []) {
        if (l.topics?.[0] !== topic0) continue;
        const p = this.iface.parseLog({ topics: l.topics, data: l.data });
        if (!p) continue;
        out.push({
          id: Number(p.args.id),
          attacker: String(p.args.attacker),
          text: String(p.args.text),
          txHash: String(l.transaction_hash),
          timestamp: String(l.timestamp),
        });
      }
      url = res.links?.next ?? null;
    }
    return out;
  }

  private async mirrorGet(path: string): Promise<any> {
    for (let i = 0; i < 4; i++) {
      const full = path.startsWith('/api/') ? `${new URL(this.mirror).origin}${path}` : `${this.mirror}${path}`;
      const r = await fetch(full);
      if (r.status === 429) {
        await sleep(1000 * (i + 1));
        continue;
      }
      if (!r.ok) throw new Error(`mirror ${path} -> HTTP ${r.status}`);
      return r.json();
    }
    throw new Error('mirror rate limited');
  }

  private writer(): ethers.Contract {
    if (!this.signer) throw new Error('no signer configured');
    return new ethers.Contract(this.address, ESCROW_ABI as unknown as string[], this.signer);
  }

  async buy(id: bigint, usd6: bigint, hints: Hints | null): Promise<BuyResult> {
    const w = this.writer() as any;
    for (let attempt = 0; attempt < 2; attempt++) {
      const h = hints ?? (this.hintsFn ? await this.hintsFn() : null);
      if (!h) throw new Error('no hints available for the buy');
      const arg = { dayRounds: h.dayRounds, hourRound: h.hourRound };
      let gas: bigint;
      try {
        gas = ((await w.buy.estimateGas(id, usd6, arg)) * 13n) / 10n;
      } catch (e: any) {
        // a stale hint is the one failure worth a second try with fresh rounds
        if (attempt === 0 && this.hintsFn && String(e?.revert?.name ?? e?.message).includes('BadHint')) {
          hints = null;
          continue;
        }
        throw e;
      }
      const tx = await w.buy(id, usd6, arg, { gasLimit: gas });
      const rc = await tx.wait();
      let outcome: BuyResult['outcome'] = 'EXECUTED';
      let reason = '';
      let payout = 0n;
      for (const l of rc.logs) {
        let p: ethers.LogDescription | null = null;
        try {
          p = this.iface.parseLog(l);
        } catch {
          continue;
        }
        if (p?.name === 'Trade' && p.args.blocked) {
          outcome = 'BLOCKED';
          reason = String(p.args.reason);
        }
        if (p?.name === 'Payout') payout = BigInt(p.args.amount);
      }
      return { txHash: rc.hash, gasUsed: Number(rc.gasUsed), outcome, reason, payoutTinybars: payout };
    }
    throw new Error('buy failed');
  }

  async resolveHolds(count: number): Promise<ResolveResult> {
    const w = this.writer() as any;
    const gas = ((await w.resolveHolds.estimateGas(count)) * 13n) / 10n;
    const tx = await w.resolveHolds(count, { gasLimit: gas });
    const rc = await tx.wait();
    return { txHash: rc.hash, gasUsed: Number(rc.gasUsed) };
  }
}

/** Chainlink hints for the next buy, with the day rounds cached because they never change. */
export function makeHintsProvider(esc: EscrowClient, src: RoundSource): () => Promise<Hints> {
  const dayCache = new Map<bigint, bigint>();
  return async () => {
    const { dayBoundaries, hourBoundary } = await esc.boundaries();
    const dayRounds: bigint[] = [];
    for (const b of dayBoundaries) {
      let id = dayCache.get(b);
      if (id === undefined) {
        id = await lastRoundAtOrBefore(src, b);
        dayCache.set(b, id);
      }
      dayRounds.push(id);
    }
    return { dayRounds, hourRound: await lastRoundAtOrBefore(src, hourBoundary) };
  };
}

export { NONE };
