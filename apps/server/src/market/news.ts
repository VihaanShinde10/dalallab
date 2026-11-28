import { createHash } from 'node:crypto';
import type { NewsItem } from '@dl/shared';
import { TtlCache } from './provider.ts';

// News aggregation from publisher RSS feeds (headline + link + publisher
// summary — exactly what RSS is published for; we never copy article bodies).
//
//  - Market news: Economic Times and Mint market feeds.
//  - Stock news: Google News RSS search for the company name.
//
// Everything coming from a feed is untrusted: we strip markup, decode
// entities, cap lengths and only allow http(s) links, so a hostile feed can't
// inject script or `javascript:` URLs into the UI.

export const MARKET_FEEDS = [
  { source: 'Economic Times', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms' },
  { source: 'Mint', url: 'https://www.livemint.com/rss/markets' },
];
// Publishers that refuse identified (non-browser) clients are left out on
// purpose: we identify honestly instead of disguising as a browser.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', rupee: '₹' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Text content of an RSS field: unwrap CDATA, drop tags, decode, collapse whitespace. */
export function cleanText(raw: string | undefined, max = 400): string {
  if (!raw) return '';
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s); // entity-encoded markup becomes real markup...
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' '); // ...which is then removed
  s = decodeEntities(s); // double-encoded entities (&amp;amp;)
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function safeUrl(raw: string | undefined): string | null {
  const s = cleanText(raw, 2000);
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const tag = (block: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m?.[1];
};

/** Minimal, forgiving RSS 2.0 / Atom parser. */
export function parseFeed(xml: string, fallbackSource: string): NewsItem[] {
  const out: NewsItem[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks) {
    let title = cleanText(tag(b, 'title'), 300);
    let url = safeUrl(tag(b, 'link'));
    if (!url) {
      const href = /<link[^>]*href="([^"]+)"/i.exec(b)?.[1];
      url = safeUrl(href);
    }
    if (!title || !url) continue;
    let source = cleanText(tag(b, 'source'), 80) || fallbackSource;
    // Google News appends " - Publisher" to titles.
    if (source !== fallbackSource && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const dateRaw = cleanText(tag(b, 'pubDate') ?? tag(b, 'published') ?? tag(b, 'updated') ?? tag(b, 'dc:date'), 80);
    const t = Date.parse(dateRaw);
    const summary = fallbackSource === 'Google News' ? '' : cleanText(tag(b, 'description') ?? tag(b, 'summary'), 260);
    out.push({
      id: createHash('sha1').update(url).digest('hex').slice(0, 16),
      title,
      url,
      source,
      publishedAt: new Date(Number.isFinite(t) ? t : 0).toISOString(),
      ...(summary && summary !== title ? { summary } : {}),
    });
  }
  return out;
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9₹ ]/g, '').replace(/\s+/g, ' ').trim();

/** Merge feeds: drop duplicates (same link or same headline), newest first. */
export function mergeNews(lists: NewsItem[][], limit: number): NewsItem[] {
  const seen = new Set<string>();
  const merged: NewsItem[] = [];
  for (const item of lists.flat().sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))) {
    const k1 = item.url;
    const k2 = normTitle(item.title);
    if (seen.has(k1) || seen.has(k2)) {
      // keep symbol tags from duplicates
      const existing = merged.find((m) => m.url === k1 || normTitle(m.title) === k2);
      if (existing && item.symbols) existing.symbols = [...new Set([...(existing.symbols ?? []), ...item.symbols])];
      continue;
    }
    seen.add(k1);
    seen.add(k2);
    merged.push({ ...item, ...(item.symbols ? { symbols: [...item.symbols] } : {}) });
    if (merged.length >= limit) break;
  }
  return merged;
}

