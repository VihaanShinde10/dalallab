import { describe, expect, it } from 'vitest';
import {
  currentOrLastSessionDate,
  isMisCutoffPassed,
  isTradingDay,
  istDateTime,
  istParts,
  marketPhase,
  nextOpen,
  nextTradingDay,
  sessionDateFor,
} from '../src/index.ts';

const at = (date: string, hh: number, mm: number) => istDateTime(date, hh * 60 + mm);

describe('market hours (IST)', () => {
  it('converts UTC to IST parts', () => {
    const p = istParts(new Date('2026-11-30T03:45:00Z')); // 09:15 IST
    expect(p).toEqual({ date: '2026-11-30', minutes: 555, dow: 1 });
  });
  it('handles the IST date rollover before UTC midnight', () => {
    expect(istParts(new Date('2026-11-29T19:00:00Z')).date).toBe('2026-11-30');
  });
  it('knows weekends and holidays', () => {
    expect(isTradingDay('2026-11-28')).toBe(false); // Saturday
    expect(isTradingDay('2026-11-29')).toBe(false); // Sunday
    expect(isTradingDay('2026-11-30')).toBe(true);
    expect(isTradingDay('2026-12-25')).toBe(false); // Christmas
    expect(nextTradingDay('2026-12-24')).toBe('2026-12-28');
  });
  it('phases through the day', () => {
    expect(marketPhase(at('2026-11-30', 8, 59))).toBe('CLOSED');
    expect(marketPhase(at('2026-11-30', 9, 0))).toBe('PRE_OPEN');
    expect(marketPhase(at('2026-11-30', 9, 15))).toBe('OPEN');
    expect(marketPhase(at('2026-11-30', 15, 29))).toBe('OPEN');
    expect(marketPhase(at('2026-11-30', 15, 30))).toBe('CLOSED');
    expect(marketPhase(at('2026-11-28', 11, 0))).toBe('CLOSED');
  });
  it('assigns orders to the right session', () => {
    expect(sessionDateFor(at('2026-11-30', 8, 0))).toBe('2026-11-30');
    expect(sessionDateFor(at('2026-11-30', 12, 0))).toBe('2026-11-30');
    expect(sessionDateFor(at('2026-11-30', 16, 0))).toBe('2026-12-01');
    expect(sessionDateFor(at('2026-11-28', 12, 0))).toBe('2026-11-30');
    expect(sessionDateFor(at('2026-12-24', 18, 0))).toBe('2026-12-28');
  });
  it('current-or-last session for positions', () => {
    expect(currentOrLastSessionDate(at('2026-11-28', 12, 0))).toBe('2026-11-27');
    expect(currentOrLastSessionDate(at('2026-11-30', 8, 0))).toBe('2026-11-27');
    expect(currentOrLastSessionDate(at('2026-11-30', 9, 5))).toBe('2026-11-30');
  });
  it('MIS cutoff at 15:20 on trading days only', () => {
    expect(isMisCutoffPassed(at('2026-11-30', 15, 19))).toBe(false);
    expect(isMisCutoffPassed(at('2026-11-30', 15, 20))).toBe(true);
    expect(isMisCutoffPassed(at('2026-11-28', 16, 0))).toBe(false);
  });
  it('computes next open', () => {
    expect(nextOpen(at('2026-11-28', 12, 0)).toISOString()).toBe(at('2026-11-30', 9, 15).toISOString());
    expect(nextOpen(at('2026-11-30', 7, 0)).toISOString()).toBe(at('2026-11-30', 9, 15).toISOString());
    expect(nextOpen(at('2026-11-30', 10, 0)).toISOString()).toBe(at('2026-12-01', 9, 15).toISOString());
  });
});
