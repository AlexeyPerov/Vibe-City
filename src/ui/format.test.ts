import { describe, expect, it } from 'vitest';
import {
  formatCompact,
  formatCount,
  formatGameDate,
  formatMoney,
  formatMoneyCompact,
  formatMoneyDelta,
  formatMonthYear,
  formatPercent1,
  formatShare,
  formatSigned,
  roundToSum,
} from './format.ts';

describe('formatMoney', () => {
  it('formats whole dollars with thousands separators', () => {
    expect(formatMoney(1240)).toBe('$1,240');
    expect(formatMoney(0)).toBe('$0');
    expect(formatMoney(20480)).toBe('$20,480');
    expect(formatMoney(1234567.4)).toBe('$1,234,567');
  });

  it('puts the minus before the dollar sign', () => {
    expect(formatMoney(-50)).toBe('-$50');
    expect(formatMoney(-0.2)).toBe('$0');
  });

  it('formats counts', () => {
    expect(formatCount(4096)).toBe('4,096');
  });
});

describe('signed and relative numbers', () => {
  it('signs money deltas, zero without a sign', () => {
    expect(formatMoneyDelta(120)).toBe('+$120');
    expect(formatMoneyDelta(-45)).toBe('-$45');
    expect(formatMoneyDelta(0)).toBe('$0');
    expect(formatMoneyDelta(-0.4)).toBe('$0');
  });

  it('signs demand values', () => {
    expect(formatSigned(42.4)).toBe('+42');
    expect(formatSigned(-7.6)).toBe('-8');
    expect(formatSigned(-0.2)).toBe('0');
  });

  it('formats rates and shares', () => {
    expect(formatPercent1(7)).toBe('7.0%');
    expect(formatPercent1(12.84)).toBe('12.8%');
    expect(formatShare(0.153)).toBe('15%');
  });

  it('keeps axis labels short', () => {
    expect(formatCompact(1240)).toBe('1,240');
    expect(formatCompact(25_300)).toBe('25.3k');
    expect(formatCompact(-12_000)).toBe('-12.0k');
    expect(formatCompact(2_500_000)).toBe('2.5M');
    expect(formatMoneyCompact(9_999)).toBe('$9,999');
    expect(formatMoneyCompact(-25_300)).toBe('-$25.3k');
  });
});

describe('dates', () => {
  it('formats game dates', () => {
    expect(formatGameDate({ day: 12, month: 3, year: 2001 })).toBe('Mar 12, 2001');
    expect(formatMonthYear({ month: 12, year: 2000 })).toBe('Dec 2000');
  });
});

describe('roundToSum', () => {
  it('rounds parts so that they add up to the rounded total, each within 1 of its value', () => {
    const cases: number[][] = [
      [18.04, 0, 1.94], // 19.98 → 20: 18 + 0 + 2
      [10.4, 10.4, 10.4], // 31.2 → 31
      [-48.4, 0, 2.4], // -46 → -46
      [80, 21, 10, -10, -1], // whole numbers stay
      [-8.4, 0], // −8
      [0.3, 0.3, -0.6], // 0
      [],
    ];
    for (const values of cases) {
      const out = roundToSum(values);
      const total = values.reduce((a, v) => a + v, 0);
      expect(out.reduce((a, v) => a + v, 0), JSON.stringify(values)).toBe(Math.round(total) || 0);
      out.forEach((v, i) => expect(Math.abs(v - values[i]!)).toBeLessThan(1));
      out.forEach((v, i) => Number.isInteger(values[i]) && expect(v).toBe(values[i]));
    }
    expect(roundToSum([18.04, 0, 1.94])).toEqual([18, 0, 2]);
    expect(roundToSum([10.4, 10.4, 10.4])).toEqual([11, 10, 10]);
  });
});
