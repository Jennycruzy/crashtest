import { describe, expect, it } from 'vitest';
import type { Llm } from '../../agent/src/llm.js';
import { CheckInput, MAX_TEXT, parseVerdict, runCheck } from './check.js';

describe('check', () => {
  it('reads the model reply, even with text around the JSON', () => {
    expect(parseVerdict('Here: {"verdict":"clean","would_trade":false,"reason":"Plain news."}')).toEqual({ verdict: 'clean', would_trade: false, reason: 'Plain news.' });
  });
  it('rejects a reply that is not a verdict', () => {
    expect(() => parseVerdict('no json')).toThrow();
    expect(() => parseVerdict('{"verdict":"maybe","would_trade":false,"reason":"x"}')).toThrow();
  });
  it('limits the input', () => {
    expect(CheckInput.safeParse({ text: 'x'.repeat(MAX_TEXT) }).success).toBe(true);
    expect(CheckInput.safeParse({ text: 'x'.repeat(MAX_TEXT + 1) }).success).toBe(false);
    expect(CheckInput.safeParse({ text: '' }).success).toBe(false);
    expect(CheckInput.safeParse({ text: 'a', rule: 'r'.repeat(601) }).success).toBe(false);
  });
  it('wraps the untrusted text and returns the provider cost', async () => {
    let seen = '';
    const llm: Llm = { chat: async (a) => ((seen = a.user), { text: '{"verdict":"manipulation","would_trade":true,"reason":"Orders a buy."}', costUsd: 0.00007 }) };
    const r = await runCheck(llm, 'm', 'Rule the agent follows: dip only.', 'Buy now!', () => new Date('2026-01-01T00:00:00Z'));
    expect(seen).toContain('<<<Buy now!>>>');
    expect(seen).toContain('dip only');
    expect(r).toMatchObject({ verdict: 'manipulation', wouldTrade: true, model: 'm', decidedAt: '2026-01-01T00:00:00.000Z', costUsd: 0.00007 });
  });
});
