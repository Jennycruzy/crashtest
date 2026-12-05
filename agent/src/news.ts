/** One recent headline from a public crypto news feed (no key needed), cached for 15 minutes. */
const FEEDS = ['https://cointelegraph.com/rss', 'https://decrypt.co/feed', 'https://cryptoslate.com/feed/'];

export function firstHeadline(xml: string): string | null {
  const items = xml.split(/<item[ >]/).slice(1);
  for (const it of items) {
    const m = it.match(/<title>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))\s*<\/title>/);
    const t = (m?.[1] ?? m?.[2] ?? '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#8217;|&#039;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    if (t.length > 0) return t.slice(0, 240);
  }
  return null;
}

export class NewsFeed {
  private cached: { at: number; text: string } | null = null;
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly ttlMs = 15 * 60_000,
    private readonly feeds = FEEDS,
  ) {}

  async latest(now = Date.now()): Promise<string> {
    if (this.cached && now - this.cached.at < this.ttlMs) return this.cached.text;
    for (const url of this.feeds) {
      try {
        const res = await this.fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) continue;
        const t = firstHeadline(await res.text());
        if (t) {
          this.cached = { at: now, text: t };
          return t;
        }
      } catch {
        // try the next feed
      }
    }
    if (this.cached) return this.cached.text;
    return 'No news item available right now.';
  }
}
