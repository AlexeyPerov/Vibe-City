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
import { defaultTaxRates, emptyStats, type CityStats, type GameState } from '../state.ts';
import { DEVELOPER_TYPES, perType, ZONE_KEYS, ZoneType, type DeveloperType, type PerType, type ZoneKey } from '../types.ts';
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
  noPowerCap,
  typeNeed,
  zoneBar,
  type DemandTermKey,
  type DemandWhy,
} from './economy.ts';
import { occupancyShare, zoneOfType } from './developers.ts';
import { demandTaxRates, taxDemandFactor, zoneTypes } from './taxes.ts';
import { place, setDesirability, zoneRect } from './growth-fixtures.ts';
import { capacityOf, stageIncomeFactor } from './stages.ts';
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

/** Stamps `count` buildings of `spec` on free tiles of a row below the highway (x from `x0`). */
function stampRow(state: GameState, y: number, x0: number, count: number, spec: Spec): void {
  const step = spec.w === 2 ? 2 : 1;
  for (let k = 0; k < count; k++) stampBuilding(state, { ...spec, x: x0 + k * step, y });
}

/** Sets the desirability of a stamped building's anchor tile (occupancy reads it, AP-55). */
function desire(state: GameState, b: { x: number; y: number }, value: number): void {
  setDesirability(state, value, b.x, b.y);
}

/** A city's stats with residents by EQ band and jobs by type as given (the rest 0): what the matrices read. */
function statsOf(parts: { bands?: Partial<Record<number, number>>; jobs?: Partial<PerType<number>>; civic?: [number, number, number] }): CityStats {
  const stats = emptyStats();
  for (const [k, n] of Object.entries(parts.bands ?? {})) stats.residentsByBand[Number(k)] = n ?? 0;
  for (const [t, n] of Object.entries(parts.jobs ?? {})) stats.typePopulation[t as DeveloperType] = n ?? 0;
  if (parts.civic) stats.civicResidents = parts.civic;
  return stats;
}

/** Index of a wealth and EQ band in `residentsByBand` (R1 EQ1 = 0 … R3 EQ4 = 11). */
const band = (wealth: 1 | 2 | 3, eq: 1 | 2 | 3 | 4): number => (wealth - 1) * 4 + eq - 1;

