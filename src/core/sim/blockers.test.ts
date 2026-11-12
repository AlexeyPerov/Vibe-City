import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { HIGHWAY_ROW, run } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { DensityCode, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { desirabilityDrags, getDevelopmentBlockers, growthChance, unconnectedRoadNear } from './blockers.ts';
import { recomputeFields } from './fields.ts';
import { blankGame, lot, pinDemand, place, roadColumn, setDesirability, zoneRect } from './growth-fixtures.ts';
import { spawnChance, upgradeChance } from './growth-rules.ts';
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
  place(state, 'power_plant', 28, 5);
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
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(spawnChance(state, 'R', world.desirability[idx(world, 3, 6)] ?? 0));

    zoneRect(state, 'R', 3, 20);
    expect(getDevelopmentBlockers(state, 3, 20)).toEqual([{ code: 'no_road_access' }]);
    expect(growthChance(state, 3, 20)).toBeNull();

    zoneRect(state, 'C', 5, 6);
    expect(getDevelopmentBlockers(state, 5, 6)).toEqual([{ code: 'zone_demand_negative', value: low, required: G.spawnMinDemand }]);
  });

  it('a road in reach that does not lead to the highway is "not connected", not "no road"', () => {
    const state = blankGame();
    pinDemand(state, { R: 50 });
    looseRoad(state, 20, 22, 20);
    zoneRect(state, 'R', 21, 23); // 3 tiles from the loose road
    zoneRect(state, 'R', 21, 24); // 4 tiles: out of reach
    expect(getDevelopmentBlockers(state, 21, 23)).toEqual([{ code: 'road_not_connected' }]);
    expect(getDevelopmentBlockers(state, 21, 24)).toEqual([{ code: 'no_road_access' }]);
    expect(unconnectedRoadNear(state.world, { x: 21, y: 23, w: 1, h: 1 })).toBe(true);
    // Connect it: the lot develops.
    roadColumn(state, 20, HIGHWAY_ROW + 1, 19);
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
    lot(state, 4, 20, { kind: 'C', state: 'abandoned' });
    lot(state, 5, 6, { level: 3, w: 2, h: 2 });
    recomputeUtilities(state);
    const clear = G.abandonedSelfClear.demandAbove;
    expect(getDevelopmentBlockers(state, 2, 6)).toEqual([{ code: 'under_construction', value: 12 }]);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'abandoned', value: 50, required: clear }]);
    expect(getDevelopmentBlockers(state, 4, 20)).toEqual([
      { code: 'abandoned', value: 5, required: clear },
      { code: 'no_road_access', stage: 1 },
    ]);
    expect(getDevelopmentBlockers(state, 6, 7)).toEqual([{ code: 'max_level', stage: 'big' }]);
    expect(growthChance(state, 6, 7)).toBeNull();
    expect(getDevelopmentBlockers(state, 28, 5)).toEqual([]);
    expect(growthChance(state, 28, 5)).toBeNull();
  });

  it('stage 1 → 2: demand, age (months left), desirability with the numbers, power', () => {
    const state = blankGame();
    state.tick = 4 * DAYS + 10;
    lot(state, 3, 6);
    setDesirability(state, 32, 3, 6);
    const weak = G.upgradeMinDemand - 1;
    pinDemand(state, { R: weak });
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'low_demand', value: weak, required: G.upgradeMinDemand, stage: 2 },
      { code: 'too_young', value: 4, required: G.minAgeMonths[2], daysLeft: G.minAgeMonths[2] * DAYS - (4 * DAYS + 10), stage: 2 },
      { code: 'low_desirability', value: 32, required: G.levelThreshold.R[2], stage: 2 },
      { code: 'no_power', stage: 2 },
    ]);

    place(state, 'power_plant', 24, 5);
    pinDemand(state, { R: 60 });
    setDesirability(state, G.levelThreshold.R[2], 3, 6);
    state.tick = G.minAgeMonths[2] * DAYS;
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(upgradeChance(state, 'R'));

    // A plant that has nothing to spare for the extra consumption: a shortage with the numbers.
    const extra = B.power.R[2];
    state.stats.powerDemand = state.stats.powerSupply - (extra - 1);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'power_shortage', value: extra - 1, required: extra, stage: 2 }]);
  });

  it('stage 2 → 3 waits for water; a pump short of capacity is a water shortage', () => {
    const state = blankGame();
    place(state, 'power_plant', 24, 5);
    lot(state, 3, 6, { level: 2 });
    recomputeUtilities(state);
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[3] * DAYS;
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_water', stage: 3 }]);
    place(state, 'water_pump', 22, 5);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    state.stats.waterDemand = state.stats.waterSupply;
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'water_shortage', value: 0, required: B.water.R[3], stage: 3 }]);
  });

  it('a building failing its own stage is declining: those reasons come first and are not repeated', () => {
    const state = blankGame();
    state.tick = 24 * DAYS;
    lot(state, 3, 6, { level: 2 }); // stage 2 without any power plant
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'no_power', stage: 2, decline: true },
      { code: 'no_water', stage: 3 },
    ]);

    // Off the road network altogether (the road nearby is cut off): the decline names that.
    lot(state, 21, 22);
    looseRoad(state, 20, 22, 20);
    expect(getDevelopmentBlockers(state, 21, 22)[0]).toEqual({ code: 'road_not_connected', stage: 1, decline: true });

    // Demand so low that buildings are abandoned: a decline, not a mere "low demand".
    pinDemand(state, { R: -50 });
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([
      { code: 'no_power', stage: 2, decline: true },
      { code: 'zone_demand_negative', value: -50, required: G.abandon.demandBelow, stage: 2, decline: true },
      { code: 'no_water', stage: 3 },
    ]);
  });

  it('stage 3 merges into a 2×2: partners first, then the closest square’s reasons', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { level: 3 });
    setDesirability(state, 90, 3, 6);
    recomputeUtilities(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'no_merge_partners', stage: 'big' }]);

    for (const [x, y] of [[4, 6], [3, 7], [4, 7]] as const) lot(state, x, y, { level: 3 });
    setDesirability(state, 90, 3, 6, 2, 2);
    recomputeUtilities(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBe(G.merge.base);
    pinDemand(state, { R: G.merge.minDemand - 1 });
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([
      { code: 'low_demand', value: G.merge.minDemand - 1, required: G.merge.minDemand, stage: 'big' },
    ]);
  });
});

