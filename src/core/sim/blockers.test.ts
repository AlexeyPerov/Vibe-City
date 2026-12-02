import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { HIGHWAY_ROW, run, wire } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { nextFloat, nextInt, seedRng } from '../rng.ts';
import { DensityCode, ZONE_DENSITIES, ZONE_KEYS, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { getBuildingAt } from '../world/buildings.ts';
import { idx } from '../world/world.ts';
import {
  desirabilityDrags,
  getDevelopmentBlockers,
  GROWTH_CHECKS,
  growthChance,
  growthReport,
  unconnectedRoadNear,
  type GrowthCheck,
  type GrowthReport,
} from './blockers.ts';
import { recomputeFields } from './fields.ts';
import { findMergeSquare } from './growth-merge.ts';
import { blankGame, lot, pinDemand, place, roadColumn, setDesirability, zoneRect } from './growth-fixtures.ts';
import { canSpawn, canUpgrade, isZoneBuilding, spawnChance, upgradeChance } from './growth-rules.ts';
import { gridAt } from './power-grid.ts';
import { recomputeUtilities } from './utilities.ts';

const G = BALANCE.growth;
const B = BALANCE.buildings;
const DAYS = BALANCE.time.daysPerMonth;

const codes = (state: GameState, x: number, y: number): string[] => getDevelopmentBlockers(state, x, y).map((b) => b.code);

/** An isolated road (not connected to the highway) along row `y` from `x0` to `x1`, built by command. */
function looseRoad(state: GameState, x0: number, x1: number, y: number): void {
  const path = Array.from({ length: x1 - x0 + 1 }, (_, k) => ({ x: x0 + k, y }));
  const { result } = run(state, { type: 'buildRoad', path });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
}

/** A powered and watered town by the highway (plant and pump at the east end, out of the way). */
function servedTown(): GameState {
  const state = blankGame();
  place(state, 'coal_plant', 28, 5);
  place(state, 'water_pump', 27, 5);
  return state;
}

describe('getDevelopmentBlockers: empty tiles', () => {
  it('names what keeps a lot empty; a lot that can develop has none', () => {
    const state = blankGame();
    const { world } = state;
    const low = G.spawnMinDemand - 5; // below the bound of speculative building (D-43)
    pinDemand(state, { R: 50, C: low, I: 20 });
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_zone' }]);
    expect(getDevelopmentBlockers(state, 3, HIGHWAY_ROW)).toEqual([{ code: 'on_road' }]);
    expect(getDevelopmentBlockers(state, -1, 6)).toEqual([]);

    zoneRect(state, 'R', 3, 6);
    // No building without power (proto-3 §7).
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_power' }]);
    place(state, 'wind_turbine', 24, 5);
    wire(state); // P4-01: a line from the turbine to the lot
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(spawnChance(state, 'R', world.desirability[idx(world, 3, 6)] ?? 0));
    // Nor below desirability 50.
    setDesirability(state, 49, 3, 6);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'low_desirability', value: 49, required: BALANCE.zoneGrowth.minDesirability }]);
    setDesirability(state, 60, 3, 6);

    zoneRect(state, 'R', 3, 20);
    expect(getDevelopmentBlockers(state, 3, 20)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    expect(growthChance(state, 3, 20)).toBeNull();

    zoneRect(state, 'C', 5, 6);
    expect(getDevelopmentBlockers(state, 5, 6)).toEqual([{ code: 'zone_demand_negative', value: low, required: G.spawnMinDemand }]);
  });

  it('a road in reach that does not lead to the highway is "not connected", not "no road"', () => {
    const state = blankGame();
    place(state, 'wind_turbine', 24, 5);
    pinDemand(state, { R: 50 });
    looseRoad(state, 20, 22, 20);
    zoneRect(state, 'R', 21, 23); // 3 tiles from the loose road
    zoneRect(state, 'R', 21, 24); // 4 tiles: out of reach
    // Off the network a lot has no power either.
    expect(getDevelopmentBlockers(state, 21, 23)).toEqual([{ code: 'road_not_connected' }, { code: 'no_power' }]);
    expect(getDevelopmentBlockers(state, 21, 24)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    expect(unconnectedRoadNear(state.world, { x: 21, y: 23, w: 1, h: 1 })).toBe(true);
    // Connect it: the lot develops.
    roadColumn(state, 20, HIGHWAY_ROW + 1, 19);
    wire(state);
    expect(getDevelopmentBlockers(state, 21, 23)).toEqual([]);
    expect(unconnectedRoadNear(state.world, { x: 21, y: 23, w: 1, h: 1 })).toBe(false);
  });
});

