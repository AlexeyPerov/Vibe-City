// Texts of the demand panel (UX review, Medium 5): why R, C and I demand are what they are — since P5-03 the sums of
// their developer types, listed under the terms (P5-08 brings the full window of twelve). Every number comes from the
// core's explanation (`explainDemand`: the terms of the formula the month close runs) or from BALANCE; nothing here
// computes demand.

import { BALANCE } from '../../core/config/balance.ts';
import type { TypeCap } from '../../core/sim/demand-caps.ts';
import type { DemandDriver, DemandFix, DemandTermKey, DemandWhy, TypeDemandWhy } from '../../core/sim/economy.ts';
import type { DeveloperType, ZoneKey } from '../../core/types.ts';
import { dateOf } from '../../core/sim/clock.ts';
import { formatCount, formatMonthYear, formatSigned } from '../format.ts';

const D = BALANCE.demand;
const { neutral: neutralRate } = BALANCE.taxes;
const { highTaxRate } = BALANCE.notifications;
const { from: capFrom, to: capTo } = D.noPowerCap;
/** Residents at which the no-power cap reaches zero: a town without power levels off about here. */
const CAP_ZERO = capFrom + ((capTo - capFrom) * D.max) / (D.max - D.min);
/** "halfway" for the smoothing of 0.5, else the share demand moves at a month's end. */
const STEP = D.smoothing === 0.5 ? 'halfway' : `${Math.round((1 - D.smoothing) * 100)}% of the way`;

const ZONE_NAMES: Record<ZoneKey, string> = { R: 'Residential', C: 'Commercial', I: 'Industrial' };
/** What a zone's demand is about, in a sentence ("Taxes at 12% hold industry back"). */
const NOUNS: Record<ZoneKey, string> = { R: 'homes', C: 'shops', I: 'industry' };
/** "zone more homes" / "zone commercial" / "zone industrial". */
const MORE: Record<ZoneKey, string> = { R: 'zone more homes', C: 'zone commercial', I: 'zone industrial' };

const BALANCE_LABELS: Record<ZoneKey, string> = { R: 'Jobs vs residents', C: 'Residents vs shops and offices', I: 'Residents vs industry' };

/** Names of the developer types (DECISIONS P5-D14). */
const TYPE_NAMES: Record<DeveloperType, string> = {
  R1: 'Low-wealth homes',
  R2: 'Medium-wealth homes',
  R3: 'High-wealth homes',
  Cs1: 'Shops (low wealth)',
  Cs2: 'Shops (medium wealth)',
  Cs3: 'Shops (high wealth)',
  Co2: 'Offices (medium wealth)',
  Co3: 'Offices (high wealth)',
  IA: 'Farms',
  ID: 'Dirty industry',
  IM: 'Manufacturing',
  IHT: 'High-tech industry',
};

/** Short labels of the types (P5-D14: $ in the UI). */
const TYPE_SHORT: Record<DeveloperType, string> = {
  R1: 'R$',
  R2: 'R$$',
  R3: 'R$$$',
  Cs1: 'Cs$',
  Cs2: 'Cs$$',
  Cs3: 'Cs$$$',
  Co2: 'Co$$',
  Co3: 'Co$$$',
  IA: 'IA',
  ID: 'ID',
  IM: 'IM',
  IHT: 'IHT',
};

const whole = (value: number): string => formatCount(Math.round(value));

function taxLabel(why: DemandWhy, zone: ZoneKey): string {
  return `Tax ${formatCount(why.zones[zone].taxRate)}%`;
}

function shortageLabel(why: DemandWhy): string {
  if (why.powerShort && why.waterShort) return 'Power and water shortage';
  return why.powerShort ? 'Power shortage' : 'Water shortage';
}

/** The name of a term in the list. */
function termLabel(key: DemandTermKey, why: DemandWhy, zone: ZoneKey): string {
  switch (key) {
    case 'balance':
      return BALANCE_LABELS[zone];
    case 'tax':
      return taxLabel(why, zone);
    case 'ordinances':
      return 'Ordinances';
    case 'shortage':
      return shortageLabel(why);
    case 'limit':
      return 'Limit';
    case 'no_power':
      return 'No power plant';
    case 'cap':
      return 'Demand caps';
  }
}

