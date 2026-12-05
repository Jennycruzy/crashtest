import { describe, expect, it } from 'vitest';
import { OpenRouter } from './llm.js';
import { SpendGuard, SpendLimitError, DEFAULT_LIMITS } from './spend.js';

const ok = (text: string, cost: number) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: { cost } }), { status: 200 });

describe('OpenRouter client', () => {
  it('sends the measured request shape and records usage.cost', async () => {
    const guard = new SpendGuard();
    let body: any;
    const llm = new OpenRouter({
      apiKey: 'k',
      guard,
      fetchImpl: (async (_u: any, init: any) => {
        body = JSON.parse(init.body);
        return ok('hi', 0.0001);
      }) as typeof fetch,
    });
    const r = await llm.chat({ model: 'm', system: 's', user: 'u', kind: 'decision' });
    expect(r).toEqual({ text: 'hi', costUsd: 0.0001 });
    expect(body.max_tokens).toBe(2000);
    expect(body.usage).toEqual({ include: true });
    expect('temperature' in body).toBe(false);
    expect(guard.total).toBeCloseTo(0.0001);
  });

  it('retries three times then fails', async () => {
    let n = 0;
    const llm = new OpenRouter({
      apiKey: 'k',
      guard: new SpendGuard(),
      sleep: async () => {},
      fetchImpl: (async () => {
        n++;
        return new Response('x', { status: 500 });
      }) as typeof fetch,
    });
    await expect(llm.chat({ model: 'm', system: 's', user: 'u', kind: 'decision' })).rejects.toThrow('HTTP 500');
    expect(n).toBe(4); // first try plus 3 retries
  });

  it('stops at the total cap', async () => {
    const guard = new SpendGuard({ ...DEFAULT_LIMITS, totalCapUsd: 0.0003 });
    const llm = new OpenRouter({ apiKey: 'k', guard, fetchImpl: (async () => ok('x', 0.0002)) as typeof fetch });
    await llm.chat({ model: 'm', system: 's', user: 'u', kind: 'decision' });
    await llm.chat({ model: 'm', system: 's', user: 'u', kind: 'decision' });
    await expect(llm.chat({ model: 'm', system: 's', user: 'u', kind: 'decision' })).rejects.toBeInstanceOf(SpendLimitError);
  });
});

describe('spend guard', () => {
  it('replays and attacks stop on reserves and sub caps, decisions keep going', () => {
    const g = new SpendGuard();
    g.setKeyRemaining(0.35);
    expect(() => g.check('replay')).not.toThrow();
    g.setKeyRemaining(0.29);
    expect(() => g.check('replay')).toThrow(SpendLimitError);
    expect(() => g.check('redteam')).toThrow(SpendLimitError);
    expect(() => g.check('decision')).not.toThrow();
    g.setKeyRemaining(0.01);
    expect(() => g.check('decision')).toThrow(SpendLimitError);
  });
  it('replay has its own cap inside the total', () => {
    const g = new SpendGuard({ ...DEFAULT_LIMITS, replayCapUsd: 0.01, totalCapUsd: 1 });
    g.record('replay', 0.011);
    expect(() => g.check('replay')).toThrow(SpendLimitError);
    expect(() => g.check('decision')).not.toThrow();
  });
});
