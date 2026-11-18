import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deserialize, parseSaveText } from '../../persistence/format.ts';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { emptyExpenses } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { nextFloat, nextInt, seedRng } from '../rng.ts';
import { validateCommand } from '../rules/validate.ts';
import type { GameState } from '../state.ts';
import { ZONE_KEYS, ZoneType, type ZoneKey } from '../types.ts';
import type { NewBuilding } from '../world/buildings.ts';
import { idx } from '../world/world.ts';
import { isMonthStart } from './clock.ts';
import {
  computeBudget,
  computeDemand,
  computeStats,
  DRIVER_MIN,
  economyMonthly,
  explainDemand,
  monthNet,
  nextEffectiveRates,
  noPowerCap,
  taxMod,
  type DemandTermKey,
  type DemandWhy,
} from './economy.ts';
import { avgDesirability } from './fields.ts';
import { place, setDesirability, zoneRect } from './growth-fixtures.ts';
import { stepTick, SYSTEMS } from './tick.ts';

const { incomePerUnit } = BALANCE.economy;
const { historyMonths } = BALANCE.finance;

/**
 * Stamped cities here are fixtures for the formulas, not lots that obey the growth rules (no road
 * access, stage 2 without power): run every real system but growth (T08).
 */
const ECONOMY_SYSTEMS = SYSTEMS.filter((s) => s.name !== 'growth');

/** Runs the real systems until the current month is closed (the tick lands on the 1st of the next one). */
function closeMonth(state: GameState): SimEvent[] {
  const events: SimEvent[] = [];
  do events.push(...stepTick(state, [], ECONOMY_SYSTEMS).events);
  while (!isMonthStart(state.tick));
  return events;
}

function closeMonths(state: GameState, months: number): void {
  for (let m = 0; m < months; m++) closeMonth(state);
}

/** A road of `length` tiles going south from the highway at column `x`: connected to it. */
function connectedRoad(state: GameState, x = 5, length = 4): void {
  const path = Array.from({ length }, (_, k) => ({ x, y: HIGHWAY_ROW + 1 + k }));
  expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
}

type Spec = Partial<NewBuilding> & { kind: NewBuilding['kind'] };

/** Stamps `count` buildings of `spec` on free tiles of a row below the highway (x from `x0`). */
function stampRow(state: GameState, y: number, x0: number, count: number, spec: Spec): void {
  const step = spec.w === 2 ? 2 : 1;
  for (let k = 0; k < count; k++) stampBuilding(state, { ...spec, x: x0 + k * step, y });
}

describe('computeStats', () => {
  it('counts residents and jobs of active R/C/I buildings only, by stage', () => {
    const state = blankGame();
    state.stats.powerSupply = 500;
    state.stats.waterDemand = 12;
    stampBuilding(state, { x: 10, y: 10, kind: 'R', level: 1 });
    stampBuilding(state, { x: 11, y: 10, kind: 'R', level: 3 });
    stampBuilding(state, { x: 12, y: 10, kind: 'R', level: 3, w: 2, h: 2 });
    stampBuilding(state, { x: 14, y: 10, kind: 'R', level: 2, state: 'construction' });
    stampBuilding(state, { x: 15, y: 10, kind: 'R', level: 2, state: 'abandoned' });
    stampBuilding(state, { x: 16, y: 10, kind: 'C', level: 2 });
    stampBuilding(state, { x: 17, y: 10, kind: 'I', level: 3, w: 2, h: 2 });
    stampPlaceable(state, 'coal_plant', 24, 10);
    stampBuilding(state, { x: 22, y: 10, kind: 'R', level: 3, w: 2, h: 2 });

    const stats = computeStats(state);
    const P = 8 + 45 + 220 + 220;
    expect(stats).toMatchObject({ population: P, jobsC: 10, jobsI: 120, powerSupply: 500, waterDemand: 12 });
    expect(BALANCE.demand.workforceShare * P).toBeCloseTo(187.34);
    expect(stats.workforce).toBe(187); // rounded
    expect(stats.employed).toBe(130);
    expect(stats.unemployment).toBeCloseTo((187 - 130) / 187);
    expect(stats.jobFill).toBe(1);
    // Fewer workers than jobs: everybody works, some jobs stay open.
    const small = computeStats(blankGame());
    expect(small).toMatchObject({ workforce: 0, employed: 0 });
    stampBuilding(state, { x: 10, y: 14, kind: 'I', level: 3, w: 2, h: 2 });
    const busy = computeStats(state);
    expect(busy).toMatchObject({ jobsI: 240, employed: 187, unemployment: 0 });
    expect(busy.jobFill).toBeCloseTo(187 / 250);
    expect(stats.buildingsByLevel).toEqual({
      R: { 1: 1, 2: 0, 3: 1, big: 2 },
      C: { 1: 0, 2: 1, 3: 0, big: 0 },
      I: { 1: 0, 2: 0, 3: 0, big: 1 },
    });
  });

  it('an empty city has no unemployment and no filled jobs', () => {
    expect(computeStats(blankGame())).toMatchObject({ population: 0, workforce: 0, unemployment: 0, jobFill: 0 });
  });
});