/** "R$$ 1,950 of 2,000": the capped kinds of a zone with how full their caps are. */
function cappedKinds(why: DemandWhy, zone: ZoneKey): string {
  const capped = why.zones[zone].types.filter((k) => k.capped && k.cap !== null);
  return capped.map((k) => `${TYPE_SHORT[k.type]} ${whole(k.cap!.used)} of ${whole(k.cap!.cap)}`).join(', ');
}

/** What lifts the caps of a zone's kinds, in a clause. */
const CAP_RELIEF: Record<ZoneKey, string> = {
  R: 'parks, clinics and medical centers raise them',
  C: 'roads to the map edge raise those of offices',
  I: 'freight to the map edge raises those of industry',
};

/** The plain line under a term: the figures it comes from. */
function termDetail(key: DemandTermKey, why: DemandWhy, zone: ZoneKey): string {
  const z = why.zones[zone];
  switch (key) {
    case 'balance': {
      const limit = z.balanceAtLimit ? ' (its limit)' : '';
      if (zone === 'R') {
        return `${whole(why.jobsC + why.jobsI)} jobs and the city's staff want ${whole(z.wanted)} residents of their wealth; there are ${whole(z.have)}${limit}`;
      }
      const people = whole(why.population);
      if (zone === 'C') return `${people} residents want ${whole(z.wanted)} shop and office jobs; there are ${whole(z.have)}${limit}`;
      return `${people} residents want ${whole(z.wanted)} jobs in industry and farms; there are ${whole(z.have)}${limit}`;
    }
    case 'tax': {
      const share = `${formatSigned(Math.round(z.taxFactor * 100))}% of the balance above`;
      if (z.memoryUntil !== null) {
        return `Demand remembers ${formatCount(z.demandRate)}% until ${formatMonthYear(dateOf(z.memoryUntil))}: ${share}`;
      }
      if (z.taxRate < neutralRate) return `Below ${neutralRate}% draws ${NOUNS[zone]}: ${share}`;
      if (z.taxRate === neutralRate) return `${neutralRate}% is neutral; above ${highTaxRate}% demand drops fast`;
      return `Above ${neutralRate}% holds ${NOUNS[zone]} back: ${share}`;
    }
    case 'ordinances':
      return z.ordinanceFactor >= 1
        ? `Ordinances in force draw ${NOUNS[zone]}: +${((z.ordinanceFactor - 1) * 100).toFixed(1)}% of the balance above`
        : `Ordinances in force hold ${NOUNS[zone]} back: -${((1 - z.ordinanceFactor) * 100).toFixed(1)}% of the balance above`;
    case 'shortage':
      return `Every zone loses ${formatCount(-D.shortagePenalty)} while supply is short`;
    case 'limit':
      return `Each kind stays between -${formatCount(BALANCE.typeDemand.scale)} and +${formatCount(BALANCE.typeDemand.scale)}, the bar between ${D.min} and +${D.max}`;
    case 'cap':
      return `Full caps stop growth: ${cappedKinds(why, zone)}; ${CAP_RELIEF[zone]}`;
    case 'no_power':
      return why.noPowerCap !== null && why.noPowerCap < D.max
        ? `Homes capped at ${formatSigned(why.noPowerCap)} now; the cap is zero at ${formatCount(CAP_ZERO)} residents`
        : `From ${formatCount(capFrom)} residents homes get capped, down to zero at ${formatCount(CAP_ZERO)}`;
  }
}

/** What to do about the main driver of a zone, in one sentence. */
function hint(why: DemandWhy, zone: ZoneKey): string {
  const z = why.zones[zone];
  const d: DemandDriver | null = z.driver;
  if (d === null) return 'Nothing pushes this zone much either way.';
  switch (d.term) {
    case 'no_power':
      // Nothing is built without power since proto-3 (P3-08); the cap holds the homes that lost it.
      return `Without power nothing is built and homes stop near ${formatCount(CAP_ZERO)} residents: build a power plant.`;
    case 'cap':
      if (zone === 'R') return 'Homes reached their cap: build parks or plazas to raise it.';
      if (zone === 'C') return 'Offices reached their cap: build a road to the map edge.';
      return 'Industry reached its cap: its freight to the map edge raises it as it grows.';
    case 'shortage':
      return d.fix === 'power'
        ? 'A power shortage holds every zone back: build a power plant.'
        : 'A water shortage holds every zone back: build a water pump.';
    case 'balance':
      if (d.sign > 0) {
        return { R: 'Jobs wait for workers: zone more homes.', C: 'Residents want shops: zone commercial.', I: 'Industry has buyers: zone industrial.' }[zone];
      }
      if (zone === 'R') return 'Homes want jobs: zone commercial or industrial.';
      if (zone === 'C') return 'Shops and offices want more residents: zone more homes.';
      return 'Industry wants more residents to work and buy: zone more homes.';
    case 'tax':
      if (d.sign > 0) return `Low taxes draw ${NOUNS[zone]}: ${MORE[zone]}.`;
      return d.fix === 'taxes'
        ? `Taxes at ${formatCount(z.taxRate)}% hold ${NOUNS[zone]} back: lower them in the budget.`
        : `Taxes are down to ${formatCount(z.taxRate)}%: demand remembers ${formatCount(z.demandRate)}% for up to ${BALANCE.taxes.memoryDays} days.`;
    default:
      return '';
  }
}

