import YahooFinance from 'yahoo-finance2';
import {
  fromYahoo,
  parseKey,
  toYahoo,
  type Candle,
  type ChartInterval,
  type Fundamentals,
  type Instrument,
  type InstrumentKey,
  type Quote,
} from '@dl/shared';
import { TtlCache, type MarketDataProvider } from './provider.ts';

const DAY = 86_400_000;
const LOOKBACK: Record<ChartInterval, number> = {
  '1m': 5 * DAY,
  '5m': 30 * DAY,
  '15m': 55 * DAY,
  '30m': 55 * DAY,
  '1h': 300 * DAY,
  '1d': 5 * 365 * DAY,
  '1wk': 15 * 365 * DAY,
  '1mo': 25 * 365 * DAY,
};
const CANDLE_TTL: Record<ChartInterval, number> = {
  '1m': 20_000,
  '5m': 60_000,
  '15m': 120_000,
  '30m': 120_000,
  '1h': 300_000,
  '1d': 600_000,
  '1wk': 3_600_000,
  '1mo': 3_600_000,
};
const NO_VALIDATE = { validateResult: false } as const;
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const opt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export class YahooProvider implements MarketDataProvider {
  readonly name = 'Yahoo Finance';
  private yf: any = new (YahooFinance as any)({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
  private candleCache = new TtlCache<Candle[]>(300);
  private fundCache = new TtlCache<Fundamentals>(300);
  private searchCache = new TtlCache<Instrument[]>(500);

  async getQuotes(keys: InstrumentKey[]): Promise<Quote[]> {
    if (keys.length === 0) return [];
    const symbols = keys.map(toYahoo);
    let rows: any[];
    try {
      rows = await this.yf.quote(symbols, { return: 'array' }, NO_VALIDATE);
    } catch (err) {
      // The quote endpoint needs a cookie/crumb pair; the spark endpoint does
      // not. Fall back so a crumb hiccup never freezes prices.
      console.warn('[yahoo] quote failed, using spark fallback:', (err as Error).message);
      rows = await this.sparkFallback(symbols);
      if (rows.length === 0) throw err;
    }
    const out: Quote[] = [];
    for (const r of rows) {
      const key = fromYahoo(r.symbol);
      if (!key || !(n(r.regularMarketPrice) > 0)) continue;
      const { exchange, symbol } = parseKey(key);
      const ltp = n(r.regularMarketPrice);
      const prevClose = n(r.regularMarketPreviousClose) || n(r.previousClose) || ltp;
      const t = r.regularMarketTime instanceof Date ? r.regularMarketTime.getTime() : n(r.regularMarketTime) * 1000;
      out.push({
        key,
        symbol,
        exchange,
        name: r.longName ?? r.shortName,
        ltp,
        open: n(r.regularMarketOpen) || ltp,
        high: n(r.regularMarketDayHigh) || ltp,
        low: n(r.regularMarketDayLow) || ltp,
        prevClose,
        change: ltp - prevClose,
        changePct: prevClose ? ((ltp - prevClose) / prevClose) * 100 : 0,
        volume: n(r.regularMarketVolume),
        bid: opt(r.bid) || undefined,
        ask: opt(r.ask) || undefined,
        high52: opt(r.fiftyTwoWeekHigh),
        low52: opt(r.fiftyTwoWeekLow),
        ts: t || Date.now(),
        marketState: r.marketState,
      });
    }
    return out;
  }

  private async sparkFallback(symbols: string[]): Promise<any[]> {
    const out: any[] = [];
    for (let i = 0; i < symbols.length; i += 20) {
      const chunk = symbols.slice(i, i + 20).map(encodeURIComponent).join(',');
      const res = await fetch(`https://query1.finance.yahoo.com/v7/finance/spark?symbols=${chunk}&range=1d&interval=5m`, {
        headers: { 'user-agent': 'Mozilla/5.0' },
      });
      if (!res.ok) continue;
      const json: any = await res.json();
      for (const r of json?.spark?.result ?? []) {
        const m = r.response?.[0]?.meta;
        if (!m) continue;
        out.push({
          symbol: r.symbol,
          regularMarketPrice: m.regularMarketPrice,
          regularMarketPreviousClose: m.previousClose ?? m.chartPreviousClose,
          regularMarketDayHigh: m.regularMarketDayHigh,
          regularMarketDayLow: m.regularMarketDayLow,
          regularMarketVolume: m.regularMarketVolume,
          fiftyTwoWeekHigh: m.fiftyTwoWeekHigh,
          fiftyTwoWeekLow: m.fiftyTwoWeekLow,
          regularMarketTime: m.regularMarketTime,
          longName: m.longName,
          shortName: m.shortName,
        });
      }
    }
    return out;
  }

  getCandles(key: InstrumentKey, interval: ChartInterval): Promise<Candle[]> {
    return this.candleCache.get(`${key}|${interval}`, CANDLE_TTL[interval], async () => {
      const res = await this.yf.chart(
        toYahoo(key),
        { period1: new Date(Date.now() - LOOKBACK[interval]), period2: new Date(), interval },
        NO_VALIDATE,
      );
      const candles: Candle[] = [];
      for (const q of res?.quotes ?? []) {
        if (q.open == null || q.high == null || q.low == null || q.close == null) continue;
        const time = Math.floor(new Date(q.date).getTime() / 1000);
        const r2 = (v: number) => Math.round(v * 100) / 100;
        const c = { time, open: r2(q.open), high: r2(q.high), low: r2(q.low), close: r2(q.close), volume: q.volume ?? 0 };
        // Yahoo occasionally repeats the last bar; keep timestamps strictly increasing.
        if (candles.length && candles[candles.length - 1].time >= time) candles[candles.length - 1] = c;
        else candles.push(c);
      }
      return candles;
    });
  }

  search(query: string): Promise<Instrument[]> {
    const q = query.trim().toLowerCase();
    return this.searchCache.get(q, 3_600_000, async () => {
      const res = await this.yf.search(q, { quotesCount: 12, newsCount: 0 }, NO_VALIDATE);
      const out: Instrument[] = [];
      for (const r of res?.quotes ?? []) {
        if (r.quoteType !== 'EQUITY' || typeof r.symbol !== 'string') continue;
        const key = fromYahoo(r.symbol);
        if (!key) continue;
        const { exchange, symbol } = parseKey(key);
        if (exchange === 'INDEX') continue;
        out.push({ symbol, exchange, name: r.longname ?? r.shortname ?? symbol });
      }
      return out;
    });
  }

  getFundamentals(key: InstrumentKey): Promise<Fundamentals> {
    return this.fundCache.get(key, 6 * 3_600_000, async () => {
      const s: any = await this.yf.quoteSummary(
        toYahoo(key),
        { modules: ['price', 'summaryDetail', 'defaultKeyStatistics', 'financialData', 'assetProfile', 'earnings', 'recommendationTrend'] },
        NO_VALIDATE,
      );
      const sd = s.summaryDetail ?? {};
      const ks = s.defaultKeyStatistics ?? {};
      const fd = s.financialData ?? {};
      const ap = s.assetProfile ?? {};
      const fc = s.earnings?.financialsChart ?? {};
      const raw = (v: any) => (typeof v === 'object' && v !== null && 'raw' in v ? v.raw : v);
      const { symbol } = parseKey(key);
      return {
        symbol,
        name: s.price?.longName ?? s.price?.shortName ?? symbol,
        sector: ap.sector,
        industry: ap.industry,
        description: ap.longBusinessSummary,
        website: ap.website,
        employees: opt(ap.fullTimeEmployees),
        marketCap: opt(raw(s.price?.marketCap) ?? raw(sd.marketCap)),
        pe: opt(raw(sd.trailingPE)),
        forwardPe: opt(raw(sd.forwardPE) ?? raw(ks.forwardPE)),
        pb: opt(raw(ks.priceToBook)),
        eps: opt(raw(ks.trailingEps)),
        bookValue: opt(raw(ks.bookValue)),
        dividendYield: opt(raw(sd.dividendYield)),
        roe: opt(raw(fd.returnOnEquity)),
        roa: opt(raw(fd.returnOnAssets)),
        debtToEquity: opt(raw(fd.debtToEquity)),
        profitMargin: opt(raw(fd.profitMargins)),
        operatingMargin: opt(raw(fd.operatingMargins)),
        revenueGrowth: opt(raw(fd.revenueGrowth)),
        earningsGrowth: opt(raw(fd.earningsGrowth)),
        currentRatio: opt(raw(fd.currentRatio)),
        beta: opt(raw(sd.beta) ?? raw(ks.beta)),
        high52: opt(raw(sd.fiftyTwoWeekHigh)),
        low52: opt(raw(sd.fiftyTwoWeekLow)),
        totalRevenue: opt(raw(fd.totalRevenue)),
        totalDebt: opt(raw(fd.totalDebt)),
        totalCash: opt(raw(fd.totalCash)),
        freeCashflow: opt(raw(fd.freeCashflow)),
        heldByInsiders: opt(raw(ks.heldPercentInsiders)),
        heldByInstitutions: opt(raw(ks.heldPercentInstitutions)),
        recommendation: fd.recommendationKey,
        targetMeanPrice: opt(raw(fd.targetMeanPrice)),
        analystCount: opt(raw(fd.numberOfAnalystOpinions)),
        quarterly: (fc.quarterly ?? []).map((q: any) => ({
          period: String(q.fiscalQuarter ?? q.date),
          revenue: opt(raw(q.revenue)) ?? null,
          earnings: opt(raw(q.earnings)) ?? null,
        })),
        yearly: (fc.yearly ?? []).map((y: any) => ({
          period: `FY${String(y.date).slice(-2)}`,
          revenue: opt(raw(y.revenue)) ?? null,
          earnings: opt(raw(y.earnings)) ?? null,
        })),
      };
    });
  }
}