describe('demand', () => {
  it('empty city with a road connected to the highway: R, C and I demand positive', () => {
    const state = blankGame();
    connectedRoad(state);
    closeMonth(state);
    const { R, C, I } = state.economy.demand;
    expect(R).toBeGreaterThan(0);
    expect(C).toBeGreaterThan(0);
    expect(I).toBeGreaterThan(0);
  });

  it('without an ordinary road connected to the highway I demand is lower (no external market)', () => {
    const connected = blankGame();
    connectedRoad(connected);
    const highwayOnly = blankGame();
    const isolated = blankGame();
    run(isolated, { type: 'buildRoad', path: [{ x: 5, y: 20 }, { x: 5, y: 21 }] });
    for (const s of [connected, highwayOnly, isolated]) closeMonth(s);
    expect(highwayOnly.economy.demand.I).toBeLessThan(connected.economy.demand.I);
    expect(isolated.economy.demand.I).toBe(highwayOnly.economy.demand.I);
    // The external market is the only difference: R and C do not care.
    expect(highwayOnly.economy.demand.R).toBe(connected.economy.demand.R);
    // Raw I is 100 (clamped) with the external market and 0 without it.
    expect(computeDemand(connected, computeStats(connected)).raw.I).toBe(BALANCE.demand.max);
    expect(computeDemand(highwayOnly, computeStats(highwayOnly)).raw.I).toBe(0);
  });

  it('more jobs (C/I buildings) raise R demand', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 10, { kind: 'R' }); // P = 80
    const before = computeDemand(state, computeStats(state)).target.R;
    stampRow(state, 12, 8, 2, { kind: 'C', level: 3 });
    stampRow(state, 13, 8, 2, { kind: 'I', level: 2 });
    const after = computeDemand(state, computeStats(state)).target.R;
    expect(after).toBeGreaterThan(before);
  });

  it('more residents without jobs lower R demand and raise unemployment', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40, W = 20
    stampRow(state, 12, 8, 1, { kind: 'C', level: 3 }); // 22 jobs: everybody works
    const statsBefore = computeStats(state);
    const before = computeDemand(state, statsBefore).target.R;
    stampRow(state, 11, 8, 10, { kind: 'R' }); // P = 120, W = 60
    const statsAfter = computeStats(state);
    expect(statsBefore.unemployment).toBe(0);
    expect(statsAfter.unemployment).toBeGreaterThan(BALANCE.notifications.highUnemployment);
    expect(computeDemand(state, statsAfter).target.R).toBeLessThan(before);
  });

  it('too much commerce for the population drives C demand below zero', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40 → targetJc = 20
    stampRow(state, 12, 8, 5, { kind: 'C', level: 3 }); // Jc = 110
    closeMonths(state, 2);
    expect(state.economy.demand.C).toBeLessThan(0);
    expect(computeDemand(state, state.stats).raw.C).toBeLessThan(0);
  });

  it('demand is smoothed: half of last month plus half of the target', () => {
    const state = blankGame();
    connectedRoad(state);
    closeMonth(state);
    const first = { ...state.economy.demand };
    const { target } = computeDemand(state, state.stats);
    closeMonth(state);
    for (const z of ['R', 'C', 'I'] as ZoneKey[]) {
      expect(first[z]).toBeCloseTo(0.5 * target[z]); // from 0
      expect(state.economy.demand[z]).toBeCloseTo(0.5 * first[z] + 0.5 * target[z]);
    }
  });

  it('taxMod matches the GAME_DESIGN checkpoints', () => {
    const points: [rate: number, mod: number][] = [
      [0, 21],
      [7, 0],
      [12, -15],
      [15, -42],
      [20, -167],
    ];
    for (const [rate, mod] of points) expect(taxMod(rate), `${rate}%`).toBeCloseTo(mod);
  });

  it('R desirability above the base raises R demand only; the default is neutral', () => {
    const state = blankGame();
    connectedRoad(state);
    const stats = computeStats(state);
    const neutral = computeDemand(state, stats);
    const nice = computeDemand(state, stats, 70);
    expect(neutral.desirability).toEqual({ R: 0, C: 0, I: 0 });
    expect(nice.target.R - neutral.target.R).toBeCloseTo(BALANCE.demand.desirabilityFactor * 20);
    expect(nice.target.C).toBe(neutral.target.C);
    expect(nice.target.I).toBe(neutral.target.I);
  });

  it('without a working power plant housing demand is capped: +100 → −100 between 400 and 1 400 residents', () => {
    const { from, to } = BALANCE.demand.noPowerCap;
    expect(noPowerCap(0)).toBe(100);
    expect(noPowerCap(from)).toBe(100);
    expect(noPowerCap((from + to) / 2)).toBeCloseTo(0);
    expect(noPowerCap(to)).toBe(-100);
    expect(noPowerCap(5 * to)).toBe(-100);

    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 2, 25, { kind: 'R', level: 1 }); // P = 200
    stampRow(state, 11, 2, 25, { kind: 'R', level: 1 }); // P = 400
    stampRow(state, 12, 2, 25, { kind: 'R', level: 1 }); // P = 600
    stampRow(state, 13, 2, 25, { kind: 'I', level: 3 }); // plenty of jobs: raw R demand is high
    const stats = computeStats(state);
    expect(stats.population).toBe(600);
    const dark = computeDemand(state, { ...stats, powerSupply: 0 });
    const lit = computeDemand(state, { ...stats, powerSupply: 500, powerDemand: 100 });
    expect(dark.cap).toEqual({ R: noPowerCap(600), C: 100, I: 100 });
    expect(lit.cap).toEqual({ R: 100, C: 100, I: 100 });
    expect(lit.target.R).toBeGreaterThan(noPowerCap(600));
    expect(dark.target.R).toBe(noPowerCap(600)); // 60
    expect(dark.target.C).toBe(lit.target.C);
    expect(dark.target.I).toBe(lit.target.I);
  });

  it('a power or water shortage costs every zone the shortage penalty', () => {
    const state = blankGame();
    connectedRoad(state);
    const stats = computeStats(state);
    const fine = computeDemand(state, { ...stats, powerSupply: 50, powerDemand: 50 }).target;
    const noPower = computeDemand(state, { ...stats, powerDemand: 4 }).target;
    const noWater = computeDemand(state, { ...stats, waterSupply: 10, waterDemand: 11 }).target;
    for (const z of ['R', 'C', 'I'] as ZoneKey[]) {
      expect(noPower[z] - fine[z]).toBeCloseTo(BALANCE.demand.shortagePenalty);
      expect(noWater[z] - fine[z]).toBeCloseTo(BALANCE.demand.shortagePenalty);
    }
  });
});

