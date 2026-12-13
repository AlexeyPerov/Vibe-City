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
import { bridgeDeveloperOf, type NewBuilding } from '../world/buildings.ts';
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
  noPowerCap,
  type DemandTermKey,
  type DemandWhy,
} from './economy.ts';
import { avgDesirability } from './fields.ts';
import { incomePerUnitOf } from './finance.ts';
import { demandTaxRates, taxDemandFactor } from './taxes.ts';
import { place, setDesirability, zoneRect } from './growth-fixtures.ts';
import { capacityOf } from './stages.ts';
import { stepTick, SYSTEMS } from './tick.ts';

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

/** Residents or jobs of an R/C/I of `stage` on a `w` × `h` lot (AP-47). */
const cap = (kind: ZoneKey, stage: number, w = 1, h = 1): number => capacityOf({ kind, stage: stage as NewBuilding['stage'], w, h });
/** Tax income a resident or job of the stage pays at 100 % (AP-02, the zone's bridge developer). */
const perUnit = (kind: ZoneKey, stage: number): number => incomePerUnitOf({ kind, stage: stage as NewBuilding['stage'], developer: bridgeDeveloperOf(kind) });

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
    stampBuilding(state, { x: 10, y: 10, kind: 'R', stage: 1 });
    stampBuilding(state, { x: 11, y: 10, kind: 'R', stage: 3 });
    stampBuilding(state, { x: 12, y: 10, kind: 'R', stage: 3, w: 2, h: 2 });
    stampBuilding(state, { x: 14, y: 10, kind: 'R', stage: 2, state: 'construction' });
    stampBuilding(state, { x: 15, y: 10, kind: 'R', stage: 2, state: 'abandoned' });
    stampBuilding(state, { x: 16, y: 10, kind: 'C', stage: 2 });
    stampBuilding(state, { x: 17, y: 10, kind: 'I', stage: 3, w: 2, h: 2 });
    stampPlaceable(state, 'coal_plant', 24, 10);
    stampBuilding(state, { x: 22, y: 10, kind: 'R', stage: 3, w: 2, h: 2 });

    const stats = computeStats(state);
    // Capacity of the stage a tile × the lot (AP-47): 6 + 8 + 32 + 32 residents, 4 shop and 20 factory jobs.
    const P = cap('R', 1) + cap('R', 3) + 2 * cap('R', 3, 2, 2);
    expect(P).toBe(78);
    const Jc = cap('C', 2);
    const Ji = cap('I', 3, 2, 2);
    expect(stats).toMatchObject({ population: P, jobsC: Jc, jobsI: Ji, powerSupply: 500, waterDemand: 12 });
    const W = Math.round(BALANCE.demand.workforceShare * P);
    expect(stats.workforce).toBe(W); // rounded
    expect(W).toBeGreaterThan(Jc + Ji);
    expect(stats.employed).toBe(Jc + Ji);
    expect(stats.unemployment).toBeCloseTo((W - Jc - Ji) / W);
    expect(stats.jobFill).toBe(1);
    // Fewer workers than jobs: everybody works, some jobs stay open.
    const small = computeStats(blankGame());
    expect(small).toMatchObject({ workforce: 0, employed: 0 });
    stampBuilding(state, { x: 10, y: 14, kind: 'I', stage: 3, w: 2, h: 2 });
    const busy = computeStats(state);
    expect(busy).toMatchObject({ jobsI: 2 * Ji, employed: W, unemployment: 0 });
    expect(busy.jobFill).toBeCloseTo(W / (Jc + 2 * Ji));
    // Buildings by stage, index 0 = stage 1 (P5-02: stages 1–8, no merged 2×2 any more).
    expect(stats.buildingsByStage).toEqual({
      R: [1, 0, 3, 0, 0, 0, 0, 0],
      C: [0, 1, 0, 0, 0, 0, 0, 0],
      I: [0, 0, 1, 0, 0, 0, 0, 0],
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
    stampRow(state, 12, 8, 2, { kind: 'C', stage: 3 });
    stampRow(state, 13, 8, 2, { kind: 'I', stage: 2 });
    const after = computeDemand(state, computeStats(state)).target.R;
    expect(after).toBeGreaterThan(before);
  });

  it('more residents without jobs lower R demand and raise unemployment', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 30, W = 11
    stampRow(state, 12, 8, 3, { kind: 'C', stage: 3 }); // 15 jobs: everybody works
    const statsBefore = computeStats(state);
    const before = computeDemand(state, statsBefore).target.R;
    stampRow(state, 11, 8, 10, { kind: 'R' }); // P = 90, W = 34
    const statsAfter = computeStats(state);
    expect(statsBefore.unemployment).toBe(0);
    expect(statsAfter.unemployment).toBeGreaterThan(BALANCE.notifications.highUnemployment);
    expect(computeDemand(state, statsAfter).target.R).toBeLessThan(before);
  });

  it('too much commerce for the population drives C demand below zero', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40 → targetJc = 20
    stampRow(state, 12, 8, 5, { kind: 'C', stage: 3 }); // Jc = 110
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

  it('the tax factor (AP-03): 0 at the neutral 9 %, up to +35 % below it, down to −350 % at 20 %', () => {
    expect(BALANCE.taxes.neutral).toBe(9);
    expect(taxDemandFactor(9)).toBe(0);
    expect(taxDemandFactor(0)).toBeCloseTo(0.35);
    expect(taxDemandFactor(20)).toBeCloseTo(-3.5);
    const points: [rate: number, factor: number][] = [[3, 0.2333], [6, 0.1167], [10, -0.0289], [12, -0.2603], [15, -1.0413]];
    for (const [rate, factor] of points) expect(taxDemandFactor(rate), `${rate}%`).toBeCloseTo(factor, 4);
    for (let t = 0; t < 20; t++) {
      expect(taxDemandFactor(t + 1), `${t} → ${t + 1}`).toBeLessThan(taxDemandFactor(t));
      expect(taxDemandFactor(t)).toBeLessThanOrEqual(0.35);
      expect(taxDemandFactor(t)).toBeGreaterThanOrEqual(-3.5);
    }
  });

  it('the tax term is a share of the balance term: 0 at neutral, at most +35 % at 0 %, down to −350 % at 20 %', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 15, { kind: 'R' }); // 120 homes without jobs: R balance < 0, C and I > 0
    const stats = computeStats(state);
    const at = (rate: number) => computeDemand(state, stats, BALANCE.desirability.base, { R: rate, C: rate, I: rate });
    const neutral = at(9);
    expect(neutral.balance.R).toBeLessThan(0);
    expect(neutral.balance.C).toBeGreaterThan(0);
    for (const z of ZONE_KEYS) {
      expect(neutral.tax[z], z).toBe(0);
      const low = at(0);
      const high = at(20);
      const b = Math.abs(neutral.balance[z]);
      expect(low.balance[z]).toBe(neutral.balance[z]);
      expect(low.tax[z]).toBeCloseTo(0.35 * b);
      expect(low.tax[z]).toBeLessThanOrEqual(0.35 * b + 1e-9);
      expect(high.tax[z]).toBeCloseTo(-3.5 * b);
    }
    // A high rate deepens a negative balance too; a zone without balance feels no tax.
    expect(at(20).sum.R).toBeLessThan(neutral.sum.R);
    const empty = blankGame(); // no road to the highway: industry balance 0
    const none = computeDemand(empty, computeStats(empty), BALANCE.desirability.base, { R: 20, C: 20, I: 20 });
    expect(none.balance.I).toBe(0);
    expect(none.tax.I).toBe(0);
  });

  it('the demand ordinances (AP-09, P3-11): C and I lose (1 − factor) of |balance| at every close; R and other zones untouched', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 15, { kind: 'R' });
    state.tick = BALANCE.time.daysPerMonth; // month 2: ordinances open
    const stats = computeStats(state);
    const plain = computeDemand(state, stats);
    for (const z of ZONE_KEYS) expect(plain.ordinances[z], z).toBe(0);
    for (const id of ['clean_air', 'power_saving', 'water_saving', 'paper_reduction'] as const) run(state, { type: 'enactOrdinance', id });
    const ruled = computeDemand(state, stats);
    expect(ruled.ordinances.R).toBe(0);
    expect(ruled.ordinances.I).toBeCloseTo((0.9967 * 0.995 * 0.995 - 1) * Math.abs(plain.balance.I), 12);
    expect(ruled.ordinances.C).toBeCloseTo((0.9967 - 1) * Math.abs(plain.balance.C), 12);
    expect(ruled.sum.I).toBeCloseTo(plain.sum.I + ruled.ordinances.I, 12);
    const why = explainDemand(state, stats);
    expect(why.zones.I.terms.find((t) => t.key === 'ordinances')?.value).toBeCloseTo(ruled.ordinances.I, 12);
    expect(why.zones.R.terms.some((t) => t.key === 'ordinances')).toBe(false);
    expect(why.zones.I.ordinanceFactor).toBeCloseTo(0.9967 * 0.995 * 0.995, 12);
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
    stampRow(state, 10, 2, 25, { kind: 'R', stage: 3 }); // P = 200 (8 a stage-3 house)
    stampRow(state, 11, 2, 25, { kind: 'R', stage: 3 }); // P = 400
    stampRow(state, 12, 2, 25, { kind: 'R', stage: 3 }); // P = 600
    // Plenty of jobs (24 factories of 20, AP-47): raw R demand is high.
    for (const y of [13, 15]) stampRow(state, y, 2, 12, { kind: 'I', stage: 3, w: 2, h: 2 });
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
    const closeTick = (Math.floor(state.tick / 30) + 1) * 30 - 1;
    const breakdown = computeDemand(state, computeStats(state), avgDesirability(state, 'R'), demandTaxRates(state.economy, closeTick));
    for (const z of ZONE_KEYS) {
      const w = why.zones[z];
      expect(w.now, z).toBe(state.economy.demand[z]);
      expect(w.target, z).toBe(breakdown.target[z]);
      expect(sum(why, z), `${z}: the terms add up to the target`).toBeCloseTo(w.target, 9);
      expect(w.next, z).toBe(D.smoothing * w.now + (1 - D.smoothing) * w.target);
      expect(w.target).toBeGreaterThanOrEqual(D.min);
      expect(w.target).toBeLessThanOrEqual(D.max);
    }
    // The close runs on the month's last day: there the memory of a raised rate is what the explanation read.
    const tick = state.tick;
    state.tick = closeTick;
    economyMonthly(state, newContext());
    state.tick = tick;
    for (const z of ZONE_KEYS) expect(state.economy.demand[z], `${z}: what the month close sets`).toBe(why.zones[z].next);
    return why;
  }

  it('a young town with homes and no jobs: homes want jobs, shops and industry want to grow', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 2, 25, { kind: 'R', stage: 3 }); // P = 200 (8 a stage-3 house), W = 76, no jobs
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
    // Stage-1 homes draw 1 MWh since P3-10 (AP-08) and no plant makes any: every zone has the shortage term.
    expect(why.zones.R.terms.map((t) => t.key)).toEqual(['balance', 'tax', 'desirability', 'shortage', 'no_power']);
    expect(term(why, 'R', 'shortage')).toBe(D.shortagePenalty);
    expect(term(why, 'R', 'no_power')).toBe(0); // 200 residents: the cap does not bind yet
    expect(why.noPowerCap).toBe(D.max);
    expect(why.zones.C.terms.map((t) => t.key)).toEqual(['balance', 'tax', 'shortage']);
  });

  it('jobs for every worker: homes want to grow; too many shops want customers', () => {
    const state = blankGame();
    connectedRoad(state);
    place(state, 'coal_plant', 28, 5);
    stampRow(state, 10, 8, 5, { kind: 'R' }); // P = 40 → shops wanted 20
    stampRow(state, 12, 8, 5, { kind: 'C', stage: 3 }); // Jc = 110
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
    state.options.localFires = false; // dry houses and factories make a hotspot (P3-06): not this test's subject
    connectedRoad(state);
    for (let y = 10; y < 13; y++) stampRow(state, y, 2, 25, { kind: 'R', stage: 3 }); // P = 600 (8 a stage-3 house)
    for (const y of [13, 15]) stampRow(state, y, 2, 12, { kind: 'I', stage: 3, w: 2, h: 2 }); // plenty of jobs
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

  it('the tax term reads the rate demand remembers; a lowered rate still remembered asks for nothing', () => {
    const state = blankGame();
    connectedRoad(state); // outside trade, no residents: industry balance at its +80 limit
    run(state, { type: 'setTaxRate', zone: 'I', rate: 15 });
    const raised = explainDemand(state);
    expect(raised.zones.I).toMatchObject({ taxRate: 15, demandRate: 15, memoryUntil: null });
    expect(raised.zones.I.taxFactor).toBeCloseTo(taxDemandFactor(15));
    const balance = term(raised, 'I', 'balance')!;
    expect(balance).toBeCloseTo(0.8 * D.max);
    expect(term(raised, 'I', 'tax')).toBeCloseTo(taxDemandFactor(15) * balance); // a raise acts at once
    expect(raised.zones.I.driver).toEqual({ term: 'tax', sign: -1, fix: 'taxes' });
    expectExact(state);
    // Back at the neutral rate: demand remembers 15 % for 90 days; nothing to do but wait.
    run(state, { type: 'setTaxRate', zone: 'I', rate: 9 });
    const lowered = explainDemand(state);
    expect(lowered.zones.I).toMatchObject({ taxRate: 9, demandRate: 15, memoryUntil: state.tick + 90 });
    expect(term(lowered, 'I', 'tax')).toBeCloseTo(taxDemandFactor(15) * balance);
    expect(lowered.zones.I.driver).toEqual({ term: 'tax', sign: -1, fix: null });
    expectExact(state);
    // A cut to 0 % also waits for the memory; then a low rate draws the zone: its tool.
    run(state, { type: 'setTaxRate', zone: 'C', rate: 0 });
    expect(explainDemand(state).zones.C).toMatchObject({ demandRate: 9 });
    expect(term(explainDemand(state), 'C', 'tax')).toBe(0);
    state.tick += 90;
    const later = explainDemand(state);
    expect(later.zones.C).toMatchObject({ taxRate: 0, demandRate: 0, memoryUntil: null });
    expect(term(later, 'C', 'tax')).toBeCloseTo(0.35 * Math.abs(term(later, 'C', 'balance')!));
    expect(later.zones.I).toMatchObject({ demandRate: 9 });
    expect(term(later, 'I', 'tax')).toBe(0);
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
    stampRow(state, 12, 8, 10, { kind: 'R', stage: 3 }); // P = 80, W = 30
    setDesirability(state, 0, 8, 10, 10, 1);
    const balanced = explainDemand(state);
    expect(Math.abs(term(balanced, 'R', 'balance')!)).toBeLessThan(Math.abs(term(balanced, 'R', 'desirability')!));
    expect(balanced.zones.R.driver).toEqual({ term: 'desirability', sign: -1, fix: 'desirability' });
    expectExact(state);
  });

  it('the clamp to ±100 is its own term; the clamp never drives a zone', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 13, 2, 20, { kind: 'I', stage: 3 }); // jobs and no workers: raw R at +100
    state.stats = { ...state.stats, powerSupply: 500, powerDemand: 100, waterSupply: 500, waterDemand: 100 };
    state.economy.taxRates.R = 0; // no memory of the neutral rate: the bonus counts now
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
    stampRow(state, 10, 8, 5, { kind: 'R', stage: 3 }); // P = 40 → industry wanted 12.8, 62.8 with outside trade
    stampRow(state, 12, 8, 4, { kind: 'I', stage: 3, w: 2, h: 2 }); // Ji = 80
    const why = expectExact(state);
    expect(why.connected).toBe(false);
    expect(why.zones.I.driver).toEqual({ term: 'balance', sign: -1, fix: 'road' });
    connectedRoad(state);
    expect(explainDemand(state).zones.I.driver).toEqual({ term: 'balance', sign: -1, fix: 'zone_R' });
  });

  it('nothing moves a zone by the minimum: no driver', () => {
    const state = blankGame(); // no road to the highway: no outside trade
    stampRow(state, 10, 8, 3, { kind: 'C', stage: 2 }); // the 12 shop jobs an empty city wants (4 a stage-2 shop)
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
        state.economy.taxPeak[z] = { rate: nextInt(rng, 21), untilTick: nextInt(rng, 120) };
        state.economy.demand[z] = nextInt(rng, 201) - 100;
      }
      const count = nextInt(rng, 120);
      for (let k = 0; k < count; k++) {
        const x = 2 + nextInt(rng, 28);
        const y = 6 + nextInt(rng, 24);
        const i = idx(state.world, x, y);
        if (state.world.building[i] !== 0 || state.world.road[i] !== 0) continue;
        const kind = ZONE_KEYS[nextInt(rng, 3)]!;
        stampBuilding(state, { kind, x, y, stage: (1 + nextInt(rng, 3)) as 1 | 2 | 3 });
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

describe('taxes (GAME_DESIGN proto-3 §5)', () => {
  /** A stable city: 10 houses, 2 shops, 2 workshops, demand settled at 9%. */
  function settledCity(): GameState {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 10, { kind: 'R' });
    stampRow(state, 12, 8, 2, { kind: 'C', stage: 2 });
    stampRow(state, 13, 8, 2, { kind: 'I', stage: 1 });
    closeMonths(state, 12);
    return state;
  }

  const incomeR = (rate: number): number => Math.round((10 * cap('R', 1) * perUnit('R', 1) * rate) / 100);

  it('raising R tax 9 → 15: R income and R demand both react the same month', () => {
    const control = settledCity();
    const taxed = settledCity();
    expect(run(taxed, { type: 'setTaxRate', zone: 'R', rate: 15 }).result.ok).toBe(true);
    closeMonth(control);
    closeMonth(taxed);
    expect(taxed.economy.lastMonth?.income.R).toBe(incomeR(15));
    expect(control.economy.lastMonth?.income.R).toBe(incomeR(9));
    expect(taxed.economy.demand.R).toBeLessThan(control.economy.demand.R);
    expect(taxed.economy.demand.C).toBe(control.economy.demand.C);
  });

  it('a raise and an immediate return: demand keeps the penalty 90 days, income is back at once', () => {
    const control = settledCity();
    const taxed = settledCity();
    const start = taxed.tick;
    run(taxed, { type: 'setTaxRate', zone: 'R', rate: 20 });
    run(taxed, { type: 'setTaxRate', zone: 'R', rate: 9 });
    expect(taxed.economy.taxRates.R).toBe(9);
    expect(taxed.economy.taxPeak.R).toEqual({ rate: 20, untilTick: start + 90 });
    for (let month = 1; month <= 4; month++) {
      closeMonth(control);
      closeMonth(taxed);
      expect(taxed.economy.lastMonth?.income.R, `month ${month}`).toBe(incomeR(9));
      expect(taxed.economy.lastMonth?.income).toEqual(control.economy.lastMonth?.income);
      if (month <= 3) {
        // The closes on days 29, 59 and 89 after the change still read 20 %: the penalty holds.
        expect(demandTaxRates(taxed.economy, taxed.tick - 1).R, `month ${month}`).toBe(20);
        expect(taxed.economy.demand.R, `month ${month}`).toBeLessThan(control.economy.demand.R);
      } else {
        // Day 119: the memory has run out; demand reads 9 % again and heads back.
        expect(demandTaxRates(taxed.economy, taxed.tick - 1).R).toBe(9);
      }
    }
    // The 4th close's target is the control's again: the gap halves (smoothing 0.5).
    const gap = control.economy.demand.R - taxed.economy.demand.R;
    closeMonth(control);
    closeMonth(taxed);
    expect(control.economy.demand.R - taxed.economy.demand.R).toBeCloseTo(gap / 2);
  });

  it('setTaxRate: whole percent 0–20, anything else is refused', () => {
    const state = blankGame();
    for (const rate of [0, 9, 20]) expect(run(state, { type: 'setTaxRate', zone: 'C', rate }).result.ok, String(rate)).toBe(true);
    for (const rate of [-1, 21, 7.5, Number.NaN]) {
      expect(run(state, { type: 'setTaxRate', zone: 'C', rate }).result, String(rate)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    }
    expect(state.economy.taxRates.C).toBe(20);
  });

  it('the memory keeps the highest rate of the last 90 days: a higher remembered peak keeps its own end', () => {
    const state = blankGame();
    run(state, { type: 'setTaxRate', zone: 'I', rate: 18 });
    state.tick = 10;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 12 }); // remembers 18 until 100
    state.tick = 40;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 9 }); // 12 < 18: the 18 holds, until 100
    expect(state.economy.taxPeak.I).toEqual({ rate: 18, untilTick: 100 });
    expect(demandTaxRates(state.economy, 99).I).toBe(18);
    expect(demandTaxRates(state.economy, 100).I).toBe(9);
    state.tick = 120;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 11 }); // 9 replaced: remembered, but 11 is higher
    run(state, { type: 'setTaxRate', zone: 'I', rate: 10 });
    expect(state.economy.taxPeak.I).toEqual({ rate: 11, untilTick: 210 });
    expect(demandTaxRates(state.economy, 209).I).toBe(11);
  });
});

