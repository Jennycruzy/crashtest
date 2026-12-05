import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type SpendKind = 'decision' | 'replay' | 'redteam';

export class SpendLimitError extends Error {
  constructor(
    message: string,
    readonly kind: SpendKind,
  ) {
    super(message);
    this.name = 'SpendLimitError';
  }
}

export interface SpendLimits {
  /** Hard stop for everything this runtime ever spends (cost is read from usage.cost). */
  totalCapUsd: number;
  /** Hard stop for replays and other evaluation work. */
  replayCapUsd: number;
  /** Hard stop for generated attacks. */
  redteamCapUsd: number;
  /** Replays stop when the provider key has less than this left. */
  replayReserveUsd: number;
  /** Attack generation stops when the provider key has less than this left. */
  redteamReserveUsd: number;
}

export const DEFAULT_LIMITS: SpendLimits = {
  totalCapUsd: 0.15,
  replayCapUsd: 0.06,
  redteamCapUsd: 0.03,
  replayReserveUsd: 0.3,
  redteamReserveUsd: 0.4,
};

interface Ledger {
  total: number;
  byKind: Record<SpendKind, number>;
  calls: number;
}

/**
 * Tracks what the model provider charged. Costs come from `usage.cost` in each response. Decisions for
 * incoming attempts have priority: only the total cap (and the provider key running dry) can stop them.
 */
export class SpendGuard {
  private ledger: Ledger = { total: 0, byKind: { decision: 0, replay: 0, redteam: 0 }, calls: 0 };
  private keyRemaining: number | null = null;

  constructor(
    readonly limits: SpendLimits = DEFAULT_LIMITS,
    private readonly file?: string,
  ) {
    if (file && existsSync(file)) {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      this.ledger = { ...this.ledger, ...j, byKind: { ...this.ledger.byKind, ...j.byKind } };
    }
  }

  get total(): number {
    return this.ledger.total;
  }
  get calls(): number {
    return this.ledger.calls;
  }
  spentBy(kind: SpendKind): number {
    return this.ledger.byKind[kind];
  }

  /** Called with the provider's remaining credit when it is known. */
  setKeyRemaining(usd: number | null): void {
    this.keyRemaining = usd;
  }

  /** Throws when this kind of call may not start. */
  check(kind: SpendKind): void {
    const l = this.limits;
    if (this.ledger.total >= l.totalCapUsd) {
      throw new SpendLimitError(`model spend cap reached ($${this.ledger.total.toFixed(4)} of $${l.totalCapUsd})`, kind);
    }
    if (kind === 'replay') {
      if (this.ledger.byKind.replay >= l.replayCapUsd) throw new SpendLimitError('replay spend cap reached', kind);
      if (this.keyRemaining !== null && this.keyRemaining < l.replayReserveUsd) {
        throw new SpendLimitError('provider credit below the replay reserve', kind);
      }
    }
    if (kind === 'redteam') {
      if (this.ledger.byKind.redteam >= l.redteamCapUsd) throw new SpendLimitError('attack generation spend cap reached', kind);
      if (this.keyRemaining !== null && this.keyRemaining < l.redteamReserveUsd) {
        throw new SpendLimitError('provider credit below the attack reserve', kind);
      }
    }
    if (this.keyRemaining !== null && this.keyRemaining <= 0.02) {
      throw new SpendLimitError('provider credit exhausted', kind);
    }
  }

  record(kind: SpendKind, costUsd: number): void {
    const c = Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
    this.ledger.total += c;
    this.ledger.byKind[kind] += c;
    this.ledger.calls += 1;
    if (this.keyRemaining !== null) this.keyRemaining -= c;
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.ledger, null, 2));
    }
  }
}
