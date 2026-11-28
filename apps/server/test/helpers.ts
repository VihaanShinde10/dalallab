import { istDateTime, makeKey, parseKey, type Candle, type Fundamentals, type Instrument, type InstrumentKey, type Quote } from '@dl/shared';
import { buildApp } from '../src/app.ts';
import { ManualClock } from '../src/clock.ts';
import { createDb, type Db } from '../src/db/index.ts';
import { TradingEngine } from '../src/engine/engine.ts';
import { EventBus } from '../src/events.ts';
import { IpoService } from '../src/market/ipo.ts';
import { NewsService } from '../src/market/news.ts';
import type { MarketDataProvider } from '../src/market/provider.ts';
import { QuoteHub } from '../src/market/quoteHub.ts';
import { SymbolMaster } from '../src/market/symbols.ts';

/** Deterministic price feed for tests. */
export class MockProvider implements MarketDataProvider {
  readonly name = 'mock';
  prices = new Map<InstrumentKey, { ltp: number; prevClose: number }>();
  calls = 0;
  fail = false;
  set(key: InstrumentKey, ltp: number, prevClose = ltp) {
    this.prices.set(key, { ltp, prevClose });
  }
  quote(key: InstrumentKey): Quote {
    const p = this.prices.get(key)!;
    const { exchange, symbol } = parseKey(key);
    return {
      key, symbol, exchange, ltp: p.ltp, open: p.prevClose, high: Math.max(p.ltp, p.prevClose), low: Math.min(p.ltp, p.prevClose),
      prevClose: p.prevClose, change: p.ltp - p.prevClose, changePct: ((p.ltp - p.prevClose) / p.prevClose) * 100, volume: 1000, ts: Date.now(),
    };
  }
  async getQuotes(keys: InstrumentKey[]) {
    this.calls++;
    if (this.fail) throw new Error('upstream down');
    return keys.filter((k) => this.prices.has(k)).map((k) => this.quote(k));
  }
  async getCandles(_k: InstrumentKey): Promise<Candle[]> {
    return [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }];
  }
  async search(q: string): Promise<Instrument[]> {
    return [{ symbol: q.toUpperCase(), name: q, exchange: 'BSE' }];
  }
  async getFundamentals(key: InstrumentKey): Promise<Fundamentals> {
    return { symbol: parseKey(key).symbol, name: 'Mock Ltd', pe: 20, quarterly: [], yearly: [] };
  }
}

/** Monday 30 Nov 2026 at hh:mm IST (a trading day). */
export const mon = (hh: number, mm = 0) => istDateTime('2026-11-30', hh * 60 + mm);
export const tue = (hh: number, mm = 0) => istDateTime('2026-12-01', hh * 60 + mm);
export const sat = (hh: number, mm = 0) => istDateTime('2026-11-28', hh * 60 + mm);

export const NSE = (s: string) => makeKey('NSE', s);

export async function setup(at: Date = mon(10)) {
  const db: Db = await createDb(undefined);
  const bus = new EventBus();
  const clock = new ManualClock(at);
  const provider = new MockProvider();
  const hub = new QuoteHub(provider, bus, clock);
  const engine = new TradingEngine(db, hub, bus, clock);
  await engine.init({ subscribe: false });
  const events: { userId: string; msg: any }[] = [];
  bus.on('user', (userId, msg) => events.push({ userId, msg }));

  provider.set(NSE('RELIANCE'), 1000);
  provider.set(NSE('TCS'), 3000);
  provider.set(NSE('INFY'), 1500);
  provider.set(makeKey('BSE', 'RELIANCE'), 1001);

  let n = 0;
  const user = async (): Promise<string> => {
    const [u] = await db.q(`INSERT INTO users(email, name, password_hash) VALUES ($1,'T','x') RETURNING id::text`, [`u${++n}-${Math.random()}@t.io`]);
    await db.tx((t) => engine.createAccount(t, u.id));
    return u.id;
  };

  /** Move the market: update the feed, refresh the hub, run matching. */
  const tick = async (key: InstrumentKey, ltp: number, prevClose?: number) => {
    const cur = provider.prices.get(key);
    provider.set(key, ltp, prevClose ?? cur?.prevClose ?? ltp);
    await hub.refresh([key]);
    await engine.onQuotes([hub.peek(key)!]);
  };

  const order = (userId: string, o: Record<string, unknown>, opts = {}) =>
    engine.placeOrder(userId, { symbol: 'RELIANCE', exchange: 'NSE', product: 'CNC', orderType: 'MARKET', side: 'BUY', qty: 1, ...o }, opts).then((r) => r.order);

  /** Canned RSS so API tests never touch the network. */
  const rss = (title: string, link: string, date = 'Sat, 28 Nov 2026 10:00:00 +0530') =>
    `<rss><channel><item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${date}</pubDate><description>Summary of ${title}</description></item></channel></rss>`;
  const fakeFetch = (async (url: string) => {
    const u = String(url);
    const body = u.includes('news.google.com')
      ? `<rss><channel><item><title>${decodeURIComponent(u).includes('Tata') ? 'TCS wins deal' : 'Reliance news'} - Mint</title><link>https://example.com/${u.length}</link><pubDate>Sat, 28 Nov 2026 09:00:00 GMT</pubDate><source url="https://livemint.com">Mint</source></item></channel></rss>`
      : rss(`Market wrap from ${new URL(u).hostname}`, `https://${new URL(u).hostname}/a`);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } });
  }) as unknown as typeof fetch;

  const appFor = () =>
    buildApp({
      db, bus, clock, hub, engine, provider, symbols: new SymbolMaster(provider), ipos: new IpoService(undefined), news: new NewsService(fakeFetch),
      jwtSecret: 'test-secret-test-secret-test-secret', secureCookies: false,
    });

  return { db, bus, clock, provider, hub, engine, events, user, tick, order, appFor, close: () => db.close() };
}