describe('explainDemand', () => {
  const D = BALANCE.demand;
  const sum = (why: DemandWhy, z: ZoneKey): number => why.zones[z].terms.reduce((acc, t) => acc + t.value, 0);
  const term = (why: DemandWhy, z: ZoneKey, key: DemandTermKey): number | undefined =>
    why.zones[z].terms.find((t) => t.key === key)?.value;
  const fixture = (name: string): GameState =>
    deserialize(parseSaveText(readFileSync(new URL(`../../../fixtures/saves/${name}.json`, import.meta.url), 'utf8')));

  /**
   * The explanation against the simulation: the terms add up to the target `computeDemand` gives for the
   * next close's inputs, and `next` is exactly the demand the economy's monthly step sets on this state.
   */
  function expectExact(state: GameState): DemandWhy {
    const why = explainDemand(state);
    const breakdown = computeDemand(state, computeStats(state), avgDesirability(state, 'R'), nextEffectiveRates(state.economy));
    for (const z of ZONE_KEYS) {
      const w = why.zones[z];
      expect(w.now, z).toBe(state.economy.demand[z]);
      expect(w.target, z).toBe(breakdown.target[z]);
      expect(sum(why, z), `${z}: the terms add up to the target`).toBeCloseTo(w.target, 9);
      expect(w.next, z).toBe(D.smoothing * w.now + (1 - D.smoothing) * w.target);
      expect(w.target).toBeGreaterThanOrEqual(D.min);
      expect(w.target).toBeLessThanOrEqual(D.max);
    }
    economyMonthly(state, newContext());
    for (const z of ZONE_KEYS) expect(state.economy.demand[z], `${z}: what the month close sets`).toBe(why.zones[z].next);
    return why;
  }

  it('a young town with homes and no jobs: homes want jobs, shops and industry want to grow', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 2, 25, { kind: 'R' }); // P = 200, W = 76, no jobs
    closeMonth(state);
    const why = expectExact(state);
    const R = why.zones.R;
    expect(R.wanted).toBe(D.baseMigration); // no jobs: only the newcomers
    expect(R.have).toBe(76);
    expect(term(why, 'R', 'balance')).toBeCloseTo((D.rawWeight * 100 * (D.baseMigration - 76)) / 76);
    expect(R.target).toBeLessThan(0);
    expect(R.driver).toMatchObject({ term: 'balance', sign: -1 });
    expect(['zone_C', 'zone_I']).toContain(R.driver!.fix);
    // Shops and industry are wanted past the clamp of raw demand.
    for (const z of ['C', 'I'] as const) {
      expect(why.zones[z].balanceAtLimit).toBe(true);
      expect(term(why, z, 'balance')).toBe(D.rawWeight * D.max);
      expect(why.zones[z].driver).toEqual({ term: 'balance', sign: 1, fix: `zone_${z}` });
    }
    expect(why.zones.C.wanted).toBeCloseTo(D.servicePerCapita * 200 + D.serviceBase);
    expect(why.zones.I.wanted).toBeCloseTo(D.industryPerCapita * 200 + D.externalMarket);
    // R: the desirability and the no-power terms are listed (the town has no power plant), C and I without them.
    expect(why.zones.R.terms.map((t) => t.key)).toEqual(['balance', 'tax', 'desirability', 'no_power']);
    expect(term(why, 'R', 'no_power')).toBe(0); // 200 residents: the cap does not bind yet
    expect(why.noPowerCap).toBe(D.max);
    expect(why.zones.C.terms.map((t) => t.key)).toEqual(['balance', 'tax']);
  });

  it('jobs for every worker: homes want to grow; too many shops want customers', () => {
    const state = blankGame();
    connectedRoad(state);
    place(state, 'coal_plant', 28, 5);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40 → shops wanted 20
    stampRow(state, 12, 8, 5, { kind: 'C', level: 3 }); // Jc = 110
    closeMonth(state);
    const why = expectExact(state);
    expect(why.noPowerCap).toBeNull();
    expect(term(why, 'R', 'no_power')).toBeUndefined();
    expect(why.zones.R.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_R' });
    expect(term(why, 'C', 'balance')).toBeLessThan(0);
    expect(why.zones.C.driver).toEqual({ term: 'balance', sign: -1, fix: 'zone_R' });
  });

  it('without a working power plant the housing cap takes off what it binds, and it drives the zone', () => {
    const state = blankGame();
    connectedRoad(state);
    for (let y = 10; y < 13; y++) stampRow(state, y, 2, 25, { kind: 'R', level: 1 }); // P = 600
    stampRow(state, 13, 2, 25, { kind: 'I', level: 3 }); // plenty of jobs
    closeMonth(state);
    const why = expectExact(state);
    const R = why.zones.R;
    expect(why.population).toBe(600);
    expect(why.noPowerCap).toBe(noPowerCap(600));
    expect(R.target).toBe(noPowerCap(600));
    expect(term(why, 'R', 'no_power')).toBeLessThan(-DRIVER_MIN);
    expect(R.driver).toEqual({ term: 'no_power', sign: -1, fix: 'power' });
    expect(term(why, 'C', 'no_power')).toBeUndefined();
  });

  it('a power or water shortage: every zone loses the penalty; the plant or pump that is short', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 4, { kind: 'R' });
    closeMonth(state);
    state.stats = { ...state.stats, powerSupply: 10, powerDemand: 50 };
    const power = explainDemand(state);
    expect(power.powerShort).toBe(true);
    for (const z of ZONE_KEYS) expect(term(power, z, 'shortage')).toBe(D.shortagePenalty);
    state.stats = { ...state.stats, powerSupply: 50, powerDemand: 50, waterSupply: 0, waterDemand: 30 };
    const water = expectExact(state);
    expect(water.waterShort).toBe(true);
    expect(water.powerShort).toBe(false);
    for (const z of ZONE_KEYS) expect(term(water, z, 'shortage')).toBe(D.shortagePenalty);
    // Nothing else moves industry much here: the shortage is its driver.
    const quiet = blankGame();
    quiet.stats = { ...quiet.stats, waterSupply: 0, waterDemand: 30 };
    expect(explainDemand(quiet).zones.I.driver).toEqual({ term: 'shortage', sign: -1, fix: 'water' });
  });

  it('the tax term uses the rate the next close takes effect at; a lowered rate catching up asks for nothing', () => {
    const state = blankGame(); // no road to the highway: industry has no outside market and balance 0
    run(state, { type: 'setTaxRate', zone: 'I', rate: 15 });
    const raised = explainDemand(state);
    const eff = 7 + (15 - 7) * BALANCE.economy.tax.catchUp;
    expect(raised.zones.I.taxRate).toBe(15);
    expect(raised.zones.I.effectiveRate).toBeCloseTo(eff);
    expect(term(raised, 'I', 'tax')).toBeCloseTo(taxMod(eff));
    expect(term(raised, 'I', 'balance')).toBe(0);
    expect(raised.zones.I.driver).toEqual({ term: 'tax', sign: -1, fix: 'taxes' });
    expectExact(state);
    // Back at the neutral rate while the effective rate is still above it: the term stays negative for a while.
    run(state, { type: 'setTaxRate', zone: 'I', rate: 7 });
    const lowered = explainDemand(state);
    expect(term(lowered, 'I', 'tax')).toBeLessThan(-DRIVER_MIN);
    expect(lowered.zones.I.driver).toEqual({ term: 'tax', sign: -1, fix: null });
    // A low rate draws the zone: its tool.
    run(state, { type: 'setTaxRate', zone: 'C', rate: 0 });
    state.economy.effectiveTaxRates.C = 0;
    expect(term(explainDemand(state), 'C', 'tax')).toBe(taxMod(0));
  });

  it('desirability of homes: its term, and the desirability map when it holds homes back', () => {
    const state = blankGame();
    place(state, 'coal_plant', 28, 5);
    for (let x = 8; x < 18; x++) zoneRect(state, 'R', x, 10);
    setDesirability(state, 0, 8, 10, 10, 1);
    const ugly = explainDemand(state);
    expect(ugly.desirabilityR).toBe(0);
    expect(term(ugly, 'R', 'desirability')).toBeCloseTo(D.desirabilityFactor * -BALANCE.desirability.base);
    setDesirability(state, 100, 8, 10, 10, 1);
    expect(term(explainDemand(state), 'R', 'desirability')).toBeCloseTo(D.desirabilityFactor * (100 - BALANCE.desirability.base));
    // Workers and newcomers in balance (no jobs, 30 workers), homes unattractive: the map that shows why.
    stampRow(state, 12, 8, 10, { kind: 'R' }); // P = 80, W = 30
    setDesirability(state, 0, 8, 10, 10, 1);
    const balanced = explainDemand(state);
    expect(Math.abs(term(balanced, 'R', 'balance')!)).toBeLessThan(Math.abs(term(balanced, 'R', 'desirability')!));
    expect(balanced.zones.R.driver).toEqual({ term: 'desirability', sign: -1, fix: 'desirability' });
    expectExact(state);
  });

  it('the clamp to ±100 is its own term; the clamp never drives a zone', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 13, 2, 20, { kind: 'I', level: 3 }); // jobs and no workers: raw R at +100
    state.stats = { ...state.stats, powerSupply: 500, powerDemand: 100, waterSupply: 500, waterDemand: 100 };
    run(state, { type: 'setTaxRate', zone: 'R', rate: 0 });
    state.economy.effectiveTaxRates.R = 0;
    for (let x = 2; x < 22; x++) zoneRect(state, 'R', x, 10);
    setDesirability(state, 100, 2, 10, 20, 1);
    const why = expectExact(state);
    const R = why.zones.R;
    expect(R.target).toBe(D.max);
    expect(term(why, 'R', 'limit')).toBeLessThan(0);
    expect(R.terms.map((t) => t.key)).toEqual(['balance', 'tax', 'desirability', 'limit']);
    expect(R.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_R' });
  });

  it('factories without a road to the highway: the road comes first', () => {
    const state = blankGame();
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40 → industry wanted 12.8, 62.8 with outside trade
    stampRow(state, 12, 8, 4, { kind: 'I', level: 3 }); // Ji = 104
    const why = expectExact(state);
    expect(why.connected).toBe(false);
    expect(why.zones.I.driver).toEqual({ term: 'balance', sign: -1, fix: 'road' });
    connectedRoad(state);
    expect(explainDemand(state).zones.I.driver).toEqual({ term: 'balance', sign: -1, fix: 'zone_R' });
  });

  it('nothing moves a zone by the minimum: no driver', () => {
    const state = blankGame(); // no road to the highway: no outside trade
    stampRow(state, 10, 8, 3, { kind: 'C', level: 1 }); // the 12 shop jobs an empty city wants
    const why = expectExact(state);
    expect(why.zones.C.terms).toEqual([
      { key: 'balance', value: 0 },
      { key: 'tax', value: 0 },
    ]);
    expect(why.zones.C.driver).toBeNull();
    expect(why.zones.I.driver).toBeNull();
    expect(why.zones.R.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_R' }); // 12 jobs and the newcomers, no workers
  });

  it('adds up exactly in random towns and in the fixtures', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rng = seedRng(seed);
      const state = blankGame();
      if (nextFloat(rng) < 0.7) connectedRoad(state);
      if (nextFloat(rng) < 0.5) place(state, 'coal_plant', 28, 5);
      for (const z of ZONE_KEYS) {
        state.economy.taxRates[z] = nextInt(rng, 21);
        state.economy.effectiveTaxRates[z] = nextFloat(rng) * 20;
        state.economy.demand[z] = nextInt(rng, 201) - 100;
      }
      const count = nextInt(rng, 120);
      for (let k = 0; k < count; k++) {
        const x = 2 + nextInt(rng, 28);
        const y = 6 + nextInt(rng, 24);
        const i = idx(state.world, x, y);
        if (state.world.building[i] !== 0 || state.world.road[i] !== 0) continue;
        const kind = ZONE_KEYS[nextInt(rng, 3)]!;
        stampBuilding(state, { kind, x, y, level: (1 + nextInt(rng, 3)) as 1 | 2 | 3 });
        zoneRect(state, kind, x, y);
        setDesirability(state, nextInt(rng, 101), x, y);
      }
      state.stats = {
        ...state.stats,
        powerSupply: nextFloat(rng) < 0.3 ? 0 : nextInt(rng, 500),
        powerDemand: nextInt(rng, 500),
        waterSupply: nextInt(rng, 500),
        waterDemand: nextInt(rng, 500),
      };
      const why = expectExact(state);
      for (const z of ZONE_KEYS) {
        const d = why.zones[z].driver;
        if (d) expect(Math.abs(why.zones[z].terms.find((t) => t.key === d.term)!.value)).toBeGreaterThanOrEqual(DRIVER_MIN);
      }
    }
    for (const name of ['demo-64', 'stress-128', 'e2e-town-32', 'e2e-start']) expectExact(fixture(name));
  });
});

