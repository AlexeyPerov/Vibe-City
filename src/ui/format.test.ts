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
