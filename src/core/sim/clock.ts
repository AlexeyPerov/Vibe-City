// Game calendar (D-14): 1 tick = 1 day, 30-day months, 12-month (360-day) years, from Jan 1, 2000.

import { BALANCE } from '../config/balance.ts';

export interface GameDate {
  /** 1..30 */
  day: number;
  /** 1..12 */
  month: number;
  year: number;
}

const { daysPerMonth, monthsPerYear, startYear } = BALANCE.time;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function dateOf(tick: number): GameDate {
  const monthIndex = Math.floor(tick / daysPerMonth);
  return {
    day: (tick % daysPerMonth) + 1,
    month: (monthIndex % monthsPerYear) + 1,
    year: startYear + Math.floor(monthIndex / monthsPerYear),
  };
}

/** Whether `tick` is the first day of a month (tick 0 included). */
export function isMonthStart(tick: number): boolean {
  return tick % daysPerMonth === 0;
}

/** Index of the month containing `tick`: 0 for Jan 2000. */
export function monthIndexOf(tick: number): number {
  return Math.floor(tick / daysPerMonth);
}

/** Developer-facing date, e.g. `Mar 5, 2001`. UI formats dates through i18n. */
export function formatDate(tick: number): string {
  const { day, month, year } = dateOf(tick);
  return `${MONTH_NAMES[month - 1] ?? '?'} ${day}, ${year}`;
}
