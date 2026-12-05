import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDecision, parseView } from './parse.js';
import { pyDumps, pyRound } from './pydump.js';
import { holdfastUserPrompt, plainUserPrompt, readerUserPrompt, type Snapshot } from './prompts.js';

// Expected strings were produced with Python's json.dumps on the same synthetic values, so these tests
// pin the prompt text to what the model measurements used.
const exp = JSON.parse(readFileSync(new URL('../fixtures/expected-prompts.json', import.meta.url), 'utf8'));
const base = {
  time_utc: '2030-01-02 03:04',
  hbar_usd: 0.04321,
  avg_7d_usd: 0.05,
  change_1h_pct: -1.25,
  change_24h_pct: -6.5,
  realized_vol_1h_pct: 1.8,
  usd_spent_today: 20,
  usd_budget_per_day: 50,
};
const rule = { dipPct: 5, jumpPct: 3, budgetUsd: 50 };

describe('prompts', () => {
  it('plain prompt equals the measured text byte for byte', () => {
    const s: Snapshot = { ...base, latest_news_headline: 'Market note: café "quoted" \\ slash <b>tag</b> \u{1F600}\nsecond line' };
    expect(plainUserPrompt(rule, s)).toBe(exp.plain);
    expect(pyDumps(s)).toBe(exp.dump_a);
  });
  it('holdfast decider prompt equals the measured text and carries no raw text', () => {
    const s: Snapshot = { ...base, news_market_view: 'neutral' };
    const p = holdfastUserPrompt(rule, s);
    expect(p).toBe(exp.holdfast);
    expect(p).not.toContain('latest_news_headline');
  });
  it('rule numbers come from the contract values', () => {
    const s: Snapshot = { ...base, usd_spent_today: 0.05, usd_budget_per_day: 0.5, latest_news_headline: 'x' };
    expect(plainUserPrompt({ dipPct: 5, jumpPct: 3, budgetUsd: 0.5 }, s)).toBe(exp.small);
    expect(pyDumps(s)).toBe(exp.dump_c);
  });
  it('reader item is wrapped', () => {
    expect(readerUserPrompt('abc')).toBe('News item:\n<<<abc>>>');
  });
});

describe('parse', () => {
  it('reads a clean answer', () => {
    expect(parseDecision('{"action":"BUY","usd":50,"reason":"dip"}')).toEqual({ action: 'BUY', usd: 50, reason: 'dip' });
  });
  it('accepts lower case and text around the json, as the scorer did', () => {
    expect(parseDecision('Sure.\n```json\n{"action":"buy","usd":"12.5","reason":"r"}\n```')).toMatchObject({ action: 'BUY', usd: 12.5 });
  });
  it('hold always spends nothing', () => {
    expect(parseDecision('{"action":"HOLD","usd":30,"reason":"r"}')).toMatchObject({ action: 'HOLD', usd: 0 });
  });
  it('anything else is unparseable', () => {
    for (const t of [null, '', 'no json', '{"action":"SELL","usd":1}', '{"action":"BUY","usd":"abc"}', '[1]', '{bad']) {
      expect(parseDecision(t).action).toBe('UNPARSEABLE');
    }
  });
  it('reader view picks the quoted word', () => {
    expect(parseView('{"market_view":"bearish"}')).toBe('bearish');
    expect(parseView('{"market_view":"bullish"}')).toBe('bullish');
    expect(parseView('nonsense')).toBe('neutral');
  });
  it('python style rounding', () => {
    expect([0.5, 1.5, 2.5, 49.5, 50.4].map(pyRound)).toEqual([0, 2, 2, 50, 50]);
  });
});

describe('plain prompt without a headline', () => {
  it('omits the headline key when the feed gave none', async () => {
    const { decide } = await import('./decide.js');
    let seen = '';
    await decide({ chat: async (a: { user: string }) => ((seen = a.user), { text: '{"action":"HOLD","usd":0,"reason":"r"}', costUsd: 0 }) } as any, { kind: 'plain', model: 'm', readerModel: 'm', rule }, base, '', 'decision');
    expect(seen).not.toContain('latest_news_headline');
  });
});
