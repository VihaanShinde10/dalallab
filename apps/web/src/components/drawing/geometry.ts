// Pure geometry for chart drawings — no DOM, no chart library — so it can be
// unit tested. Drawings are anchored in (time, price) space, not pixels, so
// they stay glued to the market when you zoom, scroll or change timeframe.

export type ToolId = 'cursor' | 'trend' | 'ray' | 'hline' | 'vline' | 'channel' | 'rect' | 'fib' | 'measure' | 'text';

export interface Anchor {
  t: number; // UTC epoch seconds (can be between bars or in the future)
  p: number; // price
}

export interface Drawing {
  id: string;
  type: Exclude<ToolId, 'cursor'>;
  points: Anchor[];
  color: string;
  text?: string;
}

/** How many clicks each tool needs. */
export const POINTS_NEEDED: Record<Drawing['type'], number> = {
  trend: 2,
  ray: 2,
  hline: 1,
  vline: 1,
  channel: 3,
  rect: 2,
  fib: 2,
  measure: 2,
  text: 1,
};

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_COLORS = ['#787b86', '#f23645', '#ff9800', '#4caf50', '#089981', '#00bcd4', '#787b86'];

/**
 * Bar time -> fractional logical index. Interpolates between bars and
 * extrapolates beyond either end using the nearest bar spacing, so anchors
 * placed in empty future space (or on another timeframe) still map sensibly.
 */
export function timeToLogical(times: number[], t: number): number {
  const n = times.length;
  if (n === 0) return 0;
  if (n === 1) return 0;
  if (t <= times[0]) return (t - times[0]) / (times[1] - times[0] || 1);
  if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / (times[n - 1] - times[n - 2] || 1);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - times[lo]) / (times[hi] - times[lo] || 1);
}

/** Inverse of timeToLogical. */
export function logicalToTime(times: number[], l: number): number {
  const n = times.length;
  if (n === 0) return 0;
  if (n === 1) return times[0];
  if (l <= 0) return times[0] + l * (times[1] - times[0]);
  if (l >= n - 1) return times[n - 1] + (l - (n - 1)) * (times[n - 1] - times[n - 2]);
  const i = Math.floor(l);
  return times[i] + (l - i) * (times[i + 1] - times[i]);
}

/**
 * Pixel x for a fractional logical index. lightweight-charts'
 * logicalToCoordinate only handles whole bar indices (it returns 0 for
 * fractions), so we interpolate between the two neighbouring bars.
 */
export function interpolateX(l: number, xAt: (i: number) => number | null): number | null {
  const i = Math.floor(l);
  const x0 = xAt(i);
  if (x0 === null) return null;
  const f = l - i;
  if (f === 0) return x0;
  const x1 = xAt(i + 1);
  return x1 === null ? null : x0 + f * (x1 - x0);
}

export interface Pt {
  x: number;
  y: number;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
}

/** Extend the ray a→b until it leaves a box of the given width/height. */
export function extendRay(a: Pt, b: Pt, width: number, height: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return b;
  let s = Infinity;
  if (dx > 0) s = Math.min(s, (width - a.x) / dx);
  if (dx < 0) s = Math.min(s, -a.x / dx);
  if (dy > 0) s = Math.min(s, (height - a.y) / dy);
  if (dy < 0) s = Math.min(s, -a.y / dy);
  if (!Number.isFinite(s) || s < 1) s = 1;
  return { x: a.x + dx * s, y: a.y + dy * s };
}

/** Price on the line through a and b at time t (linear in logical space). */
export function priceOnLine(a: { l: number; p: number }, b: { l: number; p: number }, l: number): number {
  if (b.l === a.l) return a.p;
  return a.p + ((b.p - a.p) * (l - a.l)) / (b.l - a.l);
}

/** Fibonacci retracement prices from a swing (start -> end). Level 0 is at the end, 1 at the start. */
export function fibPrices(start: number, end: number): { level: number; price: number }[] {
  return FIB_LEVELS.map((level) => ({ level, price: end + (start - end) * level }));
}

export interface MeasureResult {
  change: number;
  pct: number;
  bars: number;
}

export function measure(a: { l: number; p: number }, b: { l: number; p: number }): MeasureResult {
  const change = b.p - a.p;
  return { change, pct: a.p ? (change / a.p) * 100 : 0, bars: Math.round(b.l - a.l) };
}

/** Snap a price to the nearest OHLC value of the bar under the cursor. */
export function magnetPrice(bar: { open: number; high: number; low: number; close: number } | undefined, price: number): number {
  if (!bar) return price;
  const cands = [bar.open, bar.high, bar.low, bar.close];
  return cands.reduce((best, v) => (Math.abs(v - price) < Math.abs(best - price) ? v : best), cands[0]);
}

export type Projected = { x: number; y: number }[];

/**
 * Hit test a projected drawing (points already in pixels). Returns
 * { handle: i } when near anchor i, { body: true } when on the shape, or null.
 */
export function hitTest(
  d: Pick<Drawing, 'type'>,
  pts: Projected,
  p: Pt,
  view: { width: number; height: number },
  extra?: { channelOffsetPx?: number; textWidth?: number },
  tol = 6,
): { handle: number } | { body: true } | null {
  for (let i = 0; i < pts.length; i++) {
    if (Math.hypot(p.x - pts[i].x, p.y - pts[i].y) <= tol + 2) return { handle: i };
  }
  const [a, b] = pts;
  switch (d.type) {
    case 'trend':
      return distToSegment(p, a, b) <= tol ? { body: true } : null;
    case 'ray':
      return distToSegment(p, a, extendRay(a, b, view.width, view.height)) <= tol ? { body: true } : null;
    case 'hline':
      return Math.abs(p.y - a.y) <= tol ? { body: true } : null;
    case 'vline':
      return Math.abs(p.x - a.x) <= tol ? { body: true } : null;
    case 'channel': {
      const off = extra?.channelOffsetPx ?? 0;
      const a2 = { x: a.x, y: a.y + off };
      const b2 = { x: b.x, y: b.y + off };
      if (distToSegment(p, a, b) <= tol || distToSegment(p, a2, b2) <= tol) return { body: true };
      // inside the band
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      if (p.x >= minX && p.x <= maxX) {
        const u = (p.x - a.x) / (b.x - a.x || 1);
        const y1 = a.y + u * (b.y - a.y);
        const y2 = y1 + off;
        if (p.y >= Math.min(y1, y2) && p.y <= Math.max(y1, y2)) return { body: true };
      }
      return null;
    }
    case 'rect':
    case 'measure':
    case 'fib': {
      const minX = Math.min(a.x, b.x) - tol;
      const maxX = Math.max(a.x, b.x) + tol;
      const minY = Math.min(a.y, b.y) - tol;
      const maxY = Math.max(a.y, b.y) + tol;
      return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY ? { body: true } : null;
    }
    case 'text': {
      const w = extra?.textWidth ?? 60;
      return p.x >= a.x - 4 && p.x <= a.x + w + 8 && p.y >= a.y - 18 && p.y <= a.y + 6 ? { body: true } : null;
    }
  }
}
