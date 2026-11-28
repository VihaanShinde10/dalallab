import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { cleanText, companyQueryName, isNewsSource, isQuotePage, isRelevant, decodeEntities, mergeNews, NewsService, parseFeed, safeUrl } from '../src/market/news.ts';
import { setup } from './helpers.ts';

const ET = `<?xml version="1.0"?><rss><channel><title>ET Markets</title>
<item><title><![CDATA[Nifty ends 1% lower; IT &amp; banks drag]]></title><link>https://economictimes.indiatimes.com/a.cms</link>
<pubDate>Sat, 28 Nov 2026 16:22:36 +0530</pubDate><description><![CDATA[<a href="x"><img src="y"/></a>Markets slipped as <b>IT stocks</b> fell.]]></description></item>
<item><title>Rupee &#8377; at 84.2 &#x2014; RBI watch</title><link>https://economictimes.indiatimes.com/b.cms</link><pubDate>Sat, 28 Nov 2026 12:00:00 +0530</pubDate></item>
</channel></rss>`;

const GOOGLE = `<rss><channel>
<item><title>Reliance Industries shares rise 2% - Mint</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Sat, 28 Nov 2026 07:00:43 GMT</pubDate><description>&lt;a href="https://x"&gt;junk&lt;/a&gt;</description><source url="https://www.livemint.com">Mint</source></item>
</channel></rss>`;

