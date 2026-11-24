// Number and date formatting for the UI (en-US).

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const upToOneDecimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const oneDecimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `$1,240`, `-$50`: whole dollars. */
export function formatMoney(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}$${whole.format(Math.abs(rounded))}`;
}

const cents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** `$0.10`, `$10`: a rate that may be fractional (road upkeep a tile, P3-D04); whole rates as `formatMoney`. */
export function formatMoneyRate(value: number): string {
  if (Number.isInteger(value)) return formatMoney(value);
  const sign = value < 0 ? '-' : '';
  return `${sign}$${cents.format(Math.abs(value))}`;
}

/** `+$120`, `-$45`, `$0`: a change of money. */
export function formatMoneyDelta(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${formatMoney(rounded)}` : formatMoney(rounded);
}

/** `1,240`. */
export function formatCount(value: number): string {
  return whole.format(value);
}

/** `1,240`, `2.7`: an amount that may be fractional (MWh and m³ under a conservation ordinance, P3-10), one decimal at most. */
export function formatAmount(value: number): string {
  return upToOneDecimal.format(value);
}

/** `+42`, `-7`, `0`: a signed whole number (demand). */
export function formatSigned(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${rounded}` : `${rounded === 0 ? 0 : rounded}`;
}

/**
 * Whole numbers for parts of a total that add up to the rounded total (largest remainder): the demand
 * panel's terms show `+18 0 +2 = +20`, never `+18 0 +2 = +19`. Each part differs from its value by less than 1.
 */
export function roundToSum(values: readonly number[]): number[] {
  const total = Math.round(values.reduce((sum, v) => sum + v, 0));
  const out = values.map((v) => Math.floor(v));
  let missing = total - out.reduce((sum, v) => sum + v, 0);
  const order = values.map((v, i) => ({ i, rest: v - Math.floor(v) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0; k < order.length && missing > 0; k++, missing--) out[order[k]!.i]! += 1;
  return out;
}

/** `7.0%` for 7, `12.8%`. */
export function formatPercent1(value: number): string {
  return `${oneDecimal.format(value)}%`;
}

/** `15%` for 0.153 (a share). */
export function formatShare(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** `1.2k` above 10 000, else `1,240` — compact axis labels. */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${oneDecimal.format(value / 1_000_000)}M`;
  if (abs >= 10_000) return `${oneDecimal.format(value / 1000)}k`;
  return whole.format(value);
}

/** `$25.3k` from 10 000 up, else `$1,240`. */
export function formatMoneyCompact(value: number): string {
  if (Math.abs(value) < 10_000) return formatMoney(value);
  return `${value < 0 ? '-' : ''}$${formatCompact(Math.abs(value))}`;
}

export interface DateParts {
  day: number;
  /** 1..12 */
  month: number;
  year: number;
}

/** `Mar 12, 2001`. */
export function formatGameDate(d: DateParts): string {
  return `${MONTHS[d.month - 1] ?? '?'} ${d.day}, ${d.year}`;
}

/** `Mar 2001`. */
export function formatMonthYear(d: Pick<DateParts, 'month' | 'year'>): string {
  return `${MONTHS[d.month - 1] ?? '?'} ${d.year}`;
}

const savedAtFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `Nov 9, 2026, 14:05` (local time) for an ISO time; `''` when it does not parse. */
export function formatSavedAt(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : savedAtFormat.format(time);
}