describe('density limit in the inspector (P2-01)', () => {
  it('is the one reason of the next stage; the chance is gone', () => {
    const state = servedTown();
    state.tick = 2 * 12 * DAYS;
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { density: 'low' });
    lot(state, 4, 6, { density: 'medium', level: 2 });
    lot(state, 5, 6, { density: 'medium' });
    setDesirability(state, 90, 3, 6, 3, 1);
    recomputeUtilities(state);
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([{ code: 'density_limit', value: DensityCode.low, required: DensityCode.medium, stage: 2 }]);
    expect(growthChance(state, 3, 6)).toBeNull();
    expect(getDevelopmentBlockers(state, 4, 6)).toEqual([{ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high, stage: 3 }]);
    expect(getDevelopmentBlockers(state, 5, 6)).toEqual([]);
    expect(growthChance(state, 5, 6)).toBe(upgradeChance(state, 'R'));
  });

  it('stage 3 below high cannot merge even without partners; a mixed square names density, not partners', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { level: 3, density: 'medium' }); // downzoned after it grew
    setDesirability(state, 90, 3, 6, 2, 2);
    recomputeUtilities(state);
    const big = { code: 'density_limit', value: DensityCode.medium, required: DensityCode.high, stage: 'big' };
    expect(getDevelopmentBlockers(state, 3, 6)).toEqual([big]);

    for (const [x, y] of [[4, 6], [3, 7], [4, 7]] as const) lot(state, x, y, { level: 3 });
    recomputeUtilities(state);
    // (4, 7) is high, but every square around it holding four partners includes the medium lot.
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([big]);
    setZone(state.world, idx(state.world, 3, 6), ZoneType.R, 'high');
    expect(getDevelopmentBlockers(state, 4, 7)).toEqual([]);
  });

  it('a building above its density keeps its decline reasons first', () => {
    const state = servedTown();
    state.tick = 2 * 12 * DAYS;
    pinDemand(state, { R: 100 });
    lot(state, 3, 20, { level: 2, density: 'low' }); // no road: fails its own stage
    expect(codes(state, 3, 20)).toEqual(['no_road_access', 'no_power', 'density_limit']);
  });
});