describe('getDevelopmentBlockers: buildings', () => {
  it('construction, abandoned, top stage; utilities never grow', () => {
    const state = servedTown();
    state.tick = 100;
    pinDemand(state, { R: 50, C: 5 });
    lot(state, 2, 6, { state: 'construction', readyAt: 112 });
    lot(state, 3, 6, { state: 'abandoned' });
    lot(state, 5, 6, { level: 3, w: 2, h: 2 });
    wire(state);
    lot(state, 4, 20, { kind: 'C', state: 'abandoned' }); // after the wiring: its own grid, without a plant
    recomputeUtilities(state);
    const clear = G.abandonedSelfClear.demandAbove;
    expect(getDevelopmentBlockers(state, 2, 6)).toEqual([{ code: 'under_construction', value: 12 }]);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'abandoned', value: 50, required: clear }]);
    expect(getDevelopmentBlockers(state, 4, 20)).toEqual([
      { code: 'abandoned', value: 5, required: clear },
      { code: 'no_road_access', stage: 1 },
      { code: 'no_power', stage: 1 },
    ]);
    expect(getDevelopmentBlockers(state, 6, 7)).toEqual([{ code: 'max_level', stage: 'big' }]);
    expect(growthChance(state, 6, 7)).toBeNull();
    expect(getDevelopmentBlockers(state, 28, 5)).toEqual([]);
    expect(growthChance(state, 28, 5)).toBeNull();
  });

  it('stage 1 → 2: demand, age (months left), desirability with the numbers, water', () => {
    const state = blankGame();
    state.tick = 4 * DAYS + 10;
    place(state, 'coal_plant', 24, 5);
    lot(state, 3, 6);
    wire(state);
    setDesirability(state, 32, 3, 6);
    const weak = G.upgradeMinDemand - 1;
    pinDemand(state, { R: weak });
    // In the checklist's order: water, then demand, desirability and age.
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'no_water', stage: 2 },
      { code: 'low_demand', value: weak, required: G.upgradeMinDemand, stage: 2 },
      { code: 'low_desirability', value: 32, required: G.levelThreshold.R[2], stage: 2 },
      { code: 'too_young', value: 4, required: G.minAgeMonths[2], daysLeft: G.minAgeMonths[2] * DAYS - (4 * DAYS + 10), stage: 2 },
    ]);

    place(state, 'water_pump', 22, 5);
    pinDemand(state, { R: 60 });
    setDesirability(state, G.levelThreshold.R[2], 3, 6);
    state.tick = G.minAgeMonths[2] * DAYS;
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(upgradeChance(state, 'R'));

    // A plant that has nothing to spare for the extra consumption: a shortage with the numbers.
    const extra = BALANCE.consumption.power.R[2] - BALANCE.consumption.power.R[1];
    const grid = state.stats.powerGrids[gridAt(state, idx(state.world, 3, 6)) - 1]!; // P4-01: the house's grid
    grid.demand = grid.supply - (extra - 1);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'power_shortage', value: extra - 1, required: extra, stage: 2 }]);
  });

  it('stage 2 → 3: a stage 2 without water is declining; a pump short of capacity is a water shortage', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    lot(state, 3, 6, { level: 2 });
    wire(state);
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[3] * DAYS;
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_water', stage: 2, decline: true }, { code: 'no_water', stage: 3 }]);
    expect(growthReport(state, 3, 6).troubleLimit).toBe(BALANCE.zoneGrowth.troubleMonths.resource);
    place(state, 'water_pump', 22, 5);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthReport(state, 3, 6).troubleLimit).toBeNull();
    // P4-02: spare water is the network's.
    for (const g of state.stats.waterGrids) g.demand = g.supply;
    // The extra of stage 3 over stage 2 (P3-10: stage 2 already draws water).
    const extra = BALANCE.consumption.water.R[3] - BALANCE.consumption.water.R[2];
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'water_shortage', value: 0, required: extra, stage: 3 }]);
  });

  it('a building failing its own stage is declining: those reasons come first, then the checklist of the next stage', () => {
    const state = blankGame();
    state.tick = 24 * DAYS;
    lot(state, 3, 6, { level: 2 }); // stage 2 without any power plant
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    // Stage 3 needs power and water too: the checklist says so again for its stage.
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'no_power', stage: 2, decline: true },
      { code: 'no_water', stage: 2, decline: true },
      { code: 'no_power', stage: 3 },
      { code: 'no_water', stage: 3 },
    ]);
    expect(growthReport(state, 3, 6).troubleLimit).toBe(6);

    // Off the road network altogether (the road nearby is cut off): the decline names that, two months.
    lot(state, 21, 22);
    looseRoad(state, 20, 22, 20);
    expect(getDevelopmentBlockers(state, 21, 22)[0]).toEqual({ code: 'road_not_connected', stage: 1, decline: true });
    expect(growthReport(state, 21, 22).troubleLimit).toBe(2);

    // Demand so low that buildings are abandoned: a decline, not a mere "low demand".
    pinDemand(state, { R: -50 });
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'no_power', stage: 2, decline: true },
      { code: 'no_water', stage: 2, decline: true },
      { code: 'zone_demand_negative', value: -50, required: G.abandon.demandBelow, stage: 2, decline: true },
      { code: 'no_power', stage: 3 },
      { code: 'no_water', stage: 3 },
      { code: 'low_demand', value: -50, required: G.upgradeMinDemand, stage: 3 },
    ]);
  });

  it('stage 3 merges into a 2×2: partners first, then the closest square’s reasons', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { level: 3 });
    setDesirability(state, 90, 3, 6);
    wire(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_merge_partners', stage: 'big' }]);

    for (const [x, y] of [[4, 6], [3, 7], [4, 7]] as const) lot(state, x, y, { level: 3 });
    setDesirability(state, 90, 3, 6, 2, 2);
    wire(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBe(G.merge.base);
    pinDemand(state, { R: G.merge.minDemand - 1 });
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([
      { code: 'low_demand', value: G.merge.minDemand - 1, required: G.merge.minDemand, stage: 'big' },
    ]);
  });
});