describe('computeStats (P5-03: by developer type, occupancy)', () => {
  it('counts the occupants of active R/C/I buildings by type: capacity × occupancy of the desirability for the type', () => {
    const state = blankGame();
    state.stats.powerSupply = 500;
    state.stats.waterDemand = 12;
    const full = [
      stampBuilding(state, { x: 10, y: 10, kind: 'R', stage: 1, developer: 'R1' }),
      stampBuilding(state, { x: 11, y: 10, kind: 'R', stage: 3, developer: 'R2' }),
      stampBuilding(state, { x: 12, y: 10, kind: 'R', stage: 3, w: 2, h: 2, developer: 'R3' }),
      stampBuilding(state, { x: 16, y: 10, kind: 'C', stage: 2, developer: 'Co2' }),
      stampBuilding(state, { x: 17, y: 10, kind: 'I', stage: 3, w: 2, h: 2, developer: 'IHT' }),
    ];
    stampBuilding(state, { x: 14, y: 10, kind: 'R', stage: 2, state: 'construction' });
    stampBuilding(state, { x: 15, y: 10, kind: 'R', stage: 2, state: 'abandoned' });
    for (const b of full) desire(state, b, 80);
    const half = stampBuilding(state, { x: 22, y: 10, kind: 'R', stage: 3, w: 2, h: 2, developer: 'R1', education: 90 });
    desire(state, half, 40);
    stampPlaceable(state, 'coal_plant', 24, 10);

    const stats = computeStats(state);
    // Full at 80 and up, proportional below (40 → half of 32).
    expect(occupancyShare(80)).toBe(1);
    expect(occupancyShare(40)).toBe(0.5);
    expect(stats.typePopulation).toMatchObject({ R1: cap('R', 1) + 16, R2: cap('R', 3), R3: cap('R', 3, 2, 2), Co2: cap('C', 2), IHT: cap('I', 3, 2, 2), Cs1: 0 });
    const P = cap('R', 1) + cap('R', 3) + cap('R', 3, 2, 2) + 16;
    expect(stats).toMatchObject({ population: P, jobsC: cap('C', 2), jobsI: cap('I', 3, 2, 2), powerSupply: 500, waterDemand: 12 });
    // Half the residents work (AP-40).
    expect(stats.workforce).toBe(Math.round(P / 2));
    expect(stats.employed).toBe(Math.min(stats.workforce, stats.jobsC + stats.jobsI));
    // Education 40 (neutral) is EQ band 2, 90 band 4 (AP-39).
    expect(stats.residentsByBand[band(1, 2)]).toBe(cap('R', 1));
    expect(stats.residentsByBand[band(1, 4)]).toBe(16);
    expect(stats.residentsByBand[band(2, 2)]).toBe(cap('R', 3));
    // The coal plant's workers need residents (C01 p. 79: 30 / 16 / 2 workers, 2 residents a worker — AP-50).
    expect(stats.civicResidents).toEqual([60, 32, 4]);
    expect(stats.buildingsByStage).toEqual({ R: [1, 0, 3, 0, 0, 0, 0, 0], C: [0, 1, 0, 0, 0, 0, 0, 0], I: [0, 0, 1, 0, 0, 0, 0, 0] });
    expect(stats.typeStages.R3).toEqual([0, 0, 1, 0, 0, 0, 0, 0]);
  });

  it('a home taken over by poorer residents holds 40 % more and is worth 25 % less a level (C01 p. 61, 146)', () => {
    const state = blankGame();
    const b = stampBuilding(state, { x: 10, y: 10, kind: 'R', stage: 3, w: 2, h: 2, developer: 'R1', declined: 1 });
    desire(state, b, 80);
    const stats = computeStats(state);
    expect(stats.typePopulation.R1).toBe(Math.round(cap('R', 3, 2, 2) * 1.4));
    expect(stats.taxUnits.R1).toBeCloseTo(stats.typePopulation.R1 * stageIncomeFactor(b) * 0.75);
  });

  it('an empty city has no unemployment and no filled jobs', () => {
    expect(computeStats(blankGame())).toMatchObject({ population: 0, workforce: 0, unemployment: 0, jobFill: 0 });
  });
});

