import { describe, expect, it } from 'vitest';
import type { DemandDriver, DemandTerm, DemandWhy, ZoneDemandWhy } from '../../core/sim/economy.ts';
import type { ZoneKey } from '../../core/types.ts';
import { demandTexts as t } from './demand.ts';

function zone(over: Partial<ZoneDemandWhy> = {}): ZoneDemandWhy {
  const terms: DemandTerm[] = over.terms ?? [
    { key: 'balance', value: 18 },
    { key: 'tax', value: 0 },
  ];
  return {
    now: 20,
    target: terms.reduce((a, x) => a + x.value, 0),
    next: 19,
    terms,
    wanted: 3650,
    have: 2980,
    balanceAtLimit: false,
    taxRate: 9,
    demandRate: 9,
    memoryUntil: null,
    taxFactor: 0,
    ordinanceFactor: 1,
    driver: null,
    ...over,
  };
}

/** A city of 7,843 residents, 3,620 jobs and 2,980 workers, joined to the highway, with power and water. */
function city(zones: Partial<Record<ZoneKey, Partial<ZoneDemandWhy>>> = {}, over: Partial<DemandWhy> = {}): DemandWhy {
  return {
    zones: { R: zone(zones.R), C: zone(zones.C), I: zone(zones.I) },
    population: 7843,
    jobsC: 1396,
    jobsI: 2224,
    workforce: 2980,
    connected: true,
    desirabilityR: 59.7,
    powerShort: false,
    waterShort: false,
    noPowerCap: null,
    ...over,
  };
}

const driven = (driver: DemandDriver, z: Partial<ZoneDemandWhy> = {}): Partial<ZoneDemandWhy> => ({ ...z, driver });

