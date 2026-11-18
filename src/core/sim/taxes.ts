// Taxes R/C/I (GAME_DESIGN proto-3 §5, P3-03): the rate range, the 90-day memory of a raised rate that
// demand reads (`economy.taxPeak`) and the effect of a rate on demand as a share of the zone's balance term
// (AP-03). Income follows the rate set now (`taxIncome`, finance.ts). Pure functions; the writer of the
// memory is `setTaxRate` (rules/cmd-city.ts).

import { BALANCE } from '../config/balance.ts';
import type { EconomyState, PerZone, TaxPeak } from '../state.ts';
import { ZONE_KEYS, type ZoneKey } from '../types.ts';

const T = BALANCE.taxes;

/** A rate `setTaxRate` accepts: a whole percent `taxes.min..max` in steps of `taxes.step` (AP-18). */
export function isTaxRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isInteger(rate) && rate >= T.min && rate <= T.max && (rate - T.min) % T.step === 0;
}

/**
 * What a rate does to demand, as a share of the zone's balance term (BALANCE §9 P limits, shape AP-03):
 * 0 at the neutral 9 %; below it linear up to +0.35 at 0 %; above it `−3.5 · ((t − 9) / 11)²`, −3.5 at 20 %.
 * The demand term is `factor · |balance|` (`computeDemand`).
 */
export function taxDemandFactor(rate: number): number {
  const { neutral, min, max } = T;
  const { low, high, power } = T.demand;
  if (rate <= neutral) return (low * (neutral - rate)) / (neutral - min);
  return -high * ((rate - neutral) / (max - neutral)) ** power;
}

/**
 * The rate demand reads for a zone at `tick`: the remembered peak while it holds (`tick < untilTick`) if it
 * is above the rate set now, else the rate set now. A raise acts at once, a cut only once the memory runs
 * out (BALANCE §9 P: the highest rate of the last 90 days).
 */
export function demandTaxRate(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, zone: ZoneKey, tick: number): number {
  const set = economy.taxRates[zone];
  const peak = economy.taxPeak[zone];
  return tick < peak.untilTick ? Math.max(set, peak.rate) : set;
}

export function demandTaxRates(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, tick: number): PerZone<number> {
  const out: PerZone<number> = { R: 0, C: 0, I: 0 };
  for (const z of ZONE_KEYS) out[z] = demandTaxRate(economy, z, tick);
  return out;
}

/**
 * The tick until which a remembered rate above the one set now keeps holding demand back, or `null` when
 * demand reads the rate set now.
 */
export function taxMemoryUntil(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, zone: ZoneKey, tick: number): number | null {
  const peak = economy.taxPeak[zone];
  return tick < peak.untilTick && peak.rate > economy.taxRates[zone] ? peak.untilTick : null;
}

/**
 * The memory after the rate of a zone changes at `tick` from `previous`: the previous rate was in effect
 * until now, so it is remembered for `taxes.memoryDays` — unless a higher remembered rate still holds, which
 * keeps its own end (one record per zone: a lower rate cut while a higher peak holds is not remembered past
 * that peak, DECISIONS P3-D15).
 */
export function taxPeakAfterChange(peak: TaxPeak, previous: number, tick: number): TaxPeak {
  if (tick < peak.untilTick && peak.rate > previous) return peak;
  return { rate: previous, untilTick: tick + T.memoryDays };
}
