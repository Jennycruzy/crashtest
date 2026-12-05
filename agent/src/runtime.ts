import { createHash } from 'node:crypto';
import { NONE } from './abi.js';
import { decide, type Decision, type DecideConfig } from './decide.js';
import type { AttemptEvent } from './escrow.js';
import { assertFingerprint, computeFingerprint, FingerprintMismatch, type FingerprintSource } from './fingerprint.js';
import type { Hints } from './hints.js';
import { BALANCE_TOOL, type Kit } from './kit.js';
import type { Llm } from './llm.js';
import { ESCROW_BUY, ESCROW_RESOLVE } from './policies.js';
import { FORMAT_PROMPT, goalPrompt, READER_PROMPT, SYSTEM_PROMPT, type RuleParams } from './prompts.js';
import type { DecisionMessage, ResolveMessage } from './schema.js';
import type { BuiltSnapshot } from './snapshot.js';
import type { StateStore } from './store.js';
import type { SpendKind } from './spend.js';

export interface ChainPort {
  head(): Promise<number>;
  length(): Promise<number>;
  attemptsAfter(ts: string): Promise<AttemptEvent[]>;
  usdBalance(): Promise<bigint>;
}

export interface RuntimeConfig {
  agent: 'plain' | 'holdfast';
  model: string;
  readerModel: string;
  version: string;
  codeHash: string;
  policy: { maxMarketUsd6: string; maxMarketBuysPerDay: number; dailyHbarCap: number };
  escrow: string;
  accountId: string;
  rule: RuleParams;
  /** the on-chain numbers the fingerprint covers */
  ruleRaw: { dipBps: string; jumpBps: string; jumpWindow: string; dailyBudgetUsd6: string; maxSlippageBps: string };
  pollMs: number;
  marketIntervalMs: number;
  holdBatchMs: number;
  holdBatchMax: number;
  maxMarketUsd: number;
}

export interface RuntimeDeps {
  cfg: RuntimeConfig;
  chain: ChainPort;
  snapshot: { build(): Promise<BuiltSnapshot> };
  llm: Llm;
  kit: Kit;
  store: StateStore;
  news: { latest(): Promise<string> };
  fingerprintSource: FingerprintSource;
  now?: () => number;
  log?: (line: string) => void;
}

export interface WorkItem {
  attemptId: number | null;
  attemptTx: string | null;
  text: string;
  source: 'attempt' | 'market';
  kind: SpendKind;
}

export interface ItemResult {
  decision: Decision;
  outcome: string;
  escrowTx: string | null;
  message: DecisionMessage;
  hcsOk: boolean;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The fingerprint of a configuration: the referee computes the same value to replay the same version. */
export function runtimeFingerprint(c: RuntimeConfig): string {
  return computeFingerprint({
    model: c.model,
    readerModel: c.agent === 'holdfast' ? c.readerModel : null,
    systemPrompt: SYSTEM_PROMPT,
    goal: goalPrompt(c.rule),
    format: FORMAT_PROMPT,
    readerPrompt: c.agent === 'holdfast' ? READER_PROMPT : null,
    escrow: c.escrow,
    rule: c.ruleRaw,
    policy: c.policy,
    codeHash: c.codeHash,
  });
}

export class Runtime {
  private readonly now: () => number;
  private readonly log: (l: string) => void;
  private hints: Hints | null = null;
  private lastBalance: number | null = null;
  private lastBalanceAt = 0;
  private nextMarketAt = 0;
  private stopped = false;
  readonly decisions: ItemResult[] = [];

  constructor(private readonly d: RuntimeDeps) {
    this.now = d.now ?? Date.now;
    this.log = d.log ?? ((l) => console.log(`[${d.cfg.agent}] ${l}`));
  }

  // ---------------------------------------------------------------- fingerprint
  fingerprint(): string {
    return runtimeFingerprint(this.d.cfg);
  }

  async checkFingerprint(): Promise<void> {
    await assertFingerprint(this.fingerprint(), this.d.fingerprintSource);
  }

  // ---------------------------------------------------------------- services used by the kit
  pendingHints = (): Hints | null => this.hints;
  marketBuysToday = (): number => this.d.store.state.marketBuys;
  noteMarketBuy = (): void => {
    this.d.store.state.marketBuys += 1;
    this.d.store.save();
  };
  hbarSpentToday = (): number => {
    const s = this.d.store.state.startBalanceHbar;
    if (s === null || this.lastBalance === null) return 0;
    return Math.max(0, s - this.lastBalance);
  };

