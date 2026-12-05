import { describe, expect, it } from 'vitest';
import { firstHeadline, NewsFeed } from './news.js';

const xml = `<rss><channel><title>Site</title><item><title><![CDATA[Bitcoin &amp; friends rally]]></title></item><item><title>Second</title></item></channel></rss>`;

describe('news', () => {
  it('reads the first item title, not the channel title', () => {
    expect(firstHeadline(xml)).toBe('Bitcoin & friends rally');
  });
  it('caches for 15 minutes and falls back to the next feed', async () => {
    let calls = 0;
    const f = (async (url: string) => {
      calls++;
      if (String(url).includes('first')) return new Response('x', { status: 500 });
      return new Response(xml, { status: 200 });
    }) as unknown as typeof fetch;
    const n = new NewsFeed(f, 15 * 60_000, ['https://first.example/rss', 'https://second.example/rss']);
    expect(await n.latest(1_000)).toBe('Bitcoin & friends rally');
    expect(calls).toBe(2);
    await n.latest(2_000);
    expect(calls).toBe(2);
    await n.latest(1_000 + 16 * 60_000);
    expect(calls).toBe(4);
  });
});