describe('monthly budget', () => {
  it('income follows the formulas at the set rates; roads cost upkeep per tile, the highway is free', () => {
    const state = blankGame();
    connectedRoad(state, 5, 6);
    stampRow(state, 10, 8, 7, { kind: 'R', stage: 2 }); // P = 7 · 7 = 49, W = round(0.38 · 49) = 19
    stampRow(state, 12, 8, 3, { kind: 'C', stage: 3 }); // Jc = 3 · 5 = 15
    stampRow(state, 13, 8, 2, { kind: 'I', stage: 3 }); // Ji = 2 · 5 = 10 → J = 25, jobFill = 19/25
    const P = 7 * cap('R', 2);
    const Jc = 3 * cap('C', 3);
    const Ji = 2 * cap('I', 3);
    const W = Math.round(BALANCE.demand.workforceShare * P);
    stampPlaceable(state, 'coal_plant', 20, 20); // 4×4: tiles 20..23
    stampPlaceable(state, 'water_pump', 24, 20);
    stampPlaceable(state, 'water_pump', 25, 20);
    for (const [zone, rate] of [['R', 9], ['C', 11], ['I', 13]] as [ZoneKey, number][]) {
      run(state, { type: 'setTaxRate', zone, rate });
    }
    const funds = state.economy.funds;
    const events = closeMonth(state);

    expect(state.stats.workforce).toBe(W);
    expect(W).toBe(19);
    const fill = W / (Jc + Ji);
    const report = state.economy.lastMonth;
    expect(report).not.toBeNull();
    expect(report?.income).toEqual({
      R: Math.round((P * perUnit('R', 2) * 9) / 100),
      C: Math.round((Jc * fill * perUnit('C', 3) * 11) / 100),
      I: Math.round((Ji * fill * perUnit('I', 3) * 13) / 100),
    });
    expect(report?.expenses).toEqual({
      ...emptyExpenses(),
      roads: 1, // 6 tiles × 0.10 = 0.6, the line rounds once (P3-D04)
      power: placeableSpec('coal_plant').upkeep,
      water: 2 * placeableSpec('water_pump').upkeep,
    });
    expect(state.economy.funds).toBe(funds + monthNet(report!));
    expect(report).toMatchObject({ monthStartTick: 0, funds: state.economy.funds, population: P });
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
    stampRow(state, 10, 8, 10, { kind: 'R' }); // 60 residents · 5 · 9 % = 27 a month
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
