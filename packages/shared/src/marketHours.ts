import type { MarketPhase, MarketStatus } from './types.ts';

// Indian equity market calendar. All exchange times are IST (UTC+05:30, no DST),
// so we convert by a fixed offset instead of relying on the host time zone.

const IST_OFFSET_MS = 330 * 60 * 1000;

export const SESSION = {
  preOpenStart: 9 * 60, // 09:00
  open: 9 * 60 + 15, // 09:15
  misCutoff: 15 * 60 + 20, // 15:20 intraday square-off
  close: 15 * 60 + 30, // 15:30
} as const;

// NSE/BSE equity trading holidays (weekday closures). Extend via
// setExtraHolidays() (server reads EXTRA_HOLIDAYS env) when the exchange
// publishes next year's circular.
const BASE_HOLIDAYS = new Set<string>([
  // 2026
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03', '2026-04-14',
  '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20',
  '2026-11-10', '2026-11-24', '2026-12-25',
]);
let extraHolidays = new Set<string>();

export function setExtraHolidays(dates: string[]): void {
  extraHolidays = new Set(dates.map((d) => d.trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
}

export function isHoliday(date: string): boolean {
  return BASE_HOLIDAYS.has(date) || extraHolidays.has(date);
}

export interface IstParts {
  date: string; // YYYY-MM-DD
  minutes: number; // minutes since IST midnight
  dow: number; // 0 Sunday .. 6 Saturday
}

export function istParts(at: Date): IstParts {
  const d = new Date(at.getTime() + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return { date: `${y}-${m}-${day}`, minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
}

/** Build a UTC Date for an IST calendar date + minutes since midnight. */
export function istDateTime(date: string, minutes: number): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, minutes) - IST_OFFSET_MS);
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function isTradingDay(date: string): boolean {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow !== 0 && dow !== 6 && !isHoliday(date);
}

export function nextTradingDay(date: string): string {
  let d = addDays(date, 1);
  for (let i = 0; i < 30 && !isTradingDay(d); i++) d = addDays(d, 1);
  return d;
}

export function previousTradingDay(date: string): string {
  let d = addDays(date, -1);
  for (let i = 0; i < 30 && !isTradingDay(d); i++) d = addDays(d, -1);
  return d;
}

export function marketPhase(at: Date): MarketPhase {
  const { date, minutes } = istParts(at);
  if (!isTradingDay(date)) return 'CLOSED';
  if (minutes >= SESSION.open && minutes < SESSION.close) return 'OPEN';
  if (minutes >= SESSION.preOpenStart && minutes < SESSION.open) return 'PRE_OPEN';
  return 'CLOSED';
}

/**
 * The trading session an order placed at `at` belongs to. During or before
 * today's session it's today; after the close (or on a holiday) it's the next
 * trading day — that's what makes an order an AMO.
 */
export function sessionDateFor(at: Date): string {
  const { date, minutes } = istParts(at);
  if (isTradingDay(date) && minutes < SESSION.close) return date;
  return nextTradingDay(date);
}

/** The most recent session that has already started (for "today's" positions). */
export function currentOrLastSessionDate(at: Date): string {
  const { date, minutes } = istParts(at);
  if (isTradingDay(date) && minutes >= SESSION.preOpenStart) return date;
  return previousTradingDay(date);
}

export function nextOpen(at: Date): Date {
  const { date, minutes } = istParts(at);
  if (isTradingDay(date) && minutes < SESSION.open) return istDateTime(date, SESSION.open);
  return istDateTime(nextTradingDay(date), SESSION.open);
}

export function isMisCutoffPassed(at: Date): boolean {
  const { date, minutes } = istParts(at);
  return isTradingDay(date) && minutes >= SESSION.misCutoff;
}

export function marketStatus(at: Date): MarketStatus {
  const { date } = istParts(at);
  return {
    phase: marketPhase(at),
    isTradingDay: isTradingDay(date),
    sessionDate: sessionDateFor(at),
    nextOpen: nextOpen(at).toISOString(),
    serverTime: at.toISOString(),
    misCutoffPassed: isMisCutoffPassed(at),
  };
}
