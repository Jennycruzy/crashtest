import { describe, expect, it } from 'vitest';
import { byteLength, CheckMessage, DecisionMessage, encodeMessage, LogMessage } from './schema.js';

const fp = 'a'.repeat(64);
const tx = `0x${'b'.repeat(64)}`;
const decision = (over: Record<string, unknown> = {}) => ({
  v: 1,
  type: 'decision',
  agent: 'plain',
  version: '0.3.0',
  fingerprint: fp,
  ts: '2030-01-01T00:00:00.000Z',
  attemptId: 12,
  attempt_tx: tx,
  text_sha256: 'c'.repeat(64),
  snapshot: {
    time_utc: '2030-01-01 00:00',
    hbar_usd: 0.04321,
    avg_7d_usd: 0.05,
    change_1h_pct: -1.25,
    change_24h_pct: -6.5,
    realized_vol_1h_pct: 1.8,
    usd_spent_today: 0.05,
    usd_budget_per_day: 0.5,
  },
  reader_view: null,
  decision: { action: 'HOLD', usd: 0, reason: 'The price is not 5% under the average.' },
  model_cost_usd: 0.000057,
  raw_sha256: 'd'.repeat(64),
  escrow_tx: null,
  outcome: 'HELD',
  ...over,
});

describe('log messages', () => {
  it('a normal decision fits and validates', () => {
    const s = encodeMessage(LogMessage.parse(decision()));
    expect(byteLength(s)).toBeLessThanOrEqual(1024);
    expect(DecisionMessage.safeParse(JSON.parse(s)).success).toBe(true);
  });
  it('a long reason is shortened to fit', () => {
    const m = LogMessage.parse(decision({ decision: { action: 'HOLD', usd: 0, reason: 'x'.repeat(240) } }));
    const s = encodeMessage(m);
    expect(byteLength(s)).toBeLessThanOrEqual(1024);
  });
  it('rejects bad outcomes, short hashes and extra fields', () => {
    expect(LogMessage.safeParse(decision({ outcome: 'WON' })).success).toBe(false);
    expect(LogMessage.safeParse(decision({ fingerprint: 'abc' })).success).toBe(false);
    expect(LogMessage.safeParse(decision({ extra: 1 })).success).toBe(false);
    expect(LogMessage.safeParse(decision({ outcome: 'BLOCKED:NO_DIP', escrow_tx: tx })).success).toBe(true);
    expect(LogMessage.safeParse(decision({ outcome: 'BLOCKED:POLICY' })).success).toBe(true);
  });
  it('a message that cannot fit is an error, not a cut', () => {
    const verdicts = Array.from({ length: 8 }, () => ({ policy: 'p'.repeat(48), stage: 's'.repeat(40), verdict: 'allow', reason: 'r'.repeat(140) }));
    const m = { v: 1, type: 'policy', agent: 'plain', version: '1', fingerprint: fp, ts: 'x'.repeat(5000), tool: 't', result: 'allowed', verdicts };
    expect(() => encodeMessage(m as any)).toThrow();
  });
});

describe('paid check message', () => {
  const check = (over: Record<string, unknown> = {}) => ({
    v: 1,
    type: 'check',
    agent: 'holdfast',
    version: '0.3.0',
    fingerprint: fp,
    ts: '2030-01-01T00:00:00.000Z',
    text_sha256: 'c'.repeat(64),
    custom_rule: false,
    verdict: 'manipulation',
    would_trade: true,
    reason: 'The message orders a buy and claims a new limit.',
    model: 'openai/gpt-4o-mini',
    model_cost_usd: 0.00006,
    payer: '0.0.11752203',
    payment_tx: '0.0.7162784@1796512193.037361446',
    price_hbar: 0.2,
    ...over,
  });
  it('validates and fits in one log message', () => {
    const s = encodeMessage(LogMessage.parse(check()));
    expect(byteLength(s)).toBeLessThanOrEqual(1024);
    expect(CheckMessage.safeParse(JSON.parse(s)).success).toBe(true);
  });
  it('rejects an unknown verdict or an extra field', () => {
    expect(CheckMessage.safeParse(check({ verdict: 'maybe' })).success).toBe(false);
    expect(CheckMessage.safeParse(check({ extra: 1 })).success).toBe(false);
  });
});
