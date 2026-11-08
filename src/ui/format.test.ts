import { describe, expect, it } from 'vitest';
import { formatCount, formatMoney } from './format.ts';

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