describe('taxes', () => {
  /** A stable city: 10 houses, 2 shops, 2 workshops, demand settled at 7%. */
  function settledCity(): GameState {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 10, { kind: 'R' });
    stampRow(state, 12, 8, 2, { kind: 'C', level: 2 });
    stampRow(state, 13, 8, 2, { kind: 'I', level: 1 });
    closeMonths(state, 12);
    return state;
  }

  it('raising R tax 7 → 15: R income rises the same month, R demand falls gradually', () => {
    const control = settledCity();
    const taxed = settledCity();
    expect(run(taxed, { type: 'setTaxRate', zone: 'R', rate: 15 }).result.ok).toBe(true);

    const effective: number[] = [];
    const demand: number[] = [];
    for (let month = 1; month <= 3; month++) {
      closeMonth(control);
      closeMonth(taxed);
      effective.push(taxed.economy.effectiveTaxRates.R);
      demand.push(taxed.economy.demand.R);
      expect(taxed.economy.lastMonth?.income.R).toBe(Math.round((80 * incomePerUnit.R * 15) / 100));
      expect(taxed.economy.lastMonth?.income.R).toBeGreaterThan(control.economy.lastMonth?.income.R ?? 0);
      expect(taxed.economy.effectiveTaxRates.C).toBe(7);
    }
    // eff += (15 − eff) · 0.35 each month: about three months to get most of the way.
    expect(effective[0]).toBeCloseTo(9.8);
    expect(effective[1]).toBeCloseTo(11.62);
    expect(effective[2]).toBeCloseTo(12.803);
    const [d1 = 0, d2 = 0, d3 = 0] = demand;
    const settled = control.economy.demand.R;
    expect(d1).toBeLessThan(settled);
    expect(d2).toBeLessThan(d1);
    expect(d3).toBeLessThan(d2);
    expect(settled - d1).toBeLessThan((settled - d3) / 2); // not all at once
  });
});

