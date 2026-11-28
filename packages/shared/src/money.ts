// Money helpers. All rupee amounts are rounded to paise (2 dp) at every
// boundary where they are stored or shown, so floating point drift never
// accumulates in balances.

export const TICK_SIZE = 0.05;
export const STARTING_CAPITAL = 10_00_000; // ₹10 lakh

export function round2(n: number): number {
  // Number.EPSILON nudge avoids 1.005 -> 1.00 style errors.
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 100) / 100;
}

export function round4(n: number): number {
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 10000) / 10000;
}

/** Round a price to the nearest exchange tick (0.05). */
export function roundToTick(price: number, tick = TICK_SIZE): number {
  return round2(Math.round(price / tick) * tick);
}

export function isOnTick(price: number, tick = TICK_SIZE): boolean {
  const steps = price / tick;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** 1234567.8 -> "12,34,567.80" (Indian digit grouping). */
export function formatINR(n: number, decimals: 0 | 2 = 2): string {
  if (!Number.isFinite(n)) return '—';
  return decimals === 2 ? inr2.format(n) : inr0.format(n);
}

/** Compact Indian units: 1.2 Cr, 45.3 L, 12.4 K. */
export function formatCompactINR(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const s = n < 0 ? '-' : '';
  if (a >= 1e7) return `${s}${inr2.format(a / 1e7)} Cr`;
  if (a >= 1e5) return `${s}${(a / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(2)} K`;
  return `${s}${a.toFixed(2)}`;
}

export function formatPct(n: number, withSign = true): string {
  if (!Number.isFinite(n)) return '—';
  const sign = withSign && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

export function formatSigned(n: number): string {
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${formatINR(n)}`;
}
