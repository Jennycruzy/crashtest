import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PaidNews, signalText } from './paidnews.js';

const mk = (buy: (maxUsd: number) => Promise<{ body: string; tx: string; usd: number }>, over: Partial<ConstructorParameters<typeof PaidNews>[0]> = {}) => {
  let t = 1_000_000;
  const bought: string[] = [];
  const free = { calls: 0, latest: async () => (free.calls++, 'free headline') };
  const n = new PaidNews({ buy, fallback: free, statePath: join(mkdtempSync(join(tmpdir(), 'pn-')), 's.json'), now: () => t, onPurchase: (p) => void bought.push(p.tx), ...over });
  return { n, bought, free, advance: (ms: number) => (t += ms) };
};

describe('paid news', () => {
  it('flattens a json answer into one short line', () => {
    expect(signalText('{"asset":"HBAR","sentiment":{"label":"bullish","score":0.4}}')).toBe('asset=HBAR; sentiment.label=bullish; sentiment.score=0.4');
  });
  it('leaves out receipts and hashes', () => {
    expect(signalText('{"receiptId":"abc","stance":"neutral","headlines":[{"headlineHash":"0x1","title":"t"}]}')).toBe('stance=neutral; headlines.0.title=t');
  });
  it('buys once per interval and logs the purchase', async () => {
    const m = mk(async () => ({ body: '{"s":"bullish"}', tx: '0.0.1@1.2', usd: 0.003 }));
    expect(await m.n.latest()).toBe('s=bullish');
    expect(await m.n.latest()).toBe('s=bullish');
    expect(m.bought).toEqual(['0.0.1@1.2']);
    m.advance(15 * 60_000 + 1);
    await m.n.latest();
    expect(m.bought.length).toBe(2);
  });
  it('falls back to the free feed when the purchase fails', async () => {
    const m = mk(async () => {
      throw new Error('seller down');
    });
    expect(await m.n.latest()).toBe('free headline');
    expect(await m.n.latest()).toBe('free headline');
    expect(m.bought.length).toBe(0);
  });
  it('stops buying at the daily cap', async () => {
    let asked = 0;
    const m = mk(async (max) => {
      asked++;
      if (max < 0.003) throw new Error('over cap');
      return { body: 'x', tx: 'a', usd: 0.003 };
    }, { dailyCapUsd: 0.005 });
    await m.n.latest();
    m.advance(16 * 60_000);
    expect(await m.n.latest()).toBe('free headline');
    expect(m.bought.length).toBe(1);
    expect(asked).toBe(2);
  });
});