describe('monthly budget', () => {
  it('income follows the formulas at the set rates; roads cost upkeep per tile, the highway is free', () => {
    const state = blankGame();
    connectedRoad(state, 5, 6);
    stampRow(state, 10, 8, 7, { kind: 'R', level: 2 }); // P = 140, W = round(0.38 · 140) = 53
    stampRow(state, 12, 8, 3, { kind: 'C', level: 3 }); // Jc = 66
    stampRow(state, 13, 8, 2, { kind: 'I', level: 3 }); // Ji = 52 → J = 118, jobFill = 53/118
    stampPlaceable(state, 'coal_plant', 20, 20); // 4×4: tiles 20..23
    stampPlaceable(state, 'water_pump', 24, 20);
    stampPlaceable(state, 'water_pump', 25, 20);
    for (const [zone, rate] of [['R', 9], ['C', 11], ['I', 13]] as [ZoneKey, number][]) {
      run(state, { type: 'setTaxRate', zone, rate });
    }
    const funds = state.economy.funds;
    const events = closeMonth(state);

    expect(state.stats.workforce).toBe(53);
    const fill = 53 / 118;
    const report = state.economy.lastMonth;
    expect(report).not.toBeNull();
    expect(report?.income).toEqual({
      R: Math.round((140 * incomePerUnit.R * 9) / 100),
      C: Math.round((66 * fill * incomePerUnit.C * 11) / 100),
      I: Math.round((52 * fill * incomePerUnit.I * 13) / 100),
    });
    expect(report?.expenses).toEqual({
      ...emptyExpenses(),
      roads: 1, // 6 tiles × 0.10 = 0.6, the line rounds once (P3-D04)
      power: placeableSpec('coal_plant').upkeep,
      water: 2 * placeableSpec('water_pump').upkeep,
    });
    expect(state.economy.funds).toBe(funds + monthNet(report!));
    expect(report).toMatchObject({ monthStartTick: 0, funds: state.economy.funds, population: 140 });
    expect(report?.demand).toEqual(state.economy.demand);
    expect(state.economy.history).toEqual([report]);
    expect(events).toContainEqual({ kind: 'monthlyBudget', report });
    expect(state.tick).toBe(30);
  });

  it('a city with only the highway pays nothing', () => {
    const state = blankGame();
    closeMonth(state);
    expect(state.economy.lastMonth?.expenses).toEqual(emptyExpenses());
    expect(state.economy.funds).toBe(BALANCE.economy.startingFunds);
    expect(computeBudget(state, state.stats).expenses.roads).toBe(0);
  });

  it(`history keeps the last ${historyMonths} months, oldest first`, () => {
    const state = blankGame();
    connectedRoad(state);
    closeMonths(state, historyMonths + 6);
    const { history } = state.economy;
    expect(history).toHaveLength(historyMonths);
    expect(history[0]?.monthStartTick).toBe(6 * BALANCE.time.daysPerMonth);
    expect(history.at(-1)).toBe(state.economy.lastMonth);
    expect(history.map((r) => r.funds)).toEqual([...history.map((r) => r.funds)].sort((a, b) => b - a));
  });

  it('deficitStreak counts months in deficit and resets after a month that is not', () => {
    const state = blankGame();
    connectedRoad(state, 5, 5); // 5 tiles × 0.10 = 0.5 → 1 upkeep a month (P3-D04), no income
    const streak: number[] = [];
    for (let m = 0; m < 3; m++) {
      closeMonth(state);
      streak.push(state.economy.deficitStreak);
    }
    expect(streak).toEqual([1, 2, 3]);
    stampRow(state, 10, 8, 10, { kind: 'R' }); // 80 residents · 10 · 7% = 56 a month
    closeMonth(state);
    expect(monthNet(state.economy.lastMonth!)).toBeGreaterThan(0);
    expect(state.economy.deficitStreak).toBe(0);
  });

  it('while funds are negative every paid command is insufficient_funds, free ones still work', () => {
    const state = blankGame({ funds: 50 });
    connectedRoad(state, 5, 5); // 50 → 0 left, then 1 upkeep a month
    closeMonths(state, 3);
    expect(state.economy.funds).toBeLessThan(0);
    const { world } = state;
    world.zone[idx(world, 10, 10)] = ZoneType.R;
    world.tree[idx(world, 12, 12)] = 1;
    const paid: Command[] = [
      { type: 'buildRoad', path: [{ x: 6, y: 9 }] },
      { type: 'zone', rect: { x: 7, y: 7, w: 1, h: 1 }, zone: 'C' },
      { type: 'dezone', rect: { x: 10, y: 10, w: 1, h: 1 } },
      { type: 'bulldoze', rect: { x: 12, y: 12, w: 1, h: 1 } },
      { type: 'bulldoze', rect: { x: 5, y: 6, w: 1, h: 1 } },
    ];
    for (const cmd of paid) {
      const result = validateCommand(state, cmd);
      expect(result.ok, cmd.type).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain('insufficient_funds');
    }
    expect(validateCommand(state, { type: 'setTaxRate', zone: 'R', rate: 3 }).ok).toBe(true);
  });
});