const FIX_LABELS: Record<DemandFix, string> = {
  zone_R: 'Zone homes',
  zone_C: 'Zone commercial',
  zone_I: 'Zone industrial',
  road: 'Build a road',
  power: 'Build a power plant',
  water: 'Build a water pump',
  taxes: 'Open the budget',
  desirability: 'Show desirability',
  park: 'Build a plaza',
  edge_road: 'Build a road to the edge',
};

/** Where a cap comes from: "2,000 to start, +4,000 parks, +20 clinics". */
function capSources(cap: TypeCap): string {
  const parts = [`${whole(cap.initial)} to start`];
  const { parks, clinics, connections, freight } = cap.relief;
  if (parks > 0) parts.push(`+${whole(parks)} parks`);
  if (clinics > 0) parts.push(`+${whole(clinics)} clinics`);
  if (connections > 0) parts.push(`+${whole(connections)} links to the map edge`);
  if (freight > 0) parts.push(`+${whole(freight)} freight`);
  return parts.join(', ');
}

/** One kind's tooltip: its demand now against what it has, and its cap (P5-04). */
function typeDetail(kind: Pick<TypeDemandWhy, 'have' | 'wanted' | 'cap' | 'capped'>): string {
  const base = `${formatCount(Math.round(kind.have))} of ${formatCount(Math.round(kind.wanted))} wanted`;
  if (kind.cap === null) return `${base}; no cap`;
  const full = kind.capped ? ' (holds it back)' : '';
  return `${base}; cap ${whole(kind.cap.cap)}${full}: ${capSources(kind.cap)}`;
}

export const demandTexts = {
  title: 'Demand',
  zoneNames: ZONE_NAMES,
  /** The bar's tooltip: the value, the main driver in a sentence and the click. */
  bar: (why: DemandWhy, zone: ZoneKey): string =>
    `${ZONE_NAMES[zone]} demand ${formatSigned(why.zones[zone].now)}. ${hint(why, zone)} Click for why.`,
  /** The bar's accessible name. */
  barLabel: (zone: ZoneKey, value: number): string => `${ZONE_NAMES[zone]} demand: ${formatSigned(value)}`,
  panel: 'Why demand is what it is',
  zoneTab: (zone: ZoneKey): string => `${ZONE_NAMES[zone]} demand`,
  heading: (zone: ZoneKey): string => `${ZONE_NAMES[zone]} demand`,
  nowHint: 'Demand now: the bars show it. It was set at the end of last month.',
  /** Where demand is heading and where it will be after this month, if the city stays as it is. */
  course: (target: number, next: number): string => `Heading for ${formatSigned(target)}: about ${formatSigned(next)} next month`,
  courseHint: `The target is what this month's end would give the city as it is now. At each month's end demand moves ${STEP} to its target.`,
  termLabel,
  termDetail,
  target: 'Target',
  hint,
  fixLabels: FIX_LABELS,
  typeNames: TYPE_NAMES,
  typeShort: TYPE_SHORT,
  types: 'By kind',
  typesHint: `Demand of each kind of building, -${BALANCE.typeDemand.scale} to +${BALANCE.typeDemand.scale}; the bar is their sum`,
  /** One kind's line: its demand now, what it has and its cap. */
  typeDetail,
  /** The cap column of a kind: "1,950 / 2,000", or a dash for shops. */
  typeCap: (kind: Pick<TypeDemandWhy, 'cap'>): string => (kind.cap === null ? '—' : `${whole(kind.cap.used)} / ${whole(kind.cap.cap)}`),
  capHint: 'Used / cap: near its cap a kind stops growing',
  close: 'Close (Esc)',
};