describe('feed parsing', () => {
  it('parses RSS items with CDATA, entities and summaries', () => {
    const items = parseFeed(ET, 'Economic Times');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: 'Nifty ends 1% lower; IT & banks drag',
      url: 'https://economictimes.indiatimes.com/a.cms',
      source: 'Economic Times',
      summary: 'Markets slipped as IT stocks fell.',
    });
    expect(items[0].publishedAt).toBe('2026-11-28T10:52:36.000Z');
    expect(items[1].title).toBe('Rupee ₹ at 84.2 — RBI watch');
    expect(items[0].id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('uses the Google News <source> and strips the " - Publisher" suffix; no summary junk', () => {
    const [item] = parseFeed(GOOGLE, 'Google News');
    expect(item).toMatchObject({ title: 'Reliance Industries shares rise 2%', source: 'Mint' });
    expect(item.summary).toBeUndefined();
  });

  it('parses Atom entries', () => {
    const atom = `<feed><entry><title>Atom headline</title><link href="https://example.com/x"/><updated>2026-11-28T05:00:00Z</updated></entry></feed>`;
    expect(parseFeed(atom, 'X')[0]).toMatchObject({ title: 'Atom headline', url: 'https://example.com/x' });
  });

  it('skips items without a title or a safe link, and survives garbage', () => {
    expect(parseFeed('<rss><item><title>No link</title></item></rss>', 'X')).toEqual([]);
    expect(parseFeed('not xml at all', 'X')).toEqual([]);
    expect(parseFeed('', 'X')).toEqual([]);
  });

  it('missing dates sort last instead of crashing', () => {
    const [i] = parseFeed('<rss><item><title>T</title><link>https://a.b/c</link></item></rss>', 'X');
    expect(i.publishedAt).toBe(new Date(0).toISOString());
  });
});

describe('sanitising untrusted feed content', () => {
  it('rejects javascript:, data: and relative links', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl(' JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeUrl('/relative/path')).toBeNull();
    expect(safeUrl('https://ok.example/a?b=1&amp;c=2')).toBe('https://ok.example/a?b=1&c=2');
  });
  it('a hostile item never reaches the UI with a script link', () => {
    const evil = `<rss><item><title>Click</title><link>javascript:alert(document.cookie)</link></item></rss>`;
    expect(parseFeed(evil, 'X')).toEqual([]);
  });
  it('strips tags, including entity-encoded markup and scripts', () => {
    expect(cleanText('&lt;script&gt;alert(1)&lt;/script&gt;Hello &lt;b&gt;world&lt;/b&gt;')).toBe('Hello world');
    expect(cleanText('<img src=x onerror=alert(1)>Safe')).toBe('Safe');
    expect(cleanText('Fish &amp;amp; chips')).toBe('Fish & chips');
  });
  it('caps length', () => {
    expect(cleanText('a'.repeat(1000), 50)).toHaveLength(50);
  });
  it('decodes numeric and named entities, ignores invalid code points', () => {
    expect(decodeEntities('&#8377;&#x20B9;&amp;&unknown;&#0;')).toBe('₹₹&&unknown;');
  });
});

describe('merging', () => {
  const item = (title: string, url: string, at: string, symbols?: string[]) => ({ id: url, title, url, source: 'S', publishedAt: at, ...(symbols ? { symbols } : {}) });
  it('sorts newest first and de-duplicates by link and by headline', () => {
    const m = mergeNews(
      [
        [item('Old story', 'https://a/1', '2026-11-27T00:00:00Z'), item('Big news!', 'https://a/2', '2026-11-28T05:00:00Z')],
        [item('big news', 'https://b/9', '2026-11-28T04:00:00Z'), item('Old story', 'https://a/1', '2026-11-27T00:00:00Z')],
      ],
      10,
    );
    expect(m.map((x) => x.url)).toEqual(['https://a/2', 'https://a/1']);
  });
  it('combines stock tags when the same story is about several holdings', () => {
    const m = mergeNews([[item('Tata group deal', 'https://x', '2026-11-28T00:00:00Z', ['TCS'])], [item('Tata group deal', 'https://x', '2026-11-28T00:00:00Z', ['TATASTEEL'])]], 10);
    expect(m).toHaveLength(1);
    expect(m[0].symbols).toEqual(['TCS', 'TATASTEEL']);
  });
  it('respects the limit', () => {
    const many = Array.from({ length: 30 }, (_, i) => item(`Story ${i}`, `https://a/${i}`, `2026-11-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`));
    expect(mergeNews([many], 5)).toHaveLength(5);
  });
  it('builds clean company search names', () => {
    expect(companyQueryName('Reliance Industries Limited', 'RELIANCE')).toBe('Reliance Industries');
    expect(companyQueryName('Tata Consultancy Services Ltd.', 'TCS')).toBe('Tata Consultancy Services');
    expect(companyQueryName(undefined, 'INFY')).toBe('INFY');
  });
});

describe('relevance filter', () => {
  it.each([
    ['Has Infosys (NSEI:INFY) Fallen Far Enough?', 'INFY', 'Infosys Limited', true],
    ['Suzlon Energy Share Price Target at Rs. 45 After Tata Wind Deal', 'TATASTEEL', 'Tata Steel Limited', false],
    ['Tata Steel gets 7-day extension for APL Apollo offer', 'TATASTEEL', 'Tata Steel Limited', true],
    ['Xtranet Technologies Ltd (XTRANET) Share Price', 'TCS', 'Tata Consultancy Services Limited', false],
    ['TCS bags $1 billion deal from European insurer', 'TCS', 'Tata Consultancy Services Limited', true],
    ['India\'s National Stock Exchange becomes 3rd biggest', 'LT', 'Larsen & Toubro Limited', false],
    ['L&T wins mega order in the Middle East', 'LT', 'Larsen & Toubro Limited', true],
    ['Larsen & Toubro shares hit record high', 'LT', 'Larsen & Toubro Limited', true],
    ['Reliance Jio tariff hike lifts RIL outlook', 'RELIANCE', 'Reliance Industries Limited', true],
    ['SBI cuts lending rates', 'SBIN', 'State Bank of India', false],
    ['State Bank of India Q2 profit jumps 20%', 'SBIN', 'State Bank of India', true],
    ['Bajaj-Auto sales rise 12%', 'BAJAJ-AUTO', 'Bajaj Auto Limited', true],
    ['M&M launches new SUV', 'M&M', 'Mahindra & Mahindra Limited', true],
  ])('%s [%s] -> %s', (title, sym, name, expected) => {
    expect(isRelevant(title as string, sym as string, name as string)).toBe(expected);
  });
});

describe('quote-page filter', () => {
  it.each([
    ['ICICI Bank Limited (IBN) Stock Price, News, Quote & History', true],
    ['HDFC Bank Share Price - Live NSE', true],
    ['Xtranet Technologies Ltd (XTRANET) Share Price', true],
    ['Infosys share price today live updates: stock rises 2%', false],
    ['Tata Steel shares hit 52-week high on strong volumes', false],
    ['Reliance Industries: Rs 1,371.13 Defines December Caution', false],
  ])('%s -> %s', (title, expected) => expect(isQuotePage(title as string)).toBe(expected));
});

describe('source filter', () => {
  it.each([
    ['Facebook', false],
    ['YouTube', false],
    ['TradingView', false],
    ['X', false],
    ['The Economic Times', true],
    ['Mint', true],
    ['Business Today', true],
    ['Xinhua', true],
  ])('%s -> %s', (src, expected) => expect(isNewsSource(src as string)).toBe(expected));

  it('stock news blends matching publisher-feed headlines with search results', async () => {
    const f = (async (url: string) => {
      const u = String(url);
      if (u.includes('news.google.com'))
        return new Response(
          `<rss><item><title>Infosys wins deal - Mint</title><link>https://g/1</link><pubDate>Sat, 28 Nov 2026 01:00:00 GMT</pubDate><source url="x">Mint</source></item>
           <item><title>Infosys explained - Facebook</title><link>https://g/2</link><pubDate>Sat, 28 Nov 2026 02:00:00 GMT</pubDate><source url="x">Facebook</source></item></rss>`,
          { status: 200 },
        );
      return new Response(
        `<rss><item><title>Infosys shares jump 3% on buyback buzz</title><link>https://et/1</link><pubDate>Sat, 28 Nov 2026 08:00:00 GMT</pubDate></item>
         <item><title>Nifty ends flat</title><link>https://et/2</link><pubDate>Sat, 28 Nov 2026 09:00:00 GMT</pubDate></item></rss>`,
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const items = await new NewsService(f).forStock('INFY', 'Infosys Limited');
    expect(items.map((i) => i.title)).toEqual(['Infosys shares jump 3% on buyback buzz', 'Infosys wins deal']);
  });
});

describe('NewsService resilience', () => {
  it('serves market news when one publisher is down', async () => {
    const f = (async (url: string) =>
      String(url).includes('livemint') ? new Response('boom', { status: 503 }) : new Response(ET, { status: 200 })) as unknown as typeof fetch;
    const items = await new NewsService(f).market();
    expect(items.length).toBeGreaterThan(0);
  });
  it('fails clearly when every publisher is down', async () => {
    const f = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    await expect(new NewsService(f).market()).rejects.toThrow(/unavailable/);
  });
  it('caches per stock (one upstream call for repeated requests)', async () => {
    let searchCalls = 0;
    let feedCalls = 0;
    const f = (async (url: string) => {
      if (String(url).includes('news.google.com')) searchCalls++;
      else feedCalls++;
      return new Response(GOOGLE, { status: 200 });
    }) as unknown as typeof fetch;
    const svc = new NewsService(f);
    await Promise.all([svc.forStock('RELIANCE', 'Reliance Industries Limited'), svc.forStock('RELIANCE', 'Reliance Industries Limited')]);
    await svc.forStock('RELIANCE', 'Reliance Industries Limited');
    await svc.forStock('TCS', 'Tata Consultancy Services Limited');
    expect(searchCalls).toBe(2); // one per stock
    expect(feedCalls).toBe(2); // each market feed fetched once, then shared from cache
  });
  it('queries by company name, scoped to recent stock news', async () => {
    let seen = '';
    const f = (async (url: string) => {
      if (String(url).includes('news.google.com')) seen = decodeURIComponent(String(url));
      return new Response(GOOGLE, { status: 200 });
    }) as unknown as typeof fetch;
    const [i] = await new NewsService(f).forStock('RELIANCE', 'Reliance Industries Limited');
    expect(seen).toContain('"Reliance Industries"');
    expect(seen).toContain('when:14d');
    expect(i.symbols).toEqual(['RELIANCE']);
  });
  it('backs off from Google News after a 429 instead of hammering it', async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      return new Response('', { status: 429 });
    }) as unknown as typeof fetch;
    const svc = new NewsService(f);
    await expect(svc.forStock('AAA', 'Alpha')).rejects.toThrow(/429/);
    expect(svc.searchAvailable).toBe(false);
    await expect(svc.forStock('BBB', 'Beta')).rejects.toThrow(/rate-limited/);
    expect(calls).toBe(1);
  });

  it('forMany tolerates individual failures and tags each story', async () => {
    const f = (async (url: string) => {
      const u = decodeURIComponent(String(url));
      if (u.includes('Broken')) return new Response('', { status: 500 });
      const name = /"([^"]+)"/.exec(u)![1];
      return new Response(`<rss><item><title>${name} update</title><link>https://n/${encodeURIComponent(name)}</link><pubDate>Sat, 28 Nov 2026 09:00:00 GMT</pubDate></item></rss>`, { status: 200 });
    }) as unknown as typeof fetch;
    const items = await new NewsService(f).forMany([
      { symbol: 'AAA', name: 'Alpha Corp' },
      { symbol: 'BBB', name: 'Broken Ltd' },
      { symbol: 'CCC', name: 'Gamma Inc' },
    ]);
    expect(items.map((i) => i.symbols?.[0]).sort()).toEqual(['AAA', 'CCC']);
  });
});

