import { describe, expect, it } from 'vitest';
import { RateLimiter } from './ours.js';
import { ruleWords } from './app.js';

describe('rate limiter', () => {
  it('allows max hits per window then recovers', () => {
    const r = new RateLimiter(2, 1000);
    expect(r.take('a', 0)).toBe(true);
    expect(r.take('a', 10)).toBe(true);
    expect(r.take('a', 20)).toBe(false);
    expect(r.take('b', 20)).toBe(true);
    expect(r.take('a', 1500)).toBe(true);
  });
});

describe('rule in words', () => {
  it('reads the rule numbers from the contract', () => {
    expect(ruleWords({ dipBps: 500, jumpBps: 300, jumpWindow: 3600, budgetUsd6: '500000', usdSymbol: 'USDC' })).toBe(
      'Buy HBAR only when the price is at least 5% below its 7-day average. Spend at most 0.5 USDC a day. Never buy right after a jump of more than 3% in the last 1 hour.',
    );
  });
});
