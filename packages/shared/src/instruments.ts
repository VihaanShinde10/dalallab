import type { Exchange, InstrumentKey } from './types.ts';

// Instrument keys are "EXCHANGE:SYMBOL". Indices use the INDEX pseudo-exchange.

export interface IndexDef {
  name: string;
  short: string;
  yahoo: string;
}

export const INDICES: IndexDef[] = [
  { name: 'NIFTY 50', short: 'NIFTY', yahoo: '^NSEI' },
  { name: 'SENSEX', short: 'SENSEX', yahoo: '^BSESN' },
  { name: 'NIFTY BANK', short: 'BANKNIFTY', yahoo: '^NSEBANK' },
  { name: 'NIFTY IT', short: 'NIFTY IT', yahoo: '^CNXIT' },
  { name: 'NIFTY MIDCAP 100', short: 'MIDCAP', yahoo: 'NIFTY_MIDCAP_100.NS' },
  { name: 'INDIA VIX', short: 'VIX', yahoo: '^INDIAVIX' },
];

export const HEADER_INDICES = ['INDEX:NIFTY 50', 'INDEX:SENSEX'];

export function makeKey(exchange: Exchange | 'INDEX', symbol: string): InstrumentKey {
  return `${exchange}:${symbol.toUpperCase()}`;
}

export function parseKey(key: InstrumentKey): { exchange: Exchange | 'INDEX'; symbol: string } {
  const i = key.indexOf(':');
  if (i <= 0) throw new Error(`Invalid instrument key: ${key}`);
  const exchange = key.slice(0, i) as Exchange | 'INDEX';
  if (exchange !== 'NSE' && exchange !== 'BSE' && exchange !== 'INDEX') throw new Error(`Invalid exchange in ${key}`);
  return { exchange, symbol: key.slice(i + 1) };
}

/** Symbols are NSE-style tickers: letters, digits, &, -, and _ only. */
export const SYMBOL_RE = /^[A-Z0-9&_-]{1,20}$/;

export function isValidKey(key: string): boolean {
  try {
    const { exchange, symbol } = parseKey(key);
    if (exchange === 'INDEX') return INDICES.some((i) => i.name === symbol);
    return SYMBOL_RE.test(symbol);
  } catch {
    return false;
  }
}

export function toYahoo(key: InstrumentKey): string {
  const { exchange, symbol } = parseKey(key);
  if (exchange === 'INDEX') {
    const idx = INDICES.find((i) => i.name === symbol);
    if (!idx) throw new Error(`Unknown index ${symbol}`);
    return idx.yahoo;
  }
  return `${symbol}.${exchange === 'NSE' ? 'NS' : 'BO'}`;
}

export function fromYahoo(yahooSymbol: string): InstrumentKey | null {
  const idx = INDICES.find((i) => i.yahoo === yahooSymbol);
  if (idx) return makeKey('INDEX', idx.name);
  const m = /^(.+)\.(NS|BO)$/.exec(yahooSymbol);
  if (!m) return null;
  return makeKey(m[2] === 'NS' ? 'NSE' : 'BSE', m[1]);
}

// Large, liquid names used to seed new watchlists and to compute market movers
// when the index constituent file can't be fetched.
export const LARGE_CAPS = [
  'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'INFY', 'TCS', 'BHARTIARTL', 'ITC', 'LT', 'SBIN', 'AXISBANK',
  'KOTAKBANK', 'HINDUNILVR', 'BAJFINANCE', 'MARUTI', 'SUNPHARMA', 'M&M', 'HCLTECH', 'NTPC', 'TITAN',
  'ULTRACEMCO', 'ASIANPAINT', 'POWERGRID', 'TATASTEEL', 'BAJAJFINSV', 'NESTLEIND', 'ONGC', 'ADANIENT',
  'ADANIPORTS', 'COALINDIA', 'WIPRO', 'JSWSTEEL', 'GRASIM', 'TECHM', 'HINDALCO', 'CIPLA', 'DRREDDY',
  'EICHERMOT', 'BAJAJ-AUTO', 'BEL', 'TRENT', 'SHRIRAMFIN', 'APOLLOHOSP', 'TATACONSUM', 'HDFCLIFE',
  'SBILIFE', 'HEROMOTOCO', 'INDUSINDBK', 'ETERNAL', 'JIOFIN', 'TMPV',
];

export const DEFAULT_WATCHLIST = ['RELIANCE', 'HDFCBANK', 'INFY', 'TCS', 'ICICIBANK', 'SBIN', 'ITC', 'BHARTIARTL', 'LT', 'TATASTEEL'];
