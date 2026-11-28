import { describe, expect, it } from 'vitest';
import { bollinger, ema, macd, rsi, sma, supertrend, vwap, type Candle } from '../src/index.ts';

const mk = (closes: number[]): Candle[] =>
  closes.map((c, i) => ({ time: 1_700_000_000 + i * 60, open: c, high: c + 1, low: c - 1, close: c, volume: 100 }));

describe('indicators', () => {
  it('SMA', () => {
    const r = sma(mk([1, 2, 3, 4, 5]), 3);
    expect(r.map((p) => p.value)).toEqual([2, 3, 4]);
    expect(r[0].time).toBe(1_700_000_120);
  });
  it('EMA seeds with SMA then smooths', () => {
    const r = ema(mk([2, 4, 6, 8]), 3);
    expect(r[0].value).toBe(4);
    expect(r[1].value).toBe(6); // 8*0.5 + 4*0.5
    expect(r).toHaveLength(2);
  });
  it('RSI is 100 for a pure uptrend and 0 for a pure downtrend', () => {
    expect(rsi(mk(Array.from({ length: 20 }, (_, i) => i + 1)), 14).at(-1)!.value).toBe(100);
    expect(rsi(mk(Array.from({ length: 20 }, (_, i) => 100 - i)), 14).at(-1)!.value).toBe(0);
    expect(rsi(mk([1, 2, 3]), 14)).toEqual([]);
  });
  it('RSI matches a textbook value', () => {
    // Classic Wilder example series
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    expect(rsi(mk(closes), 14)[0].value).toBeCloseTo(70.46, 2);
  });
  it('MACD histogram = macd - signal', () => {
    const c = mk(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 4) * 5));
    const m = macd(c);
    expect(m.length).toBe(60 - 25 - 8);
    for (const p of m) expect(p.histogram).toBeCloseTo(p.macd - p.signal, 10);
  });
  it('Bollinger bands are symmetric around the SMA', () => {
    const b = bollinger(mk([1, 2, 3, 4, 5, 6]), 5, 2);
    expect(b[0].middle).toBe(3);
    expect(b[0].upper - b[0].middle).toBeCloseTo(b[0].middle - b[0].lower, 10);
    expect(bollinger(mk([5, 5, 5, 5, 5]), 5)[0].upper).toBe(5);
  });
  it('VWAP resets each IST day', () => {
    const day1 = 1_795_000_000;
    const c: Candle[] = [
      { time: day1, open: 10, high: 10, low: 10, close: 10, volume: 100 },
      { time: day1 + 60, open: 20, high: 20, low: 20, close: 20, volume: 100 },
      { time: day1 + 86_400, open: 50, high: 50, low: 50, close: 50, volume: 10 },
    ];
    const v = vwap(c);
    expect(v[1].value).toBe(15);
    expect(v[2].value).toBe(50);
  });
  it('Supertrend flags trend direction', () => {
    const up = supertrend(mk(Array.from({ length: 40 }, (_, i) => 100 + i * 2)), 10, 3);
    expect(up.at(-1)!.up).toBe(true);
    expect(up.at(-1)!.value).toBeLessThan(178);
    const down = supertrend(mk(Array.from({ length: 40 }, (_, i) => 200 - i * 2)), 10, 3);
    expect(down.at(-1)!.up).toBe(false);
  });
});