/** "Reliance Industries Limited" -> "Reliance Industries" for search queries. */
export function companyQueryName(name: string | undefined, symbol: string): string {
  const base = (name ?? '').replace(/\b(limited|ltd\.?|ltd)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
  return base.length >= 3 ? base : symbol;
}

// First words shared by many listed companies: on their own they don't
// identify a stock ("Tata" could be any of ~20 group companies).
const GENERIC_FIRST_WORDS = new Set([
  'tata', 'adani', 'bajaj', 'mahindra', 'state', 'bank', 'india', 'indian', 'bharat', 'hindustan', 'national', 'the',
  'birla', 'jsw', 'godrej', 'kotak', 'hdfc', 'icici', 'aditya', 'larsen', 'oil', 'power', 'life', 'general',
]);

/**
 * Does this headline really concern the company? Search engines return loose
 * matches, so we require the company name, the ticker (as a whole word), or a
 * distinctive first word of the name (e.g. "Infosys", "Reliance").
 */
export function isRelevant(title: string, symbol: string, name: string | undefined): boolean {
  const norm = (x: string) => x.toLowerCase().replace(/[-–\s]+/g, ' ');
  const t = norm(title);
  const clean = norm(companyQueryName(name, symbol));
  if (clean.length >= 3 && t.includes(clean)) return true;
  const sym = symbol.toUpperCase().replace(/[-&]/g, '\\$&');
  if (symbol.length >= 2 && new RegExp(`(^|[^A-Z0-9])${sym}([^A-Z0-9]|$)`).test(title)) return true;
  const first = clean.split(/[\s&.,-]+/)[0] ?? '';
  if (first.length >= 5 && !GENERIC_FIRST_WORDS.has(first) && new RegExp(`\\b${first}\\b`).test(t)) return true;
  // "Larsen & Toubro" is usually "L&T"
  if (clean === 'larsen & toubro' && /\bl&t\b/.test(t)) return true;
  return false;
}

/** Search results often include stock-quote pages; they aren't news. */
export function isQuotePage(title: string): boolean {
  return /(share|stock) price(\s*(today|live|chart|history))?\s*([-|:,]|$)|price,? news,? quote|quote\s*&\s*history|live (nse|bse)|\bshare price live\b/i.test(title);
}

/** Social networks and user-generated posts aren't news reporting. */
const NON_NEWS_SOURCES = /^(facebook|youtube|instagram|x|twitter|reddit|quora|linkedin|tradingview|telegram|medium|substack|pinterest)\b/i;
export function isNewsSource(source: string): boolean {
  return !NON_NEWS_SOURCES.test(source.trim());
}

export class NewsService {
  private cache = new TtlCache<NewsItem[]>(400);
  /** Circuit breaker for Google News: after a 429 we stop asking for a while. */
  private searchPausedUntil = 0;

  constructor(private fetchImpl: typeof fetch = fetch) {}

  get searchAvailable() {
    return Date.now() > this.searchPausedUntil;
  }

  private async fetchFeed(url: string, source: string): Promise<NewsItem[]> {
    const res = await this.fetchImpl(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; DalalLab/1.0; +https://dalallab.onrender.com)', accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${source} feed responded ${res.status}`);
    const text = await res.text();
    return parseFeed(text.slice(0, 2_000_000), source);
  }

  /** Market-wide headlines. One slow or failing publisher never blocks the others. */
  market(limit = 40): Promise<NewsItem[]> {
    return this.marketAll().then((all) => all.slice(0, limit));
  }

  private marketAll(): Promise<NewsItem[]> {
    const limit = 80;
    return this.cache.get('market', 5 * 60_000, async () => {
      const results = await Promise.allSettled(MARKET_FEEDS.map((f) => this.fetchFeed(f.url, f.source)));
      const lists = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      if (lists.length === 0) throw new Error('All market news feeds are unavailable');
      return mergeNews(lists, limit);
    });
  }

  /** Recent news about one company. */
  forStock(symbol: string, name: string | undefined, limit = 15): Promise<NewsItem[]> {
    const q = companyQueryName(name, symbol);
    return this.cache.get(`stock:${symbol}`, 15 * 60_000, async () => {
      if (!this.searchAvailable) throw new Error('Stock news search is rate-limited; retrying shortly');
      const query = `"${q}" (share OR shares OR stock OR NSE OR BSE) when:14d`;
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
      let items: NewsItem[];
      try {
        items = await this.fetchFeed(url, 'Google News');
      } catch (err) {
        if (/ 429$/.test((err as Error).message)) this.searchPausedUntil = Date.now() + 10 * 60_000;
        throw err;
      }
      const keep = (i: NewsItem) => isRelevant(i.title, symbol, name) && !isQuotePage(i.title) && isNewsSource(i.source);
      // Publisher market feeds are fresher than search; add any headline that names this company.
      const fromMarket = await this.market(60).catch(() => [] as NewsItem[]);
      const tagged = [...items, ...fromMarket].filter(keep).map((i) => ({ ...i, symbols: [symbol] }));
      return mergeNews([tagged], limit);
    });
  }

  /** Combined feed for many stocks (holdings + watchlist), with limited concurrency. */
  async forMany(stocks: { symbol: string; name?: string }[], limit = 60): Promise<NewsItem[]> {
    const lists: NewsItem[][] = [];
    const queue = [...stocks];
    const worker = async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        try {
          lists.push((await this.forStock(s.symbol, s.name, 8)).slice(0, 8));
        } catch {
          /* one stock failing shouldn't sink the feed */
        }
      }
    };
    // Two at a time: gentle on the upstream, still fast thanks to the 15-minute cache.
    await Promise.all(Array.from({ length: 2 }, worker));
    return mergeNews(lists, limit);
  }
}