describe('density limit in the inspector (P2-01, P2-D51)', () => {
  it('is a reason of the next stage like any other; the chance is gone', () => {
    const state = servedTown();
    state.tick = 2 * 12 * DAYS;
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { density: 'low' });
    lot(state, 4, 6, { density: 'medium', level: 2 });
    lot(state, 5, 6, { density: 'medium' });
    setDesirability(state, 90, 3, 6, 3, 1);
    wire(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'density_limit', value: DensityCode.low, required: DensityCode.medium, stage: 2 }]);
    expect(growthChance(state, 3, 6)).toBeNull();
    expect(getDevelopmentBlockers(state, 4, 6)).toEqual([{ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high, stage: 3 }]);
    expect(getDevelopmentBlockers(state, 5, 6)).toEqual([]);
    expect(growthChance(state, 5, 6)).toBe(upgradeChance(state, 'R'));
  });

  it('stage 3 below high cannot merge: without partners both are named; a mixed square names density, not partners', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { level: 3, density: 'medium' }); // downzoned after it grew
    setDesirability(state, 90, 3, 6, 2, 2);
    wire(state);
    const big = { code: 'density_limit', value: DensityCode.medium, required: DensityCode.high, stage: 'big' };
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_merge_partners', stage: 'big' }, big]);

    for (const [x, y] of [[4, 6], [3, 7], [4, 7]] as const) lot(state, x, y, { level: 3 });
    wire(state);
    // (4, 7) is high, but every square around it holding four partners includes the medium lot.
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([big]);
    setZone(state.world, idx(state.world, 3, 6), ZoneType.R, 'high');
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([]);
  });

  it('a building above its density keeps its decline reasons first, then every unmet condition of the next stage', () => {
    const state = servedTown();
    state.tick = 2 * 12 * DAYS;
    pinDemand(state, { R: 100 });
    lot(state, 3, 20, { level: 2, density: 'low' }); // no road: fails its own stage
    expect(codes(state, 3, 20)).toEqual([
      'no_road_access', 'no_power', 'no_water', // its own stage (declining)
      'no_road_access', 'no_power', 'no_water', 'density_limit', // stage 3 (desirability 58 of bare land is enough)
    ]);
  });
});

