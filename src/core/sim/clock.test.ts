import { describe, expect, it } from 'vitest';
import { dateOf, formatDate, isMonthStart, monthIndexOf } from './clock.ts';

describe('clock', () => {
  it('starts on Jan 1, 2000', () => {
    expect(dateOf(0)).toEqual({ day: 1, month: 1, year: 2000 });
    expect(formatDate(0)).toBe('Jan 1, 2000');
  });

  it('uses 30-day months and 360-day years', () => {
    expect(dateOf(29)).toEqual({ day: 30, month: 1, year: 2000 });
    expect(dateOf(30)).toEqual({ day: 1, month: 2, year: 2000 });
    expect(dateOf(359)).toEqual({ day: 30, month: 12, year: 2000 });
    expect(dateOf(360)).toEqual({ day: 1, month: 1, year: 2001 });
    expect(formatDate(360 * 3 + 30 * 2 + 4)).toBe('Mar 5, 2003');
  });

  it('detects month starts', () => {
    expect(isMonthStart(0)).toBe(true);
    expect(isMonthStart(1)).toBe(false);
    expect(isMonthStart(29)).toBe(false);
    expect(isMonthStart(30)).toBe(true);
    expect(isMonthStart(360)).toBe(true);
    expect(monthIndexOf(59)).toBe(1);
    expect(monthIndexOf(60)).toBe(2);
  });
});
