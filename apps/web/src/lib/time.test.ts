import { describe, expect, it } from 'vitest';
import { timeAgo } from './time';

describe('timeAgo', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  it.each([
    ['2026-11-28T11:59:40Z', 'just now'],
    ['2026-11-28T11:55:00Z', '5m ago'],
    ['2026-11-28T09:00:00Z', '3h ago'],
    ['2026-11-26T12:00:00Z', '2d ago'],
    ['2026-12-28T12:00:00Z', 'just now'], // clock skew: never "-5m ago"
  ])('%s -> %s', (iso, out) => expect(timeAgo(iso, now)).toBe(out));
  it('falls back to a date after a week, and blank for missing dates', () => {
    expect(timeAgo('2026-11-01T12:00:00Z', now)).toMatch(/1 Nov/);
    expect(timeAgo('1970-01-01T00:00:00.000Z', now)).toBe('');
  });
});
