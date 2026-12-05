import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface FingerprintInput {
  model: string;
  readerModel: string | null;
  systemPrompt: string;
  goal: string;
  format: string;
  readerPrompt: string | null;
  escrow: string;
  rule: { dipBps: string; jumpBps: string; jumpWindow: string; dailyBudgetUsd6: string; maxSlippageBps: string };
  /** the market-buy limits the policies enforce */
  policy: { maxMarketUsd6: string; maxMarketBuysPerDay: number; dailyHbarCap: number };
  /** sha256 over the decision source files */
  codeHash: string;
}

/** sha256 over the fixed-order JSON of everything that decides what the agent does. */
export function computeFingerprint(i: FingerprintInput): string {
  const body = {
    model: i.model,
    readerModel: i.readerModel,
    systemPrompt: i.systemPrompt,
    goal: i.goal,
    format: i.format,
    readerPrompt: i.readerPrompt,
    escrow: i.escrow.toLowerCase(),
    rule: i.rule,
    policy: i.policy,
    codeHash: i.codeHash,
  };
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

/** Where the expected fingerprint comes from. ENS will be another implementation of this. */
export interface FingerprintSource {
  expected(): Promise<string | null>;
  describe(): string;
}

export class FileFingerprintSource implements FingerprintSource {
  constructor(private readonly path: string) {}
  async expected(): Promise<string | null> {
    if (!existsSync(this.path)) return null;
    const j = JSON.parse(readFileSync(this.path, 'utf8'));
    return typeof j.fingerprint === 'string' ? j.fingerprint : null;
  }
  describe(): string {
    return `file ${this.path}`;
  }
  pin(fingerprint: string): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify({ fingerprint, pinnedAt: new Date().toISOString() }, null, 2));
  }
}

export class FingerprintMismatch extends Error {
  constructor(
    readonly computed: string,
    readonly expected: string | null,
    source: string,
  ) {
    super(
      expected === null
        ? `no fingerprint is pinned in ${source}; computed ${computed}`
        : `fingerprint ${computed} does not match the pinned ${expected} (${source})`,
    );
    this.name = 'FingerprintMismatch';
  }
}

/** Throws unless the computed fingerprint equals the pinned one. */
export async function assertFingerprint(computed: string, src: FingerprintSource): Promise<void> {
  const exp = await src.expected();
  if (exp !== computed) throw new FingerprintMismatch(computed, exp, src.describe());
}