describe('merge reasons', () => {
  it('come from the square closest to qualifying, not the first one tried', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    for (const [x, y] of [[3, 6], [4, 6], [5, 6], [3, 7], [4, 7], [5, 7]] as const) lot(state, x, y, { level: 3 });
    wire(state);
    setDesirability(state, 90, 3, 6, 3, 2);
    setDesirability(state, 20, 5, 6, 1, 2); // the square to the right of (4, 6): average 55, too low
    setDesirability(state, 0, 3, 6); // the square to the left: 57.5, too low as well
    setDesirability(state, 50, 3, 7);
    state.world.water[idx(state.world, 5, 6)] = 0; // and on the right a partner without water
    // Tried first: the square with (4, 6) as top-left (two reasons); closest: the one to the left (one).
    expect(getDevelopmentBlockers(state, 4, 6)).toEqual([
      { code: 'low_desirability', value: (0 + 90 + 50 + 90) / 4, required: G.levelThreshold.R.big, stage: 'big' },
    ]);
  });
});

describe('housing demand in a town without power (D-43)', () => {
  it('is tagged noPower while the cap is in force, and only for homes', () => {
    const state = blankGame();
    zoneRect(state, 'R', 3, 6);
    zoneRect(state, 'C', 4, 6);
    lot(state, 5, 6, { level: 1, bornAt: -12 * DAYS });
    setDesirability(state, 80, 3, 6, 3, 1);
    pinDemand(state, { R: G.spawnMinDemand - 2, C: G.spawnMinDemand - 2 });
    state.stats.population = 1200; // above noPowerCap.from: the cap is what keeps R down
    const lotReasons = getDevelopmentBlockers(state, 3, 6);
    expect(lotReasons).toEqual([
      { code: 'no_power' },
      { code: 'zone_demand_negative', value: G.spawnMinDemand - 2, required: G.spawnMinDemand, noPower: true },
    ]);
    expect(getDevelopmentBlockers(state, 4, 6).every((b) => !b.noPower)).toBe(true);
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')).toMatchObject({ noPower: true });

    // A small town is not held back by the cap yet; a working plant lifts it.
    state.stats.population = BALANCE.demand.noPowerCap.from;
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
    state.stats.population = 1200;
    place(state, 'coal_plant', 24, 5);
    expect(state.stats.powerSupply).toBeGreaterThan(0);
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
  });
});

describe('the five situations of the acceptance criteria', () => {
  /**
   * Town by the highway: a street at x = 10 going south, a plant and a pump on it, demand for all zones.
   * Funds for a second plant: situation 3 bulldozes the plant, situation 4 builds it again.
   */
  function town(): GameState {
    const state = blankGame({ funds: BALANCE.economy.startingFunds + placeableSpec('coal_plant').cost });
    roadColumn(state, 10, HIGHWAY_ROW + 1, 30);
    place(state, 'coal_plant', 28, 5);
    place(state, 'water_pump', 27, 5);
    pinDemand(state, { R: 60, C: 40, I: 40 });
    state.tick = 24 * DAYS;
    return state;
  }

  it('no road, road not connected, no power, pollution, negative demand', () => {
    const state = town();
    // 1. No road: a zone far from every road.
    zoneRect(state, 'R', 24, 24);
    expect(codes(state, 24, 24)).toEqual(['no_road_access', 'no_power']);

    // 2. A road that does not reach the highway.
    looseRoad(state, 20, 23, 28);
    zoneRect(state, 'R', 21, 29);
    expect(codes(state, 21, 29)).toEqual(['road_not_connected', 'no_power']);

    // 3. No power: the plant is bulldozed, a stage-1 house by the street loses its stage and cannot grow.
    lot(state, 11, 20);
    setDesirability(state, 70, 11, 20);
    wire(state);
    expect(codes(state, 11, 20)).toEqual([]);
    run(state, { type: 'bulldoze', rect: { x: 28, y: 5, w: 1, h: 1 } });
    expect(codes(state, 11, 20)).toEqual(['no_power', 'no_power', 'no_water']);

    // 4. Pollution: a coal plant next to homes drags their desirability below the stage-2 threshold.
    place(state, 'coal_plant', 28, 5);
    lot(state, 11, 12);
    place(state, 'coal_plant', 12, 10); // tiles 12..15, 10..13: next to the house
    wire(state);
    recomputeFields(state);
    const house = getDevelopmentBlockers(state, 11, 12);
    expect(house).toEqual([
      { code: 'low_desirability', value: state.world.desirability[idx(state.world, 11, 12)], required: G.levelThreshold.R[2], stage: 2 },
    ]);
    const drags = desirabilityDrags(state, 11, 12);
    expect(drags[0]?.term).toBe('air');
    expect(drags[0]!.value).toBeLessThan(-5);

    // 5. Negative demand: shops nobody needs.
    const glut = G.spawnMinDemand - 10;
    pinDemand(state, { C: glut });
    zoneRect(state, 'C', 9, 25);
    wire(state);
    setDesirability(state, 60, 9, 25); // away from the plant's air
    expect(getDevelopmentBlockers(state, 9, 25)).toEqual([{ code: 'zone_demand_negative', value: glut, required: G.spawnMinDemand }]);
  });
});

