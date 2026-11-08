// Number formatting for the UI (en-US).

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** `$1,240`, `-$50`: whole dollars. */
export function formatMoney(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}$${whole.format(Math.abs(rounded))}`;
}

/** `1,240`. */
export function formatCount(value: number): string {
  return whole.format(value);
}
