import type { Candle } from './types.ts';

// Technical indicators, computed client-side from candles. Each returns only
// points where the indicator is defined (no warm-up nulls), which is the shape
// charting libraries expect.

export interface Point {
  time: number;
  value: number;
}

export function sma(candles: Candle[], period: number, src: (c: Candle) => number = (c) => c.close): Point[] {
  const out: Point[] = [];
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += src(candles[i]);
    if (i >= period) sum -= src(candles[i - period]);
    if (i >= period - 1) out.push({ time: candles[i].time, value: sum / period });
  }
  return out;
}

export function emaValues(values: number[], period: number): (number | null)[] {
  const k = 2 / (period + 1);
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period; // seed with SMA
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function ema(candles: Candle[], period: number): Point[] {
  const v = emaValues(candles.map((c) => c.close), period);
  return v.flatMap((value, i) => (value === null ? [] : [{ time: candles[i].time, value }]));
}

/** Wilder's RSI. */
export function rsi(candles: Candle[], period = 14): Point[] {
  const out: Point[] = [];
  if (candles.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = candles[i].close - candles[i - 1].close;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const val = () => (avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss));
  out.push({ time: candles[period].time, value: val() });
  for (let i = period + 1; i < candles.length; i++) {
    const d = candles[i].close - candles[i - 1].close;
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out.push({ time: candles[i].time, value: val() });
  }
  return out;
}

export interface MacdPoint {
  time: number;
  macd: number;
  signal: number;
  histogram: number;
}

export function macd(candles: Candle[], fast = 12, slow = 26, signalPeriod = 9): MacdPoint[] {
  const closes = candles.map((c) => c.close);
  const f = emaValues(closes, fast);
  const s = emaValues(closes, slow);
  const line: { i: number; v: number }[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (f[i] !== null && s[i] !== null) line.push({ i, v: (f[i] as number) - (s[i] as number) });
  }
  const sig = emaValues(line.map((l) => l.v), signalPeriod);
  const out: MacdPoint[] = [];
  line.forEach((l, j) => {
    const sv = sig[j];
    if (sv !== null) out.push({ time: candles[l.i].time, macd: l.v, signal: sv, histogram: l.v - sv });
  });
  return out;
}

export interface BandPoint {
  time: number;
  upper: number;
  middle: number;
  lower: number;
}

export function bollinger(candles: Candle[], period = 20, mult = 2): BandPoint[] {
  const out: BandPoint[] = [];
  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (candles[j].close - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    out.push({ time: candles[i].time, upper: mean + mult * sd, middle: mean, lower: mean - mult * sd });
  }
  return out;
}

/** VWAP that resets at every IST trading day boundary (for intraday charts). */
export function vwap(candles: Candle[]): Point[] {
  const out: Point[] = [];
  let day = '';
  let pv = 0;
  let vol = 0;
  for (const c of candles) {
    const d = new Date((c.time + 19800) * 1000).toISOString().slice(0, 10);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    vol += c.volume;
    out.push({ time: c.time, value: vol > 0 ? pv / vol : typical });
  }
  return out;
}

export function atr(candles: Candle[], period = 14): (number | null)[] {
  const tr = candles.map((c, i) =>
    i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)),
  );
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < period) return out;
  let a = 0;
  for (let i = 0; i < period; i++) a += tr[i];
  a /= period;
  out[period - 1] = a;
  for (let i = period; i < candles.length; i++) {
    a = (a * (period - 1) + tr[i]) / period;
    out[i] = a;
  }
  return out;
}

export interface SupertrendPoint {
  time: number;
  value: number;
  up: boolean;
}

export function supertrend(candles: Candle[], period = 10, mult = 3): SupertrendPoint[] {
  const a = atr(candles, period);
  const out: SupertrendPoint[] = [];
  let finalUpper = 0;
  let finalLower = 0;
  let up = true;
  for (let i = 0; i < candles.length; i++) {
    const av = a[i];
    if (av === null) continue;
    const c = candles[i];
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + mult * av;
    const basicLower = hl2 - mult * av;
    if (out.length === 0) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      up = c.close >= hl2;
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper = basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper;
      finalLower = basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower;
      if (up && c.close < finalLower) up = false;
      else if (!up && c.close > finalUpper) up = true;
    }
    out.push({ time: c.time, value: up ? finalLower : finalUpper, up });
  }
  return out;
}