describe('demand texts', () => {
  it('name each term of the formula with the figures it comes from', () => {
    const why = city({ C: { wanted: 1580.6, have: 1396 }, I: { wanted: 2559.76, have: 2224 } });
    expect(t.termLabel('balance', why, 'R')).toBe('Jobs vs workers');
    expect(t.termDetail('balance', why, 'R')).toBe('3,620 jobs + 30 newcomers vs 2,980 workers');
    expect(t.termLabel('balance', why, 'C')).toBe('Shoppers vs shops');
    expect(t.termDetail('balance', why, 'C')).toBe('7,843 residents want 1,581 shop jobs; there are 1,396');
    expect(t.termLabel('balance', why, 'I')).toBe('Buyers vs industry');
    expect(t.termDetail('balance', why, 'I')).toBe('7,843 residents and highway trade want 2,560 factory jobs; there are 2,224');
    const cut = city({ I: { wanted: 12.8, have: 104 } }, { population: 40, connected: false });
    expect(t.termDetail('balance', cut, 'I')).toBe('40 residents want 13 factory jobs; there are 104. No road to the highway: no outside trade');
    const limit = city({ C: { balanceAtLimit: true, wanted: 52, have: 0 } }, { population: 200 });
    expect(t.termDetail('balance', limit, 'C')).toBe('200 residents want 52 shop jobs; there are 0 (its limit)');

    expect(t.termLabel('desirability', why, 'R')).toBe('Desirability');
    expect(t.termDetail('desirability', why, 'R')).toBe('Homes average 60 (50 is neutral)');
    expect(t.termDetail('limit', why, 'R')).toBe('Demand stays between -100 and +100');
  });

  it('the tax term: neutral, low, high, and a higher rate demand still remembers', () => {
    expect(t.termLabel('ordinances', city(), 'I')).toBe('Ordinances');
    expect(t.termDetail('ordinances', city({ I: { ordinanceFactor: 0.9967 * 0.995 } }), 'I')).toBe('Ordinances in force hold industry back: -0.8% of the balance above');
    expect(t.termLabel('tax', city(), 'R')).toBe('Tax 9%');
    expect(t.termDetail('tax', city(), 'R')).toBe('9% is neutral; above 12% demand drops fast');
    expect(t.termDetail('tax', city({ C: { taxRate: 0, demandRate: 0, taxFactor: 0.35 } }), 'C')).toBe('Below 9% draws shops: +35% of the balance above');
    expect(t.termDetail('tax', city({ I: { taxRate: 15, demandRate: 15, taxFactor: -1.0413 } }), 'I')).toBe(
      'Above 9% holds industry back: -104% of the balance above',
    );
    const remembered = city({ I: { taxRate: 9, demandRate: 15, memoryUntil: 100, taxFactor: -1.0413 } });
    expect(t.termLabel('tax', remembered, 'I')).toBe('Tax 9%');
    expect(t.termDetail('tax', remembered, 'I')).toBe('Demand remembers 15% until Apr 2000: -104% of the balance above');
  });

  it('the shortage and the no-power cap say what they cost', () => {
    expect(t.termLabel('shortage', city({}, { powerShort: true }), 'C')).toBe('Power shortage');
    expect(t.termLabel('shortage', city({}, { waterShort: true }), 'C')).toBe('Water shortage');
    expect(t.termLabel('shortage', city({}, { powerShort: true, waterShort: true }), 'C')).toBe('Power and water shortage');
    expect(t.termDetail('shortage', city({}, { powerShort: true }), 'C')).toBe('Every zone loses 10 while supply is short');
    expect(t.termLabel('no_power', city({}, { noPowerCap: 60 }), 'R')).toBe('No power plant');
    expect(t.termDetail('no_power', city({}, { noPowerCap: 60, population: 600 }), 'R')).toBe(
      'Homes capped at +60 now; the cap is zero at 900 residents',
    );
    expect(t.termDetail('no_power', city({}, { noPowerCap: 100, population: 200 }), 'R')).toBe(
      'From 400 residents homes get capped, down to zero at 900',
    );
  });

  it('one hint for the main driver of each zone', () => {
    const balance = (sign: 1 | -1, fix: DemandDriver['fix']): DemandDriver => ({ term: 'balance', sign, fix });
    expect(t.hint(city({ R: driven(balance(1, 'zone_R')) }), 'R')).toBe('Jobs wait for workers: zone more homes.');
    expect(t.hint(city({ R: driven(balance(-1, 'zone_C')) }), 'R')).toBe('Homes want jobs: zone commercial or industrial.');
    expect(t.hint(city({ C: driven(balance(1, 'zone_C')) }), 'C')).toBe('Residents want shops: zone commercial.');
    expect(t.hint(city({ C: driven(balance(-1, 'zone_R')) }), 'C')).toBe('Shops want more customers: zone more homes.');
    expect(t.hint(city({ I: driven(balance(1, 'zone_I')) }), 'I')).toBe('Industry has buyers: zone industrial.');
    expect(t.hint(city({ I: driven(balance(-1, 'road')) }), 'I')).toBe('Industry has no outside buyers: connect a road to the highway.');
    expect(t.hint(city({ I: driven(balance(-1, 'zone_R')) }), 'I')).toBe('Industry wants more residents to work and buy: zone more homes.');

    const tax = (sign: 1 | -1, fix: DemandDriver['fix']): DemandDriver => ({ term: 'tax', sign, fix });
    expect(t.hint(city({ I: driven(tax(-1, 'taxes'), { taxRate: 12 }) }), 'I')).toBe('Taxes at 12% hold industry back: lower them in the budget.');
    expect(t.hint(city({ I: driven(tax(-1, null), { taxRate: 9, demandRate: 15, memoryUntil: 100 }) }), 'I')).toBe(
      'Taxes are down to 9%: demand remembers 15% for up to 90 days.',
    );
    expect(t.hint(city({ C: driven(tax(1, 'zone_C'), { taxRate: 3 }) }), 'C')).toBe('Low taxes draw shops: zone commercial.');

    expect(t.hint(city({ R: driven({ term: 'desirability', sign: -1, fix: 'desirability' }) }), 'R')).toBe(
      'Homes here are unattractive: parks, services and less pollution help.',
    );
    expect(t.hint(city({ R: driven({ term: 'desirability', sign: 1, fix: 'zone_R' }) }), 'R')).toBe('People like living here: zone more homes.');
    expect(t.hint(city({ R: driven({ term: 'no_power', sign: -1, fix: 'power' }) }), 'R')).toBe(
      'Without power nothing is built and homes stop near 900 residents: build a power plant.',
    );
    expect(t.hint(city({ C: driven({ term: 'shortage', sign: -1, fix: 'power' }) }), 'C')).toBe(
      'A power shortage holds every zone back: build a power plant.',
    );
    expect(t.hint(city({ C: driven({ term: 'shortage', sign: -1, fix: 'water' }) }), 'C')).toBe(
      'A water shortage holds every zone back: build a water pump.',
    );
    expect(t.hint(city(), 'C')).toBe('Nothing pushes this zone much either way.');
  });

  it('the bar tooltip: the value, the hint and the click; the course of demand', () => {
    const why = city({ R: driven({ term: 'balance', sign: -1, fix: 'zone_I' }, { now: -38.4 }) });
    expect(t.bar(why, 'R')).toBe('Residential demand -38. Homes want jobs: zone commercial or industrial. Click for why.');
    expect(t.barLabel('C', 10.5)).toBe('Commercial demand: +11');
    expect(t.course(-46.2, -42.3)).toBe('Heading for -46: about -42 next month');
    expect(t.courseHint).toContain('halfway');
    for (const fix of Object.keys(t.fixLabels)) expect(t.fixLabels[fix as keyof typeof t.fixLabels].length).toBeGreaterThan(0);
  });
});