describe('news API', () => {
  let env: Awaited<ReturnType<typeof setup>>;
  let app: FastifyInstance;
  beforeAll(async () => {
    env = await setup();
    app = await env.appFor();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await env.close();
  });

  it('market news is public and merged across publishers', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/news/market' });
    expect(r.statusCode).toBe(200);
    expect(new Set(r.json().items.map((i: any) => i.source)).size).toBe(2);
  });

  it('stock news validates the instrument', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/news/stock?key=NSE:RELIANCE' })).json().items[0].symbols).toEqual(['RELIANCE']);
    expect((await app.inject({ method: 'GET', url: '/api/news/stock?key=INDEX:NIFTY%2050' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/news/stock?key=bad' })).statusCode).toBe(400);
  });

  it('"my stocks" feed requires login and covers watchlist + holdings', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/news/mine' })).statusCode).toBe(401);
    const s = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { name: 'News Reader', email: 'news@example.com', password: 'supersecret1' } });
    const cookie = String(s.headers['set-cookie']).split(';')[0];
    const r = await app.inject({ method: 'GET', url: '/api/news/mine', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().symbols).toEqual(expect.arrayContaining(['RELIANCE', 'TCS', 'INFY']));
    expect(r.json().items.length).toBeGreaterThan(0);
  });
});