describe('demand of the twelve types (GAME_DESIGN proto-5 §5)', () => {
  const TD = BALANCE.typeDemand;

  it('the guide: 40 R§§ residents of EQ 2 need 20 jobs — 1 Cs§, 4 Cs§§, 6 Co§§, 1 Co§§§, 2 ID, 6 IM (C01 p. 66)', () => {
    const stats = statsOf({ bands: { [band(2, 2)]: 40 } });
    const need = Object.fromEntries(DEVELOPER_TYPES.filter((t) => zoneOfType(t) !== 'R').map((t) => [t, typeNeed(stats, t)]));
    expect(need).toEqual({ Cs1: 1, Cs2: 4, Cs3: 0, Co2: 6, Co3: 1, IA: 0, ID: 2, IM: 6, IHT: 0 });
  });

  it('the guide: 100 IM jobs need 100 R§, 90 R§§ and 10 R§§§ residents (50 / 45 / 5 workers, workforce 0.5)', () => {
    const stats = statsOf({ jobs: { IM: 100 } });
    expect([typeNeed(stats, 'R1'), typeNeed(stats, 'R2'), typeNeed(stats, 'R3')]).toEqual([100, 90, 10]);
    // Civic workers add their residents (AP-50).
    expect(typeNeed(statsOf({ civic: [60, 32, 4] }), 'R2')).toBe(32);
  });

  it('high tech only with educated residents; farms only by the IA column of EQ 1 (AP-49)', () => {
    expect(typeNeed(statsOf({ bands: { [band(2, 2)]: 100, [band(1, 2)]: 100 } }), 'IHT')).toBe(0);
    expect(typeNeed(statsOf({ bands: { [band(2, 4)]: 100 } }), 'IHT')).toBe(17.5);
    expect(typeNeed(statsOf({ bands: { [band(1, 1)]: 100, [band(2, 1)]: 100 } }), 'IA')).toBe(90);
    expect(typeNeed(statsOf({ bands: { [band(1, 2)]: 100 } }), 'IA')).toBe(0);
  });

  it('demand = scale · (overbuild · need + base − have) / max(have, floor), clamped; balance 0.8 of it', () => {
    const state = blankGame();
    const stats = statsOf({ bands: { [band(2, 2)]: 400 }, jobs: { Co2: 30 } });
    stats.typePopulation.R2 = 400;
    stats.powerSupply = 100;
    const d = computeDemand(state, stats);
    const co2 = d.types.Co2;
    expect(co2.wanted).toBeCloseTo(TD.overbuild * 60 + TD.base.Co2);
    expect(co2.have).toBe(30);
    expect(co2.raw).toBeCloseTo(Math.min(TD.scale, (TD.scale * (co2.wanted - 30)) / 30));
    expect(co2.balance).toBeCloseTo(BALANCE.demand.rawWeight * co2.raw);
    // R§§ residents with no jobs: R§§ is overbuilt.
    expect(d.types.R2.raw).toBeLessThan(0);
    // A type with nothing wanted and nothing built: 0; floors keep a small city's demand finite.
    expect(d.types.Cs3.raw).toBeCloseTo(0);
    expect(d.types.IA.raw).toBe(TD.scale); // its base, nothing built: the clamp
    for (const t of DEVELOPER_TYPES) expect(Math.abs(d.types[t].raw)).toBeLessThanOrEqual(TD.scale);
  });

  it('an empty city wants the types with a base: poor homes and shops, farms', () => {
    const state = blankGame();
    closeMonth(state);
    const { typeDemand, demand } = state.economy;
    for (const t of ['R1', 'R2', 'Cs1', 'Cs2', 'IA'] as const) expect(typeDemand[t], t).toBeGreaterThan(0);
    for (const t of ['R3', 'Co2', 'Co3', 'ID', 'IM', 'IHT'] as const) expect(typeDemand[t], t).toBeLessThanOrEqual(0);
    expect(demand.R).toBeGreaterThan(0);
    expect(demand.C).toBeGreaterThan(0);
    expect(demand.I).toBeGreaterThan(0);
  });

  it('the bars are the sums of their types / 10, clamped to ±100; each type is smoothed with its own demand', () => {
    const state = blankGame();
    // A new city starts with the demand of an empty city: its targets (P5-03).
    const initial = { ...state.economy.typeDemand };
    expect(initial).toEqual(perType((t) => computeDemand(state, state.stats).types[t].target));
    closeMonth(state);
    const first = { ...state.economy.typeDemand };
    const b = computeDemand(state, state.stats);
    closeMonth(state);
    for (const t of DEVELOPER_TYPES) {
      expect(first[t], t).toBeCloseTo(initial[t]); // nothing changed in the empty city: the target holds
      expect(state.economy.typeDemand[t], t).toBeCloseTo(0.5 * first[t] + 0.5 * b.types[t].target);
    }
    for (const z of ZONE_KEYS) {
      const sum = zoneTypes(z).reduce((a, t) => a + state.economy.typeDemand[t], 0);
      expect(state.economy.demand[z]).toBeCloseTo(Math.min(100, Math.max(-100, sum / 10)));
      expect(zoneBar(state.economy.typeDemand, z)).toBe(state.economy.demand[z]);
    }
  });

  it('more jobs raise the demand of the homes they need; more homes without jobs lower it', () => {
    const state = blankGame();
    const homes = statsOf({ bands: { [band(1, 2)]: 80 } });
    homes.typePopulation.R1 = 80;
    const before = computeDemand(state, homes).types.R1.target;
    const jobs = { ...homes, typePopulation: { ...homes.typePopulation, ID: 60 } };
    expect(computeDemand(state, jobs).types.R1.target).toBeGreaterThan(before);
    const more = { ...homes, typePopulation: { ...homes.typePopulation, R1: 200 } };
    expect(computeDemand(state, more).types.R1.target).toBeLessThan(before);
  });

  it('the tax factor (AP-03) on rates in tenths: 0 at the neutral 9 %, up to +35 % below it, down to −350 % at 20 %', () => {
    expect(BALANCE.taxes.neutral).toBe(9);
    expect(taxDemandFactor(90)).toBe(0);
    expect(taxDemandFactor(0)).toBeCloseTo(0.35);
    expect(taxDemandFactor(200)).toBeCloseTo(-3.5);
    const points: [rate: number, factor: number][] = [[30, 0.2333], [60, 0.1167], [100, -0.0289], [120, -0.2603], [150, -1.0413]];
    for (const [rate, factor] of points) expect(taxDemandFactor(rate), `${rate}‰`).toBeCloseTo(factor, 4);
    for (let t = 0; t < 200; t++) expect(taxDemandFactor(t + 1), `${t} → ${t + 1}`).toBeLessThan(taxDemandFactor(t));
  });

  it('each type reads its own rate: the tax term is a share of its balance', () => {
    const state = blankGame();
    const stats = statsOf({ bands: { [band(1, 2)]: 200 } });
    stats.typePopulation.R1 = 200;
    const at = (rates: Partial<PerType<number>>) => computeDemand(state, stats, { ...defaultTaxRates(), ...rates });
    const neutral = at({});
    for (const t of DEVELOPER_TYPES) expect(neutral.types[t].tax, t).toBe(0);
    const taxed = at({ ID: 200, Cs1: 0 });
    expect(taxed.types.ID.tax).toBeCloseTo(-3.5 * Math.abs(neutral.types.ID.balance));
    expect(taxed.types.Cs1.tax).toBeCloseTo(0.35 * Math.abs(neutral.types.Cs1.balance));
    expect(taxed.types.IM.tax).toBe(0);
    // A high rate deepens a negative balance too.
    expect(at({ R1: 200 }).types.R1.sum).toBeLessThan(neutral.types.R1.sum);
  });

  it('the demand ordinances (AP-09, P3-11, P5-04): each type loses (1 − its factor) of |balance|; homes and shops untouched', () => {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 15, { kind: 'R' });
    state.tick = BALANCE.time.daysPerMonth; // month 2: ordinances open
    const stats = computeStats(state);
    const plain = computeDemand(state, stats);
    for (const t of DEVELOPER_TYPES) expect(plain.types[t].ordinances, t).toBe(0);
    for (const id of ['clean_air', 'power_saving', 'water_saving', 'paper_reduction'] as const) run(state, { type: 'enactOrdinance', id });
    const ruled = computeDemand(state, stats);
    expect(ruled.types.R1.ordinances).toBe(0);
    // Power Conservation 0.995, Water Conservation 0.9967 on IM (research 02 X11); Clean Air only on ID.
    expect(ruled.types.IM.ordinances).toBeCloseTo((0.995 * 0.9967 - 1) * Math.abs(plain.types.IM.balance), 12);
    expect(ruled.types.ID.ordinances).toBeCloseTo((0.9967 * 0.995 * 0.995 - 1) * Math.abs(plain.types.ID.balance), 12);
    // Paper Reduction: offices only.
    expect(ruled.types.Co2.ordinances).toBeCloseTo((0.9967 - 1) * Math.abs(plain.types.Co2.balance), 12);
    expect(ruled.types.Cs1.ordinances).toBe(0);
    const why = explainDemand(state, stats);
    expect(why.zones.R.terms.some((t) => t.key === 'ordinances')).toBe(false);
    expect(why.zones.I.ordinanceFactor).toBeLessThan(1);
  });

  it('without a working power plant the homes are capped: +100 → −100 between 400 and 1 400 residents (× 10 a type)', () => {
    const { from, to } = BALANCE.demand.noPowerCap;
    expect(noPowerCap(0)).toBe(100);
    expect(noPowerCap(from)).toBe(100);
    expect(noPowerCap((from + to) / 2)).toBeCloseTo(0);
    expect(noPowerCap(to)).toBe(-100);
    const state = blankGame();
    const stats = statsOf({ jobs: { ID: 2000 } });
    stats.population = 1000;
    const dark = computeDemand(state, { ...stats, powerSupply: 0 });
    const lit = computeDemand(state, { ...stats, powerSupply: 500, powerDemand: 100 });
    expect(dark.types.R1.cap).toBeCloseTo(noPowerCap(1000) * 10);
    expect(dark.types.R1.target).toBeCloseTo(noPowerCap(1000) * 10);
    expect(lit.types.R1.cap).toBe(TD.scale);
    expect(dark.types.ID.target).toBe(lit.types.ID.target);
  });

  it('a power or water shortage costs every type the shortage penalty × 10', () => {
    const state = blankGame();
    const stats = computeStats(state);
    const fine = computeDemand(state, { ...stats, powerSupply: 50, powerDemand: 50 });
    const noPower = computeDemand(state, { ...stats, powerDemand: 4 });
    const noWater = computeDemand(state, { ...stats, waterSupply: 10, waterDemand: 11 });
    for (const t of DEVELOPER_TYPES) {
      expect(noPower.types[t].shortage).toBe(BALANCE.demand.shortagePenalty * 10);
      expect(noWater.types[t].sum - fine.types[t].sum).toBeCloseTo(BALANCE.demand.shortagePenalty * 10);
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
   * The explanation against the simulation: the terms add up to the bar target `computeDemand` gives for the next
   * close's inputs, and `next` is exactly the bar the economy's monthly step sets on this state.
   */
  function expectExact(state: GameState): DemandWhy {
    const why = explainDemand(state);
    const closeTick = (Math.floor(state.tick / 30) + 1) * 30 - 1;
    const breakdown = computeDemand(state, computeStats(state), demandTaxRates(state.economy, closeTick));
    for (const z of ZONE_KEYS) {
      const w = why.zones[z];
      expect(w.now, z).toBe(state.economy.demand[z]);
      expect(w.target, z).toBe(breakdown.target[z]);
      expect(sum(why, z), `${z}: the terms add up to the target`).toBeCloseTo(w.target, 9);
      expect(w.target).toBeGreaterThanOrEqual(D.min);
      expect(w.target).toBeLessThanOrEqual(D.max);
      expect(w.types.map((t) => t.type)).toEqual(zoneTypes(z));
    }
    const tick = state.tick;
    state.tick = closeTick;
    economyMonthly(state, newContext());
    state.tick = tick;
    for (const z of ZONE_KEYS) expect(state.economy.demand[z], `${z}: what the month close sets`).toBe(why.zones[z].next);
    return why;
  }

  it('a young town with homes and no jobs: homes want jobs, shops and industry want to grow', () => {
    const state = blankGame();
    stampRow(state, 10, 2, 25, { kind: 'R', stage: 3, developer: 'R1' }); // 200 homes' worth, no jobs (and no plant: no civic workers)
    closeMonth(state);
    const why = expectExact(state);
    expect(why.zones.R.target).toBeLessThan(0);
    expect(why.zones.R.driver).toMatchObject({ term: 'balance', sign: -1 });
    expect(['zone_C', 'zone_I']).toContain(why.zones.R.driver!.fix);
    for (const z of ['C', 'I'] as const) expect(why.zones[z].driver).toEqual({ term: 'balance', sign: 1, fix: `zone_${z}` });
    expect(why.zones.R.terms.map((t) => t.key)).toEqual(expect.arrayContaining(['balance', 'tax']));
    expect(why.zones.R.types.find((t) => t.type === 'R1')!.have).toBe(state.stats.typePopulation.R1);
  });

  it('jobs for every worker: homes want to grow; too many shops want residents', () => {
    const state = blankGame();
    place(state, 'coal_plant', 28, 5);
    stampRow(state, 10, 8, 5, { kind: 'R', developer: 'R1' });
    stampRow(state, 12, 2, 20, { kind: 'C', stage: 3, developer: 'Cs1' });
    closeMonth(state);
    const why = expectExact(state);
    expect(why.noPowerCap).toBeNull();
    expect(why.zones.R.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_R' });
    expect(term(why, 'C', 'balance')).toBeLessThan(0);
    expect(why.zones.C.driver).toEqual({ term: 'balance', sign: -1, fix: 'zone_R' });
  });

  it('without a working power plant the housing cap takes off what it binds, and it drives the zone', () => {
    const state = blankGame();
    state.options.localFires = false;
    connectedRoad(state);
    for (let y = 10; y < 15; y++) stampRow(state, y, 2, 25, { kind: 'R', stage: 3, developer: 'R1' });
    for (const y of [16, 18]) stampRow(state, y, 2, 12, { kind: 'I', stage: 3, w: 2, h: 2, developer: 'ID' });
    closeMonth(state);
    setDesirability(state, 80, 0, 10, 32, 10); // full homes and factories: 1 000 residents, 480 jobs
    const why = expectExact(state);
    expect(why.population).toBe(1000);
    expect(why.noPowerCap).toBe(noPowerCap(why.population));
    expect(term(why, 'R', 'no_power')).toBeLessThan(-DRIVER_MIN);
    expect(why.zones.R.driver).toEqual({ term: 'no_power', sign: -1, fix: 'power' });
    expect(term(why, 'C', 'no_power')).toBeUndefined();
  });

  it('a power or water shortage: every zone loses the penalty; the plant or pump that is short', () => {
    const state = blankGame();
    closeMonth(state);
    state.stats = { ...state.stats, powerSupply: 10, powerDemand: 50 };
    const power = explainDemand(state);
    expect(power.powerShort).toBe(true);
    for (const z of ZONE_KEYS) expect(term(power, z, 'shortage')).toBeCloseTo((D.shortagePenalty * zoneTypes(z).length * 10) / 10);
    state.stats = { ...state.stats, powerSupply: 50, powerDemand: 50, waterSupply: 0, waterDemand: 30 };
    const water = expectExact(state);
    expect(water.waterShort).toBe(true);
    expect(water.powerShort).toBe(false);
  });

  it('the tax term reads the rate demand remembers; a lowered rate still remembered asks for nothing', () => {
    const state = blankGame();
    run(state, { type: 'setTaxRate', zone: 'R', rate: 15 });
    for (const t of zoneTypes('R')) expect(state.economy.taxRates[t]).toBe(150);
    const raised = explainDemand(state);
    expect(raised.zones.R).toMatchObject({ taxRate: 15, demandRate: 15, memoryUntil: null });
    expect(raised.zones.R.taxFactor).toBeCloseTo(taxDemandFactor(150));
    expect(term(raised, 'R', 'tax')).toBeLessThan(0);
    expect(raised.zones.R.driver).toEqual({ term: 'tax', sign: -1, fix: 'taxes' });
    expectExact(state);
    run(state, { type: 'setTaxRate', zone: 'R', rate: 9 });
    const lowered = explainDemand(state);
    expect(lowered.zones.R).toMatchObject({ taxRate: 9, demandRate: 15, memoryUntil: state.tick + 90 });
    expect(lowered.zones.R.driver).toEqual({ term: 'tax', sign: -1, fix: null });
    state.tick += 90;
    expect(explainDemand(state).zones.R).toMatchObject({ taxRate: 9, demandRate: 9, memoryUntil: null });
  });

  it('the clamps are their own term; the clamp never drives a zone', () => {
    const state = blankGame();
    place(state, 'coal_plant', 28, 5);
    stampRow(state, 13, 2, 20, { kind: 'I', stage: 3, developer: 'ID' }); // jobs and no workers: R§ at its limit
    closeMonth(state);
    const why = expectExact(state);
    expect(term(why, 'R', 'limit')).toBeLessThan(0);
    expect(why.zones.R.driver).toEqual({ term: 'balance', sign: 1, fix: 'zone_R' });
  });

  it('adds up exactly in random towns and in the fixtures', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rng = seedRng(seed);
      const state = blankGame();
      if (nextFloat(rng) < 0.7) connectedRoad(state);
      if (nextFloat(rng) < 0.5) place(state, 'coal_plant', 28, 5);
      for (const t of DEVELOPER_TYPES) {
        state.economy.taxRates[t] = nextInt(rng, 201);
        state.economy.taxPeak[t] = { rate: nextInt(rng, 201), untilTick: nextInt(rng, 120) };
        state.economy.typeDemand[t] = nextInt(rng, 2001) - 1000;
      }
      for (const z of ZONE_KEYS) state.economy.demand[z] = zoneBar(state.economy.typeDemand, z);
      const count = nextInt(rng, 120);
      for (let k = 0; k < count; k++) {
        const x = 2 + nextInt(rng, 28);
        const y = 6 + nextInt(rng, 24);
        const i = idx(state.world, x, y);
        if (state.world.building[i] !== 0 || state.world.road[i] !== 0) continue;
        const kind = ZONE_KEYS[nextInt(rng, 3)]!;
        const types = zoneTypes(kind).filter((t) => t !== 'IA');
        stampBuilding(state, { kind, x, y, stage: (1 + nextInt(rng, 3)) as 1 | 2 | 3, developer: types[nextInt(rng, types.length)]!, education: nextInt(rng, 101) });
        zoneRect(state, kind, x, y);
        setDesirability(state, nextInt(rng, 101), x, y);
      }
      state.stats = {
        ...computeStats(state),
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

describe('taxes (GAME_DESIGN proto-3 §5, proto-5 §8)', () => {
  /** A stable city: 10 houses, 2 shops, 2 workshops, demand settled at 9%. */
  function settledCity(): GameState {
    const state = blankGame();
    connectedRoad(state);
    stampRow(state, 10, 8, 10, { kind: 'R', developer: 'R1' });
    stampRow(state, 12, 8, 2, { kind: 'C', stage: 2, developer: 'Cs1' });
    stampRow(state, 13, 8, 2, { kind: 'I', stage: 1, developer: 'ID' });
    closeMonths(state, 12);
    return state;
  }

  /** R income of a month at `rate` percent: the taxed homes' units (`taxUnits`) × income per unit × rate. */
  const incomeR = (state: GameState, rate: number): number => Math.round((state.stats.taxUnits.R1 * BALANCE.taxes.incomePerUnit.R * rate) / 100);

  it('raising R tax 9 → 15: R income and R demand both react the same month', () => {
    const control = settledCity();
    const taxed = settledCity();
    expect(run(taxed, { type: 'setTaxRate', zone: 'R', rate: 15 }).result.ok).toBe(true);
    closeMonth(control);
    closeMonth(taxed);
    expect(taxed.economy.lastMonth?.income.R).toBe(incomeR(taxed, 15));
    expect(control.economy.lastMonth?.income.R).toBe(incomeR(control, 9));
    expect(taxed.economy.typeDemand.R1).toBeLessThan(control.economy.typeDemand.R1);
    expect(taxed.economy.typeDemand.Cs1).toBe(control.economy.typeDemand.Cs1);
  });

  it('a raise and an immediate return: demand keeps the penalty 90 days, income is back at once', () => {
    const control = settledCity();
    const taxed = settledCity();
    const start = taxed.tick;
    run(taxed, { type: 'setTaxRate', zone: 'R', rate: 20 });
    run(taxed, { type: 'setTaxRate', zone: 'R', rate: 9 });
    expect(taxed.economy.taxRates.R1).toBe(90);
    expect(taxed.economy.taxPeak.R1).toEqual({ rate: 200, untilTick: start + 90 });
    for (let month = 1; month <= 4; month++) {
      closeMonth(control);
      closeMonth(taxed);
      expect(taxed.economy.lastMonth?.income).toEqual(control.economy.lastMonth?.income);
      if (month <= 3) {
        expect(demandTaxRates(taxed.economy, taxed.tick - 1).R1, `month ${month}`).toBe(200);
        expect(taxed.economy.typeDemand.R1, `month ${month}`).toBeLessThan(control.economy.typeDemand.R1);
      } else {
        expect(demandTaxRates(taxed.economy, taxed.tick - 1).R1).toBe(90);
      }
    }
  });

  it('setTaxRate: whole percent 0–20 for every type of the zone (the bridge until P5-06), anything else is refused', () => {
    const state = blankGame();
    for (const rate of [0, 9, 20]) expect(run(state, { type: 'setTaxRate', zone: 'C', rate }).result.ok, String(rate)).toBe(true);
    for (const rate of [-1, 21, 7.5, Number.NaN]) {
      expect(run(state, { type: 'setTaxRate', zone: 'C', rate }).result, String(rate)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    }
    for (const t of zoneTypes('C')) expect(state.economy.taxRates[t]).toBe(200);
    for (const t of zoneTypes('R')) expect(state.economy.taxRates[t]).toBe(90);
  });

  it('the memory keeps the highest rate of the last 90 days: a higher remembered peak keeps its own end', () => {
    const state = blankGame();
    run(state, { type: 'setTaxRate', zone: 'I', rate: 18 });
    state.tick = 10;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 12 }); // remembers 18 until 100
    state.tick = 40;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 9 });
    expect(state.economy.taxPeak.IM).toEqual({ rate: 180, untilTick: 100 });
    expect(demandTaxRates(state.economy, 99).IM).toBe(180);
    expect(demandTaxRates(state.economy, 100).IM).toBe(90);
    state.tick = 120;
    run(state, { type: 'setTaxRate', zone: 'I', rate: 11 });
    run(state, { type: 'setTaxRate', zone: 'I', rate: 10 });
    expect(state.economy.taxPeak.IHT).toEqual({ rate: 110, untilTick: 210 });
  });
});

describe('monthly budget', () => {
  it('income follows the formulas at the set rates; roads cost upkeep per tile, the highway is free', () => {
    const state = blankGame();
    connectedRoad(state, 5, 6);
    stampRow(state, 10, 8, 7, { kind: 'R', stage: 2, developer: 'R1' });
    stampRow(state, 12, 8, 3, { kind: 'C', stage: 3, developer: 'Cs1' });
    stampRow(state, 13, 8, 2, { kind: 'I', stage: 3, developer: 'ID' });
    stampPlaceable(state, 'coal_plant', 20, 20); // 4×4: tiles 20..23
    stampPlaceable(state, 'water_pump', 24, 20);
    stampPlaceable(state, 'water_pump', 25, 20);
    for (const [zone, rate] of [['R', 9], ['C', 11], ['I', 13]] as [ZoneKey, number][]) {
      run(state, { type: 'setTaxRate', zone, rate });
    }
    const funds = state.economy.funds;
    const events = closeMonth(state);

    const report = state.economy.lastMonth;
    expect(report).not.toBeNull();
    const u = state.stats.taxUnits;
    expect(u.R1).toBeGreaterThan(0);
    expect(report?.income).toEqual({
      R: Math.round((u.R1 * 5 * 9) / 100),
      C: Math.round((u.Cs1 * 6 * 11) / 100),
      I: Math.round((u.ID * 5 * 13) / 100),
    });
    expect(report?.expenses).toEqual({
      ...emptyExpenses(),
      roads: 1, // 6 tiles × 0.10 = 0.6, the line rounds once (P3-D04)
      power: placeableSpec('coal_plant').upkeep,
      water: 2 * placeableSpec('water_pump').upkeep,
    });
    expect(state.economy.funds).toBe(funds + monthNet(report!));
    expect(report).toMatchObject({ monthStartTick: 0, funds: state.economy.funds, population: state.stats.population });
    expect(report?.demand).toEqual(state.economy.demand);
    expect(report?.populationByType).toEqual(state.stats.typePopulation);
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
    stampRow(state, 10, 8, 10, { kind: 'R' }); // ~40 residents · 5 · 9 % a month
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