/** The checklist as `code: ✓|✗ <blocker code>`, for compact expectations. */
const lines = (report: GrowthReport): string[] => report.checks.map((c) => `${c.code}: ${c.blocker ? `✗ ${c.blocker.code}` : '✓'}`);
const check = (report: GrowthReport, code: GrowthCheck['code']): GrowthCheck => {
  const c = report.checks.find((x) => x.code === code);
  if (!c) throw new Error(`no ${code} line in ${lines(report).join(', ')}`);
  return c;
};

describe('growthReport: the checklist of the next step (P2-D51)', () => {
  it('a low-density stage-1 house in a town without water: water and density both unmet, water first', () => {
    // The UX review: the inspector named only the density, and the player paid for medium density
    // to find the houses still not growing — stage 2 needs water as well (proto-3: power already for stage 1).
    const state = blankGame();
    state.tick = 9 * DAYS;
    place(state, 'coal_plant', 24, 5);
    lot(state, 3, 6, { density: 'low' });
    wire(state);
    setDesirability(state, 52, 3, 6);
    pinDemand(state, { R: 45 });
    const report = growthReport(state, 3, 6);
    expect(report.status).toEqual([]);
    expect(report.next).toBe(2);
    expect(lines(report)).toEqual(['road: ✓', 'power: ✓', 'water: ✗ no_water', 'density: ✗ density_limit', 'demand: ✓', 'desirability: ✓', 'age: ✓']);
    expect(check(report, 'density')).toEqual({
      code: 'density',
      value: DensityCode.low,
      required: DensityCode.medium,
      blocker: { code: 'density_limit', value: DensityCode.low, required: DensityCode.medium, stage: 2 },
    });
    // Met conditions carry their numbers too: demand, desirability, age in months against the stage's bounds.
    expect(check(report, 'demand')).toMatchObject({ value: 45, required: G.upgradeMinDemand, blocker: null });
    expect(check(report, 'desirability')).toMatchObject({ value: 52, required: G.levelThreshold.R[2], blocker: null });
    expect(check(report, 'age')).toMatchObject({ value: 9, required: G.minAgeMonths[2], blocker: null });
    expect(growthChance(state, 3, 6)).toBeNull();

    // A pump ticks water off; the density is what is left — and the simulation's one reason.
    place(state, 'water_pump', 22, 5);
    expect(lines(growthReport(state, 3, 6))).toEqual(['road: ✓', 'power: ✓', 'water: ✓', 'density: ✗ density_limit', 'demand: ✓', 'desirability: ✓', 'age: ✓']);
    expect(canUpgrade(state, getBuildingAt(state, 3, 6)!).map((b) => b.code)).toEqual(['density_limit']);
    // Medium density: all met, only chance stands before stage 2.
    setZone(state.world, idx(state.world, 3, 6), ZoneType.R, 'medium');
    const ready = growthReport(state, 3, 6);
    expect(ready.checks.every((c) => c.blocker === null)).toBe(true);
    expect(check(ready, 'density')).toMatchObject({ value: DensityCode.medium, required: DensityCode.medium });
    expect(growthChance(state, 3, 6)).toBeCloseTo(upgradeChance(state, 'R'));
  });

  it('stage 3 adds water; a merge lists partners, road, power, water, density, demand, desirability', () => {
    const state = servedTown();
    state.tick = 2 * 12 * DAYS;
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { level: 2, density: 'medium' });
    setDesirability(state, 90, 3, 6, 2, 2);
    wire(state);
    const stage3 = growthReport(state, 3, 6);
    expect(stage3.next).toBe(3);
    expect(lines(stage3)).toEqual(['road: ✓', 'power: ✓', 'water: ✓', 'density: ✗ density_limit', 'demand: ✓', 'desirability: ✓', 'age: ✓']);

    // A lone stage 3: the partners first; desirability is a square's average, so it waits for a square.
    lot(state, 8, 6, { level: 3 });
    setDesirability(state, 90, 8, 6);
    wire(state);
    const alone = growthReport(state, 8, 6);
    expect(alone.next).toBe('big');
    expect(lines(alone)).toEqual(['partners: ✗ no_merge_partners', 'road: ✓', 'power: ✓', 'water: ✓', 'density: ✓', 'demand: ✓']);
    // Four partners: the square's average desirability and demand with their merge bounds.
    for (const [x, y] of [[9, 6], [8, 7], [9, 7]] as const) lot(state, x, y, { level: 3 });
    setDesirability(state, 90, 8, 6, 2, 2);
    wire(state);
    const square = growthReport(state, 8, 6);
    expect(lines(square)).toEqual(['partners: ✓', 'road: ✓', 'power: ✓', 'water: ✓', 'density: ✓', 'demand: ✓', 'desirability: ✓']);
    expect(check(square, 'desirability')).toMatchObject({ value: 90, required: G.levelThreshold.R.big });
    expect(check(square, 'demand')).toMatchObject({ value: 100, required: G.merge.minDemand });
    expect(growthChance(state, 8, 6)).toBe(G.merge.base);
  });

  it('an empty lot: road, power, demand above the bound, desirability 50; tiles without a step have a status and no checklist', () => {
    const state = servedTown();
    pinDemand(state, { R: 50, C: G.spawnMinDemand });
    zoneRect(state, 'R', 3, 6, 1, 1, 'low');
    wire(state);
    setDesirability(state, 60, 3, 6);
    expect(growthReport(state, 3, 6)).toMatchObject({ status: [], next: 'lot' });
    expect(lines(growthReport(state, 3, 6))).toEqual(['road: ✓', 'power: ✓', 'demand: ✓', 'desirability: ✓']);
    expect(check(growthReport(state, 3, 6), 'demand')).toMatchObject({ value: 50, required: G.spawnMinDemand });
    expect(check(growthReport(state, 3, 6), 'desirability')).toMatchObject({ value: 60, required: BALANCE.zoneGrowth.minDesirability });
    setDesirability(state, 40, 3, 6);
    expect(lines(growthReport(state, 3, 6))).toEqual(['road: ✓', 'power: ✓', 'demand: ✓', 'desirability: ✗ low_desirability']);
    // Demand exactly at the bound is not above it; off the network there is no power.
    zoneRect(state, 'C', 4, 20);
    setDesirability(state, 60, 4, 20);
    expect(lines(growthReport(state, 4, 20))).toEqual(['road: ✗ no_road_access', 'power: ✗ no_power', 'demand: ✗ zone_demand_negative', 'desirability: ✓']);

    const none = { next: null, checks: [], troubleLimit: null };
    expect(growthReport(state, 3, HIGHWAY_ROW)).toEqual({ status: [{ code: 'on_road' }], ...none });
    expect(growthReport(state, 12, 12)).toEqual({ status: [{ code: 'no_zone' }], ...none });
    expect(growthReport(state, 28, 5)).toEqual({ status: [], ...none }); // the power plant
    lot(state, 6, 6, { state: 'construction', readyAt: 10 });
    lot(state, 7, 6, { level: 3, w: 2, h: 2 });
    wire(state);
    expect(growthReport(state, 6, 6)).toMatchObject({ next: null, checks: [] });
    expect(growthReport(state, 8, 7)).toEqual({ status: [{ code: 'max_level', stage: 'big' }], ...none });
  });

  it('agrees with the rules the simulation runs, in random towns', () => {
    // canSpawn, canUpgrade and the merge check decide; the report may only add what the density hides.
    const raw = (code: string): string => (code === 'road_not_connected' ? 'no_road_access' : code);
    for (let seed = 1; seed <= 25; seed++) {
      const rng = seedRng(seed);
      const state = blankGame();
      state.tick = nextInt(rng, 30 * DAYS);
      roadColumn(state, 10, HIGHWAY_ROW + 1, 4 + nextInt(rng, 26));
      if (nextFloat(rng) < 0.6) place(state, 'coal_plant', 28, 5);
      if (nextFloat(rng) < 0.5) place(state, 'water_pump', 27, 5);
      pinDemand(state, { R: nextInt(rng, 140) - 70, C: nextInt(rng, 140) - 70, I: nextInt(rng, 140) - 70 });
      for (let k = 0; k < 40; k++) {
        const x = 2 + nextInt(rng, 26);
        const y = 5 + nextInt(rng, 25);
        if (x === 10 || state.world.building[idx(state.world, x, y)] !== 0) continue;
        const kind = ZONE_KEYS[nextInt(rng, 3)]!;
        const density = ZONE_DENSITIES[nextInt(rng, 3)]!;
        if (nextFloat(rng) < 0.25) zoneRect(state, kind, x, y, 1, 1, density);
        else lot(state, x, y, { kind, density, level: (1 + nextInt(rng, 3)) as 1 | 2 | 3, bornAt: state.tick - nextInt(rng, 20 * DAYS) });
        setDesirability(state, nextInt(rng, 101), x, y);
      }
      wire(state);
      for (let y = 5; y < 30; y++) {
        for (let x = 2; x < 28; x++) {
          const report = growthReport(state, x, y);
          const unmet = report.checks.filter((c) => c.blocker);
          // Every line names a condition of the step, in the fixed order, its reason belonging to it.
          expect(report.checks.map((c) => c.code)).toEqual(GROWTH_CHECKS.filter((g) => report.checks.some((c) => c.code === g)));
          const b = getBuildingAt(state, x, y);
          const i = idx(state.world, x, y);
          if (!b) {
            if (report.next !== 'lot') continue;
            expect(unmet.map((c) => raw(c.blocker!.code))).toEqual(canSpawn(state, i).map((x) => x.code));
          } else if (isZoneBuilding(b) && b.x === x && b.y === y && b.state === 'active' && b.w === 1 && b.level < 3) {
            const rule = canUpgrade(state, b).map((x) => x.code);
            const density = check(report, 'density');
            if (density.blocker) expect(rule).toEqual(['density_limit']);
            else expect(new Set(unmet.map((c) => raw(c.blocker!.code)))).toEqual(new Set(rule));
          } else if (isZoneBuilding(b) && b.x === x && b.y === y && b.state === 'active' && b.w === 1) {
            expect(unmet.length === 0).toBe(findMergeSquare(state, b) !== null);
          }
          expect(growthChance(state, x, y) === null).toBe(getDevelopmentBlockers(state, x, y).length > 0 || report.next === null);
        }
      }
    }
  });
});

describe('desirabilityDrags', () => {
  it('lists only what pulls the tile down, worst first', () => {
    const state = blankGame();
    expect(desirabilityDrags(state, 3, 6)).toEqual([]);
    // Next to the highway: noise only.
    expect(desirabilityDrags(state, 3, HIGHWAY_ROW + 1)).toEqual([{ term: 'noise', value: -BALANCE.desirability.range.R.noise }]);
    expect(desirabilityDrags(state, -1, 0)).toEqual([]);
    // A coal plant beside it: air first.
    place(state, 'coal_plant', 6, HIGHWAY_ROW + 1);
    expect(desirabilityDrags(state, 3, HIGHWAY_ROW + 1).map((d) => d.term)).toEqual(['air', 'noise']);
  });
});
