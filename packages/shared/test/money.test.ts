import { describe, expect, it } from 'vitest';
import { formatCompactINR, formatINR, formatPct, isOnTick, round2, roundToTick } from '../src/index.ts';

describe('money', () => {
  it('rounds half away from zero at paise precision', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(1382.6 * 5)).toBe(6913);
  });
  it('validates and rounds to the 0.05 tick', () => {
    expect(isOnTick(100.05)).toBe(true);
    expect(isOnTick(100.1)).toBe(true);
    expect(isOnTick(1382.6)).toBe(true);
    expect(isOnTick(100.03)).toBe(false);
    expect(roundToTick(100.03)).toBe(100.05);
    expect(roundToTick(100.02)).toBe(100);
  });
  it('formats with Indian digit grouping', () => {
    expect(formatINR(1000000)).toBe('10,00,000.00');
    expect(formatINR(1234567.891)).toBe('12,34,567.89');
    expect(formatINR(NaN)).toBe('—');
    expect(formatCompactINR(25_00_00_000)).toBe('25.00 Cr');
    expect(formatCompactINR(4_66_319_84_00_000)).toBe('4,66,319.84 Cr');
    expect(formatCompactINR(4_50_000)).toBe('4.50 L');
    expect(formatPct(1.234)).toBe('+1.23%');
    expect(formatPct(-0.5)).toBe('-0.50%');
  });
});
