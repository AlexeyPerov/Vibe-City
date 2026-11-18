// City-wide settings: tax rates and the city name. No cost, no tiles.

import { BALANCE } from '../config/balance.ts';
import { isTaxRate, taxPeakAfterChange } from '../sim/taxes.ts';
import { isZoneKey } from '../types.ts';
import { accepted, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/**
 * A tax rate (GAME_DESIGN proto-3 §5): a whole percent 0–20 (`BALANCE.taxes`). Income takes the new rate
 * at once; a change also remembers the rate it replaces for 90 days, which demand reads while it is higher
 * (`taxPeak`, sim/taxes.ts).
 */
export const setTaxRate: CommandHandler<CommandOf<'setTaxRate'>> = {
  validate(_state, cmd) {
    if (!isZoneKey(cmd.zone)) return rejected('invalid_value', 'zone must be R, C or I');
    if (!isTaxRate(cmd.rate)) {
      const { min, max, step } = BALANCE.taxes;
      return rejected('invalid_value', `rate must be a whole percent ${min}..${max} in steps of ${step}`);
    }
    return accepted();
  },
  apply(state, cmd) {
    const { economy } = state;
    const previous = economy.taxRates[cmd.zone];
    if (previous === cmd.rate) return;
    economy.taxPeak[cmd.zone] = taxPeakAfterChange(economy.taxPeak[cmd.zone], previous, state.tick);
    economy.taxRates[cmd.zone] = cmd.rate;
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