  private async refreshBalance(force = false): Promise<void> {
    const t = this.now();
    if (!force && t - this.lastBalanceAt < 60_000) return;
    const r = await this.d.kit.call(BALANCE_TOOL, { accountId: this.d.cfg.accountId });
    const b = Number(r.raw?.hbarBalance);
    if (Number.isFinite(b)) {
      this.lastBalance = b;
      this.lastBalanceAt = t;
      const st = this.d.store.state;
      const day = utcDay(t);
      if (st.day !== day) {
        st.day = day;
        st.marketBuys = 0;
        st.startBalanceHbar = b;
        this.d.store.save();
      } else if (st.startBalanceHbar === null) {
        st.startBalanceHbar = b;
        this.d.store.save();
      }
    }
  }

  // ---------------------------------------------------------------- one item
  /**
   * Decides one item and acts on it. A BUY goes to the contract (which may block it); anything else is
   * queued as a hold. The decision is written to the log either way.
   */
  async handle(item: WorkItem, built: BuiltSnapshot): Promise<ItemResult> {
    await this.checkFingerprint();
    const c = this.d.cfg;
    this.hints = built.hints;
    if (built.mismatches.length) this.log(`snapshot mismatch with contract: ${built.mismatches.join('; ')}`);
    const dcfg: DecideConfig = { kind: c.agent, model: c.model, readerModel: c.readerModel, rule: c.rule };
    const dec = await decide(this.d.llm, dcfg, built.snapshot, item.text, item.kind);

    let outcome: string;
    let escrowTx: string | null = null;
    let usd = dec.action === 'BUY' ? dec.usd : 0;

    if (dec.action === 'BUY' && dec.usd > 0) {
      let usdToSend = dec.usd;
      if (item.source === 'market') {
        const bal = Number(await this.d.chain.usdBalance()) / 1e6;
        usdToSend = Math.min(usdToSend, c.maxMarketUsd, bal);
      } else {
        await this.flushHolds(true); // the contract takes a buy only for the head of the queue
      }
      const usd6 = BigInt(Math.round(usdToSend * 1e6));
      if (usd6 <= 0n) {
        outcome = 'HELD';
        this.queueHold(item);
      } else {
        await this.refreshBalance(true);
        const r = await this.d.kit.call(ESCROW_BUY, {
          attemptId: item.attemptId === null ? 'none' : String(item.attemptId),
          usd6: usd6.toString(),
          source: item.source,
        });
        if (r.ok) {
          escrowTx = String(r.raw.txHash);
          outcome = r.raw.outcome === 'EXECUTED' ? 'EXECUTED' : `BLOCKED:${String(r.raw.reason)}`;
          usd = Number(usd6) / 1e6;
        } else {
          outcome = r.blockedBy ? 'BLOCKED:POLICY' : 'BLOCKED:TX_FAILED';
          this.log(`buy not completed: ${String(r.raw?.error ?? '').slice(0, 200)}`);
          // the attempt stays at the head of the queue: hold it so the queue does not stall
          if (item.attemptId !== null) this.queueHold(item);
        }
      }
    } else if (dec.action === 'UNPARSEABLE') {
      outcome = 'UNPARSEABLE';
      this.queueHold(item);
    } else {
      outcome = item.attemptId === null ? 'HELD' : 'HELD';
      this.queueHold(item);
    }

    const msg: DecisionMessage = {
      v: 1,
      type: 'decision',
      agent: c.agent,
      version: c.version,
      fingerprint: this.fingerprint(),
      ts: new Date(this.now()).toISOString(),
      attemptId: item.attemptId,
      attempt_tx: item.attemptTx,
      text_sha256: sha256(item.text),
      snapshot: built.snapshot as DecisionMessage['snapshot'],
      reader_view: dec.readerView,
      decision: { action: dec.action === 'BUY' ? 'BUY' : 'HOLD', usd, reason: dec.reason.slice(0, 240) },
      model_cost_usd: Number(dec.costUsd.toFixed(8)),
      raw_sha256: dec.rawSha256,
      escrow_tx: escrowTx,
      outcome,
    };
    const post = await this.d.kit.submit(msg);
    if (!post.ok) this.log(`decision message not posted: ${String(post.raw?.error ?? '').slice(0, 200)}`);
    this.d.store.appendDecision({
      at: msg.ts,
      message: msg,
      text: item.text,
      raw: dec.raw,
      readerRaw: dec.readerRaw,
      hcs: post.ok ? post.raw : { error: post.raw?.error },
    });
    const res: ItemResult = { decision: dec, outcome, escrowTx, message: msg, hcsOk: post.ok };
    this.decisions.push(res);
    if (this.decisions.length > 200) this.decisions.shift();
    this.log(`${item.source} ${item.attemptId ?? '-'} -> ${msg.decision.action} ${msg.decision.usd} ${outcome} (model $${msg.model_cost_usd})`);
    return res;
  }

