// City-wide settings: tax rates and the city name. No cost, no tiles.

import { BALANCE } from '../config/balance.ts';
import { taxPeakAfterChange, tenthsOf, zoneTypes } from '../sim/taxes.ts';
import { isZoneKey } from '../types.ts';
import { accepted, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/** A rate the zone's slider sends (the bridge of P5-D17 until P5-06): a whole percent `taxes.min..max` in steps of `taxes.step`. */
export function isZoneTaxPercent(rate: unknown): rate is number {
  const { min, max, step } = BALANCE.taxes;
  return typeof rate === 'number' && Number.isInteger(rate) && rate >= min && rate <= max && (rate - min) % step === 0;
}

/**
 * The tax rate of a zone (GAME_DESIGN proto-3 §5, proto-5 §8): a whole percent 0–20 (`BALANCE.taxes`) that sets every
 * developer type of the zone (the bridge of P5-D17 until P5-06 sets the twelve rates one by one, in tenths); the state
 * keeps each type's rate in tenths of a percent (P5-D13). Income takes the new rate at once; a change also remembers
 * the rate each type had for 90 days, which its demand reads while it is higher (`taxPeak`, sim/taxes.ts).
 */
export const setTaxRate: CommandHandler<CommandOf<'setTaxRate'>> = {
  validate(_state, cmd) {
    if (!isZoneKey(cmd.zone)) return rejected('invalid_value', 'zone must be R, C or I');
    if (!isZoneTaxPercent(cmd.rate)) {
      const { min, max, step } = BALANCE.taxes;
      return rejected('invalid_value', `rate must be a whole percent ${min}..${max} in steps of ${step}`);
    }
    return accepted();
  },
  apply(state, cmd) {
    const { economy } = state;
    const rate = tenthsOf(cmd.rate);
    for (const t of zoneTypes(cmd.zone)) {
      const previous = economy.taxRates[t];
      if (previous === rate) continue;
      economy.taxPeak[t] = taxPeakAfterChange(economy.taxPeak[t], previous, state.tick);
      economy.taxRates[t] = rate;
    }
  },
};

export const setCityName: CommandHandler<CommandOf<'setCityName'>> = {
  validate(_state, cmd) {
    if (typeof cmd.name !== 'string') return rejected('invalid_value', 'name must be a string');
    const name = cmd.name.trim();
    if (name.length === 0 || name.length > BALANCE.city.nameMaxLength) {
      return rejected('invalid_value', `name must be 1..${BALANCE.city.nameMaxLength} characters`);
    }
    return accepted();
  },
  apply(state, cmd) {
    state.meta.name = cmd.name.trim();
  },
};
