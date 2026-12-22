// Taxes by developer type (GAME_DESIGN proto-3 §5, proto-5 §5, §8; P3-03, by type P5-03): the rate range in tenths of a
// percent, the 90-day memory of a raised rate that demand reads (`economy.taxPeak`) and the effect of a rate on demand
// as a share of the type's balance term (AP-03). Income follows the rate set now (`taxIncome`, finance.ts). Pure
// functions; the writer of the memory is `setTaxRate` (rules/cmd-city.ts).
// Rates are kept as whole tenths of a percent 0–200 (answer В6 «а», DECISIONS P5-D13); every formula reads the percent
// (`percentOf`): tenths / 10.

import { BALANCE } from '../config/balance.ts';
import type { EconomyState, TaxPeak } from '../state.ts';
import { DEVELOPER_TYPES, perType, type DeveloperType, type PerType, type ZoneKey } from '../types.ts';

const T = BALANCE.taxes;
const W = BALANCE.wealthTaxes;

/** A rate the state may hold and `setTaxRate` accepts: whole tenths of a percent `0..wealthTaxes.maxTenths` (0–20 %). */
export function isTaxRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isInteger(rate) && rate >= T.min * W.tenthsPerPercent && rate <= W.maxTenths;
}

/** The percent a rate in tenths stands for (90 → 9). */
export function percentOf(tenths: number): number {
  return tenths / W.tenthsPerPercent;
}

/** Tenths of a percent for a percent (9 → 90), rounded to a whole tenth. */
export function tenthsOf(percent: number): number {
  return Math.round(percent * W.tenthsPerPercent);
}

/**
 * What a rate (tenths) does to demand, as a share of the type's balance term (BALANCE §9 P limits, shape AP-03):
 * 0 at the neutral 9 %; below it linear up to +0.35 at 0 %; above it `−3.5 · ((t − 9) / 11)²`, −3.5 at 20 %.
 * The demand term is `factor · |balance|` (`computeDemand`).
 */
export function taxDemandFactor(tenths: number): number {
  const rate = percentOf(tenths);
  const { neutral, min, max } = T;
  const { low, high, power } = T.demand;
  if (rate <= neutral) return (low * (neutral - rate)) / (neutral - min);
  return -high * ((rate - neutral) / (max - neutral)) ** power;
}

/** The developer types of a zone (R: R1–R3; C: Cs1–Cs3, Co2, Co3; I: IA, ID, IM, IHT), in the canonical order. */
export function zoneTypes(zone: ZoneKey): readonly DeveloperType[] {
  return ZONE_TYPES[zone];
}

const ZONE_TYPES: Readonly<Record<ZoneKey, readonly DeveloperType[]>> = {
  R: DEVELOPER_TYPES.filter((t) => BALANCE.developers.types[t].zone === 'R'),
  C: DEVELOPER_TYPES.filter((t) => BALANCE.developers.types[t].zone === 'C'),
  I: DEVELOPER_TYPES.filter((t) => BALANCE.developers.types[t].zone === 'I'),
};

/**
 * The rate demand reads for a type at `tick`: the remembered peak while it holds (`tick < untilTick`) if it is above the
 * rate set now, else the rate set now. A raise acts at once, a cut only once the memory runs out (BALANCE §9 P: the
 * highest rate of the last 90 days).
 */
export function demandTaxRate(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, type: DeveloperType, tick: number): number {
  const set = economy.taxRates[type];
  const peak = economy.taxPeak[type];
  return tick < peak.untilTick ? Math.max(set, peak.rate) : set;
}

export function demandTaxRates(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, tick: number): PerType<number> {
  return perType((t) => demandTaxRate(economy, t, tick));
}

/**
 * The tick until which a remembered rate above the one set now keeps holding demand back, or `null` when demand reads
 * the rate set now.
 */
export function taxMemoryUntil(economy: Pick<EconomyState, 'taxRates' | 'taxPeak'>, type: DeveloperType, tick: number): number | null {
  const peak = economy.taxPeak[type];
  return tick < peak.untilTick && peak.rate > economy.taxRates[type] ? peak.untilTick : null;
}

/**
 * The memory after the rate of a type changes at `tick` from `previous`: the previous rate was in effect until now, so
 * it is remembered for `taxes.memoryDays` — unless a higher remembered rate still holds, which keeps its own end (one
 * record per type: a lower rate cut while a higher peak holds is not remembered past that peak, DECISIONS P3-D15).
 */
export function taxPeakAfterChange(peak: TaxPeak, previous: number, tick: number): TaxPeak {
  if (tick < peak.untilTick && peak.rate > previous) return peak;
  return { rate: previous, untilTick: tick + T.memoryDays };
}

/**
 * The rate the zone's slider shows (the bridge of P5-D17 until P5-06's twelve rates): the rate of the zone's first type
 * — the slider sets every type of its zone at once, so they agree unless a save or a test set them apart.
 */
export function zoneTaxRate(rates: PerType<number>, zone: ZoneKey): number {
  return rates[ZONE_TYPES[zone][0]!];
}