describe('merge reasons', () => {
  it('come from the square closest to qualifying, not the first one tried', () => {
    const state = servedTown();
    pinDemand(state, { R: 100 });
    for (const [x, y] of [[3, 6], [4, 6], [5, 6], [3, 7], [4, 7], [5, 7]] as const) lot(state, x, y, { level: 3 });
    recomputeUtilities(state);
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
    expect(lotReasons).toEqual([{ code: 'zone_demand_negative', value: G.spawnMinDemand - 2, required: G.spawnMinDemand, noPower: true }]);
    expect(getDevelopmentBlockers(state, 4, 6).every((b) => !b.noPower)).toBe(true);
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')).toMatchObject({ noPower: true });

    // A small town is not held back by the cap yet; a working plant lifts it.
    state.stats.population = BALANCE.demand.noPowerCap.from;
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
    state.stats.population = 1200;
    place(state, 'power_plant', 24, 5);
    expect(state.stats.powerSupply).toBeGreaterThan(0);
    expect(getDevelopmentBlockers(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
  });
});

describe('the five situations of the acceptance criteria', () => {
  /** Town by the highway: a street at x = 10 going south, a plant and a pump on it, demand for all zones. */
  function town(): GameState {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 30);
    place(state, 'power_plant', 28, 5);
    place(state, 'water_pump', 27, 5);
    pinDemand(state, { R: 60, C: 40, I: 40 });
    state.tick = 24 * DAYS;
    return state;
  }

  it('no road, road not connected, no power, pollution, negative demand', () => {
    const state = town();
    // 1. No road: a zone far from every road.
    zoneRect(state, 'R', 24, 24);
    expect(codes(state, 24, 24)).toEqual(['no_road_access']);

    // 2. A road that does not reach the highway.
    looseRoad(state, 20, 23, 28);
    zoneRect(state, 'R', 21, 29);
    expect(codes(state, 21, 29)).toEqual(['road_not_connected']);

    // 3. No power: the plant is bulldozed, a stage-1 house by the street cannot grow.
    lot(state, 11, 20);
    setDesirability(state, 70, 11, 20);
    recomputeUtilities(state);
    expect(codes(state, 11, 20)).toEqual([]);
    run(state, { type: 'bulldoze', rect: { x: 28, y: 5, w: 1, h: 1 } });
    expect(codes(state, 11, 20)).toEqual(['no_power']);

    // 4. Pollution: industry next to homes drags their desirability below the stage-2 threshold.
    place(state, 'power_plant', 28, 5);
    lot(state, 11, 12);
    for (const y of [11, 12, 13]) lot(state, 12, y, { kind: 'I', level: 3 });
    lot(state, 13, 12, { kind: 'I', level: 3 });
    recomputeUtilities(state);
    recomputeFields(state);
    const house = getDevelopmentBlockers(state, 11, 12);
    expect(house).toEqual([
      { code: 'low_desirability', value: state.world.desirability[idx(state.world, 11, 12)], required: G.levelThreshold.R[2], stage: 2 },
    ]);
    const drags = desirabilityDrags(state, 11, 12);
    expect(drags[0]?.term).toBe('pollution');
    expect(drags[0]!.value).toBeLessThan(-20);

    // 5. Negative demand: shops nobody needs.
    const glut = G.spawnMinDemand - 10;
    pinDemand(state, { C: glut });
    zoneRect(state, 'C', 9, 25);
    expect(getDevelopmentBlockers(state, 9, 25)).toEqual([{ code: 'zone_demand_negative', value: glut, required: G.spawnMinDemand }]);
  });
});

describe('desirabilityDrags', () => {
  it('lists only what pulls the tile down, worst first', () => {
    const state = blankGame();
    expect(desirabilityDrags(state, 3, 6)).toEqual([]);
    // Next to the highway: noise only.
    expect(desirabilityDrags(state, 3, HIGHWAY_ROW + 1)).toEqual([{ term: 'highwayNoise', value: BALANCE.desirability.weights.R.highwayNoise }]);
    expect(desirabilityDrags(state, -1, 0)).toEqual([]);
  });
});