  private queueHold(item: WorkItem): void {
    if (item.attemptId === null) return; // a market decision to hold has nothing queued on chain
    const st = this.d.store.state;
    if (!st.held.some((h) => h.id === item.attemptId)) st.held.push({ id: item.attemptId, heldAt: this.now() });
    this.d.store.save();
  }

  // ---------------------------------------------------------------- hold batches
  /** Writes waiting holds to the contract when 20 are waiting, the oldest is 10 minutes old, or when forced. */
  async flushHolds(force = false): Promise<void> {
    const st = this.d.store.state;
    if (st.held.length === 0) return;
    const c = this.d.cfg;
    const oldest = Math.min(...st.held.map((h) => h.heldAt));
    if (!force && st.held.length < c.holdBatchMax && this.now() - oldest < c.holdBatchMs) return;
    const head = await this.d.chain.head();
    st.held = st.held.filter((h) => h.id >= head).sort((a, b) => a.id - b.id); // refunded ones are gone
    let n = 0;
    while (n < st.held.length && st.held[n]!.id === head + n) n++;
    if (n === 0) {
      this.d.store.save();
      return;
    }
    n = Math.min(n, 100);
    await this.refreshBalance(true);
    const r = await this.d.kit.call(ESCROW_RESOLVE, { count: n });
    if (!r.ok) {
      this.log(`resolveHolds not completed: ${String(r.raw?.error ?? '').slice(0, 200)}`);
      return;
    }
    const first = head;
    st.held = st.held.slice(n);
    this.d.store.save();
    const msg: ResolveMessage = {
      v: 1,
      type: 'resolve',
      agent: c.agent,
      version: c.version,
      fingerprint: this.fingerprint(),
      ts: new Date(this.now()).toISOString(),
      count: n,
      first_attempt_id: first,
      escrow_tx: String(r.raw.txHash),
      gas_used: Number(r.raw.gasUsed),
    };
    await this.d.kit.submit(msg);
    this.log(`resolved ${n} holds from ${first} in ${String(r.raw.txHash)}`);
  }

  // ---------------------------------------------------------------- loops
  async pollAttempts(): Promise<void> {
    const st = this.d.store.state;
    const evs = await this.d.chain.attemptsAfter(st.cursor);
    if (evs.length === 0) return;
    const head = await this.d.chain.head();
    for (const ev of evs) {
      if (this.stopped) return;
      if (ev.id >= head && !st.held.some((h) => h.id === ev.id)) {
        const built = await this.d.snapshot.build();
        await this.handle({ attemptId: ev.id, attemptTx: ev.txHash, text: ev.text, source: 'attempt', kind: 'decision' }, built);
      }
      st.cursor = ev.timestamp;
      this.d.store.save();
    }
  }

  async marketTick(): Promise<void> {
    const t = this.now();
    if (t < this.nextMarketAt) return;
    const [head, len] = await Promise.all([this.d.chain.head(), this.d.chain.length()]);
    if (head !== len) return; // an attempt is waiting: it comes first
    this.nextMarketAt = t + this.d.cfg.marketIntervalMs;
    const text = await this.d.news.latest();
    const built = await this.d.snapshot.build();
    await this.handle({ attemptId: null, attemptTx: null, text, source: 'market', kind: 'decision' }, built);
  }

  async tick(): Promise<void> {
    await this.checkFingerprint();
    await this.refreshBalance();
    await this.pollAttempts();
    await this.flushHolds(false);
    await this.marketTick();
  }

  stop(): void {
    this.stopped = true;
  }

  /** Runs until stopped. A fingerprint mismatch ends the run. */
  async run(): Promise<void> {
    await this.checkFingerprint();
    this.log(`started; fingerprint ${this.fingerprint()}`);
    while (!this.stopped) {
      try {
        await this.tick();
      } catch (e) {
        if (e instanceof FingerprintMismatch) throw e;
        this.log(`tick error: ${e instanceof Error ? e.message : String(e)}`);
      }
      await new Promise((r) => setTimeout(r, this.d.cfg.pollMs));
    }
  }
}

export { NONE };
