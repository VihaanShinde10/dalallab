import { describe, expect, it } from 'vitest';
import { interpolateX, distToSegment, extendRay, fibPrices, hitTest, logicalToTime, magnetPrice, measure, priceOnLine, timeToLogical } from './geometry';

const times = [1000, 1060, 1120, 1180]; // 1-minute bars

describe('time <-> logical mapping', () => {
  it('maps bar times to their index', () => {
    times.forEach((t, i) => expect(timeToLogical(times, t)).toBe(i));
  });
  it('interpolates between bars', () => {
    expect(timeToLogical(times, 1030)).toBe(0.5);
  });
  it('extrapolates into the future and the past', () => {
    expect(timeToLogical(times, 1300)).toBe(5);
    expect(timeToLogical(times, 940)).toBe(-1);
  });
  it('round-trips everywhere', () => {
    for (const l of [-3, -0.25, 0, 1.5, 2.75, 3, 7.5]) expect(logicalToTime(times, timeToLogical(times, logicalToTime(times, l)))).toBeCloseTo(logicalToTime(times, l), 6);
  });
  it('handles irregular gaps (overnight) by interpolating within the gap', () => {
    const gappy = [0, 60, 86_400, 86_460];
    expect(timeToLogical(gappy, 43_230)).toBeCloseTo(1.5, 6);
  });
  it('degenerate inputs do not throw', () => {
    expect(timeToLogical([], 5)).toBe(0);
    expect(timeToLogical([10], 5)).toBe(0);
    expect(logicalToTime([10], 3)).toBe(10);
  });
});

describe('geometry helpers', () => {
  it('distance to segment', () => {
    expect(distToSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
    expect(distToSegment({ x: -3, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
    expect(distToSegment({ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(Math.SQRT2);
  });
  it('extends a ray to the view edge', () => {
    expect(extendRay({ x: 0, y: 0 }, { x: 10, y: 10 }, 100, 50)).toEqual({ x: 50, y: 50 });
    expect(extendRay({ x: 50, y: 50 }, { x: 60, y: 50 }, 100, 100)).toEqual({ x: 100, y: 50 });
  });
  it('price on line', () => {
    expect(priceOnLine({ l: 0, p: 100 }, { l: 10, p: 200 }, 5)).toBe(150);
    expect(priceOnLine({ l: 2, p: 100 }, { l: 2, p: 200 }, 5)).toBe(100);
  });
  it('fibonacci retracement of an up-swing', () => {
    const f = fibPrices(100, 200);
    expect(f.find((x) => x.level === 0)!.price).toBe(200);
    expect(f.find((x) => x.level === 1)!.price).toBe(100);
    expect(f.find((x) => x.level === 0.5)!.price).toBe(150);
    expect(f.find((x) => x.level === 0.618)!.price).toBeCloseTo(138.2, 6);
  });
  it('measure', () => {
    expect(measure({ l: 0, p: 200 }, { l: 12, p: 210 })).toEqual({ change: 10, pct: 5, bars: 12 });
  });
  it('magnet snaps to nearest OHLC', () => {
    const bar = { open: 100, high: 110, low: 95, close: 105 };
    expect(magnetPrice(bar, 108.9)).toBe(110);
    expect(magnetPrice(bar, 96)).toBe(95);
    expect(magnetPrice(undefined, 42)).toBe(42);
  });
});

describe('hit testing', () => {
  const view = { width: 500, height: 300 };
  it('prefers handles over body', () => {
    expect(hitTest({ type: 'trend' }, [{ x: 10, y: 10 }, { x: 100, y: 100 }], { x: 11, y: 12 }, view)).toEqual({ handle: 0 });
    expect(hitTest({ type: 'trend' }, [{ x: 10, y: 10 }, { x: 100, y: 100 }], { x: 50, y: 52 }, view)).toEqual({ body: true });
    expect(hitTest({ type: 'trend' }, [{ x: 10, y: 10 }, { x: 100, y: 100 }], { x: 50, y: 80 }, view)).toBeNull();
  });
  it('ray body continues past its second anchor', () => {
    expect(hitTest({ type: 'ray' }, [{ x: 0, y: 0 }, { x: 10, y: 10 }], { x: 200, y: 201 }, view)).toEqual({ body: true });
    expect(hitTest({ type: 'trend' }, [{ x: 0, y: 0 }, { x: 10, y: 10 }], { x: 200, y: 201 }, view)).toBeNull();
  });
  it('horizontal and vertical lines span the view', () => {
    expect(hitTest({ type: 'hline' }, [{ x: 50, y: 100 }], { x: 450, y: 103 }, view)).toEqual({ body: true });
    expect(hitTest({ type: 'vline' }, [{ x: 50, y: 100 }], { x: 52, y: 290 }, view)).toEqual({ body: true });
  });
  it('channel band is selectable inside', () => {
    expect(hitTest({ type: 'channel' }, [{ x: 0, y: 100 }, { x: 200, y: 100 }], { x: 100, y: 120 }, view, { channelOffsetPx: 40 })).toEqual({ body: true });
    expect(hitTest({ type: 'channel' }, [{ x: 0, y: 100 }, { x: 200, y: 100 }], { x: 100, y: 160 }, view, { channelOffsetPx: 40 })).toBeNull();
  });
  it('rect, fib and measure use their bounding box', () => {
    for (const type of ['rect', 'fib', 'measure'] as const) {
      expect(hitTest({ type }, [{ x: 10, y: 10 }, { x: 100, y: 80 }], { x: 50, y: 50 }, view)).toEqual({ body: true });
      expect(hitTest({ type }, [{ x: 10, y: 10 }, { x: 100, y: 80 }], { x: 150, y: 50 }, view)).toBeNull();
    }
  });
});

describe('interpolateX (fractional bar positions)', () => {
  // mimics lightweight-charts: whole indices only, fractions come back as 0
  const lib = (i: number) => (Number.isInteger(i) ? 100 + i * 10 : 0);
  it('passes whole indices straight through', () => {
    expect(interpolateX(5, lib)).toBe(150);
  });
  it('interpolates between bars instead of collapsing to 0', () => {
    expect(interpolateX(5.5, lib)).toBe(155);
    expect(interpolateX(783.25, lib)).toBeCloseTo(7932.5);
  });
  it('works for negative and future positions', () => {
    expect(interpolateX(-1.5, lib)).toBe(85);
    expect(interpolateX(1000.5, lib)).toBe(10105);
  });
  it('returns null when the library cannot place a bar', () => {
    expect(interpolateX(2.5, () => null)).toBeNull();
  });
});
