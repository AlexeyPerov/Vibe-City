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
  type Blocker,
  type GrowthCheck,
  type GrowthReport,
} from './blockers.ts';
import { recomputeFields } from './fields.ts';
import { blankGame, lot, openStages, pinDemand, place, roadColumn, setDesirability, zoneRect } from './growth-fixtures.ts';
import { canSpawn, canUpgrade, isZoneBuilding, planSpawn, planUpgrade, spawnChance, upgradeChance } from './growth-rules.ts';
import { gridAt } from './power-grid.ts';
import { stageUse, topStage } from './stages.ts';
import { recomputeUtilities } from './utilities.ts';

const G = BALANCE.growth;
const DAYS = BALANCE.time.daysPerMonth;
const MIN = BALANCE.zoneGrowth.minDesirability;

const codes = (state: GameState, x: number, y: number): string[] => getDevelopmentBlockers(state, x, y).map((b) => b.code);
/** The blockers without their network diagnosis (P4-07, checked in network-diagnosis.test.ts). */
const blockersOf = (state: GameState, x: number, y: number): Omit<Blocker, 'network'>[] =>
  getDevelopmentBlockers(state, x, y).map(({ network: _network, ...b }) => b);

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
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_zone' }]);
    expect(blockersOf(state, 3, HIGHWAY_ROW)).toEqual([{ code: 'on_road' }]);
    expect(blockersOf(state, -1, 6)).toEqual([]);

    zoneRect(state, 'R', 3, 6);
    // No building without power (proto-3 §7); and no lot (P5-02): the tile alone does not reach the road.
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_power' }, { code: 'no_lot' }]);
    zoneRect(state, 'R', 3, 5); // a 1×2 lot facing the highway
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_power' }]);
    place(state, 'wind_turbine', 24, 5);
    wire(state); // P4-01: a line from the turbine to the lot
    expect(blockersOf(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(spawnChance(state, planSpawn(state, idx(world, 3, 6)).candidates, world.desirability[idx(world, 3, 6)] ?? 0));
    // Nor below desirability 50.
    setDesirability(state, 49, 3, 6);
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'low_desirability', value: 49, required: BALANCE.zoneGrowth.minDesirability }]);
    setDesirability(state, 60, 3, 6);

    zoneRect(state, 'R', 3, 20);
    expect(blockersOf(state, 3, 20)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }, { code: 'no_lot' }]);
    expect(growthChance(state, 3, 20)).toBeNull();

    zoneRect(state, 'C', 5, 5, 1, 2);
    // P5-03: no type of the zone wants to come — the highest of them shown, ±1 000.
    expect(blockersOf(state, 5, 6)).toEqual([{ code: 'zone_demand_negative', value: low * 10, required: 0 }]);
  });

  it('a road in reach that does not lead to the highway is "not connected", not "no road"', () => {
    const state = blankGame();
    place(state, 'wind_turbine', 24, 5);
    pinDemand(state, { R: 50 });
    looseRoad(state, 20, 22, 20);
    zoneRect(state, 'R', 21, 21, 1, 3); // a 1×3 lot facing the loose road: its last tile 3 tiles from it
    zoneRect(state, 'R', 21, 24); // 4 tiles: out of reach, and no lot reaches the road
    // Off the network a lot has no power either.
    expect(blockersOf(state, 21, 23)).toEqual([{ code: 'road_not_connected' }, { code: 'no_power' }]);
    expect(blockersOf(state, 21, 24)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }, { code: 'no_lot' }]);
    expect(unconnectedRoadNear(state.world, { x: 21, y: 23, w: 1, h: 1 })).toBe(true);
    // Connect it: the lot develops.
    roadColumn(state, 20, HIGHWAY_ROW + 1, 19);
    wire(state);
    expect(blockersOf(state, 21, 23)).toEqual([]);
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
    lot(state, 5, 6, { stage: topStage('R') as 8, w: 2, h: 2 });
    wire(state);
    lot(state, 4, 20, { kind: 'C', state: 'abandoned' }); // after the wiring: its own grid, without a plant
    recomputeUtilities(state);
    // P5-03: the demand of its own type; occupants of that type come back while it is positive.
    expect(blockersOf(state, 2, 6)).toEqual([{ code: 'under_construction', value: 12 }]);
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'abandoned', value: 500, required: 0 }]);
    expect(blockersOf(state, 4, 20)).toEqual([
      { code: 'abandoned', value: 50, required: 0 },
      { code: 'no_road_access', stage: 1 },
      { code: 'no_power', stage: 1 },
    ]);
    expect(blockersOf(state, 6, 7)).toEqual([{ code: 'max_level', stage: topStage('R') }]);
    expect(growthChance(state, 6, 7)).toBeNull();
    expect(blockersOf(state, 28, 5)).toEqual([]);
    expect(growthChance(state, 28, 5)).toBeNull();
  });

  it('stage 3 → 4: demand of its type, desirability and the stage of its type with the numbers, water (P5-03)', () => {
    const state = blankGame();
    state.tick = 4 * DAYS + 10;
    place(state, 'coal_plant', 24, 5);
    // A stage-3 house on a 2×2 lot facing the highway: stage 4 takes a 2×2, so the lot is met (P5-02).
    zoneRect(state, 'R', 3, 5, 2, 2);
    lot(state, 3, 5, { stage: 3, w: 2, h: 2 });
    wire(state);
    setDesirability(state, 32, 3, 5);
    const weak = G.upgradeMinDemand - 1;
    pinDemand(state, { R: weak });
    // In the checklist's order: water (R2 from stage 4, X38), then demand, desirability and the stage of its type.
    expect(blockersOf(state, 3, 5)).toEqual([
      { code: 'no_water', stage: 4 },
      { code: 'low_demand', value: weak * 10, required: G.upgradeMinDemand * 10, stage: 4 },
      { code: 'low_desirability', value: 32, required: MIN, stage: 4 },
      { code: 'stage_threshold', value: 0, required: 1114, stage: 4 },
    ]);
    // A threshold met, the share of the stage among the type's buildings (AP-48): a lone building is below any.
    state.stats.typePopulation.R2 = 1114;
    expect(blockersOf(state, 3, 5).map((b) => b.code)).not.toContain('stage_threshold');

    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    pinDemand(state, { R: 60 });
    setDesirability(state, MIN, 3, 5);
    expect(blockersOf(state, 3, 5)).toEqual([]);
    expect(growthChance(state, 3, 5)).toBeCloseTo(upgradeChance(state, planUpgrade(state, getBuildingAt(state, 3, 5)!).candidates));
  });

  // P5-02 (reported): `upgradeBlocks` no longer runs `checkCapacity` — `planUpgrade` does, after the lot — so the
  // inspector misses the spare-capacity shortage the simulation stops at (proto-2…4 named it; P2-D51: the checklist
  // agrees with `canUpgrade`). These two fail until `upgradeChecks` (blockers.ts) prices the next stage's lot again.
  it('a plant with nothing to spare for the extra consumption of stage 4: a power shortage with the numbers, as the rule says', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 3, 5, 2, 2);
    const house = lot(state, 3, 5, { stage: 3, w: 2, h: 2 });
    wire(state);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    setDesirability(state, MIN, 3, 5);
    pinDemand(state, { R: 60 });
    expect(blockersOf(state, 3, 5)).toEqual([]);
    const extra = stageUse({ ...house, stage: 4 }, 'power') - stageUse(house, 'power');
    expect(extra).toBeGreaterThan(0);
    const grid = state.stats.powerGrids[gridAt(state, idx(state.world, 3, 5)) - 1]!; // P4-01: the house's grid
    grid.demand = grid.supply - (extra - 1);
    const shortage = { code: 'power_shortage', value: extra - 1, required: extra };
    expect(canUpgrade(state, house)).toEqual([shortage]);
    expect(blockersOf(state, 3, 5)).toEqual([{ ...shortage, stage: 4 }]);
    expect(growthChance(state, 3, 5)).toBeNull();
  });

  it('stage 1 → 2 needs no water (R2 is dry through stage 3): demand, desirability and the stage of its type only', () => {
    const state = blankGame();
    state.tick = 2 * DAYS;
    place(state, 'coal_plant', 24, 5);
    lot(state, 3, 6);
    wire(state);
    setDesirability(state, 32, 3, 6);
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    expect(blockersOf(state, 3, 6).map((b) => [b.code, b.stage])).toEqual([
      ['low_demand', 2],
      ['low_desirability', 2],
      ['stage_threshold', 2],
    ]);
  });

  it('stage 4 → 5: a stage 4 without water is declining; a pump short of capacity is a water shortage', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    // A 2×3 lot is a size of stage 5: it grows in place.
    zoneRect(state, 'R', 3, 5, 2, 3);
    lot(state, 3, 5, { stage: 4, w: 2, h: 3 });
    wire(state);
    setDesirability(state, 80, 3, 5);
    pinDemand(state, { R: 60 });
    openStages(state);
    expect(blockersOf(state, 3, 5)).toEqual([{ code: 'no_water', stage: 4, decline: true }, { code: 'no_water', stage: 5 }]);
    expect(growthReport(state, 3, 5).troubleLimit).toBe(BALANCE.zoneGrowth.troubleMonths.resource);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    expect(blockersOf(state, 3, 5)).toEqual([]);
    expect(growthReport(state, 3, 5).troubleLimit).toBeNull();
  });

  it('a pump short of capacity for stage 5 is a water shortage, as the rule says (fails: see above)', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 3, 5, 2, 3);
    const house = lot(state, 3, 5, { stage: 4, w: 2, h: 3 });
    wire(state);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    setDesirability(state, 80, 3, 5);
    pinDemand(state, { R: 60 });
    expect(blockersOf(state, 3, 5)).toEqual([]);
    // P4-02: spare water is the network's.
    for (const g of state.stats.waterGrids) g.demand = g.supply;
    // The extra of stage 5 over stage 4 (stage 4 already draws water).
    const extra = stageUse({ ...house, stage: 5 }, 'water') - stageUse(house, 'water');
    expect(stageUse(house, 'water')).toBeGreaterThan(0);
    const shortage = { code: 'water_shortage', value: 0, required: extra };
    expect(canUpgrade(state, house)).toEqual([shortage]);
    expect(blockersOf(state, 3, 5)).toEqual([{ ...shortage, stage: 5 }]);
  });

  it('a building failing its own stage is declining: those reasons come first, then the checklist of the next stage', () => {
    const state = blankGame();
    state.tick = 24 * DAYS;
    openStages(state);
    // Stage 4 (it needs water) on a 2×3 lot, a size of stage 5, without any power plant.
    zoneRect(state, 'R', 3, 5, 2, 3);
    lot(state, 3, 5, { stage: 4, w: 2, h: 3 });
    setDesirability(state, 80, 3, 5);
    pinDemand(state, { R: 60 });
    // Stage 5 needs power and water too: the checklist says so again for its stage.
    expect(blockersOf(state, 3, 5)).toEqual([
      { code: 'no_power', stage: 4, decline: true },
      { code: 'no_water', stage: 4, decline: true },
      { code: 'no_power', stage: 5 },
      { code: 'no_water', stage: 5 },
    ]);
    expect(growthReport(state, 3, 5).troubleLimit).toBe(6);

    // Off the road network altogether (the road nearby is cut off): the decline names that, two months.
    lot(state, 21, 22);
    looseRoad(state, 20, 22, 20);
    expect(blockersOf(state, 21, 22)[0]).toEqual({ code: 'road_not_connected', stage: 1, decline: true });
    expect(growthReport(state, 21, 22).troubleLimit).toBe(2);

    // Demand so low that buildings are abandoned: a decline, not a mere "low demand".
    pinDemand(state, { R: -50 });
    expect(blockersOf(state, 3, 5)).toEqual([
      { code: 'no_power', stage: 4, decline: true },
      { code: 'no_water', stage: 4, decline: true },
      { code: 'zone_demand_negative', value: -500, required: G.abandon.demandBelow * 10, stage: 4, decline: true },
      { code: 'no_power', stage: 5 },
      { code: 'no_water', stage: 5 },
      { code: 'low_demand', value: -500, required: G.upgradeMinDemand * 10, stage: 5 },
    ]);
  });

  it('a building that outgrows its lot needs a larger one (P5-02): none until its zone makes room, a peer is no room', () => {
    const state = servedTown();
    openStages(state);
    pinDemand(state, { R: 100 });
    lot(state, 3, 6, { stage: 3 }); // a 1×1 stage 3 off the road front: stage 4 takes a 2×3 or a 2×2
    setDesirability(state, 90, 3, 6);
    wire(state);
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_lot', stage: 4 }]);
    expect(growthChance(state, 3, 6)).toBeNull();

    // Zoned up to the highway: a 2×2 of free tiles around it faces the road.
    zoneRect(state, 'R', 3, 5, 2, 1);
    zoneRect(state, 'R', 4, 6);
    expect(blockersOf(state, 3, 6)).toEqual([]);
    expect(growthChance(state, 3, 6)).toBeCloseTo(upgradeChance(state, planUpgrade(state, getBuildingAt(state, 3, 6)!).candidates));
    // A neighbour already at stage 4 is not absorbed: no lot again; a lower one would be — here a poorer type (R§), which
    // R§§ displaces (P5-03).
    const peer = lot(state, 4, 5, { stage: 4, developer: 'R1' });
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_lot', stage: 4 }]);
    peer.stage = 2;
    expect(blockersOf(state, 3, 6)).toEqual([]);
    // A richer neighbour (R§§§) is never taken by R§§, whatever its stage.
    peer.developer = 'R3';
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'no_lot', stage: 4 }]);
  });

  it('a larger lot needs every tile at a density that allows the stage: a low column beside a 1×3 is no lot of stage 4', () => {
    const state = servedTown();
    openStages(state);
    pinDemand(state, { R: 100 });
    // A stage-3 1×3 on high density facing the highway; stage 4 takes a 2×3 or a 2×2 — neither is its own 1×3.
    zoneRect(state, 'R', 3, 5, 1, 3);
    zoneRect(state, 'R', 4, 5, 1, 3, 'low');
    lot(state, 3, 5, { stage: 3, w: 1, h: 3 });
    setDesirability(state, 90, 3, 5);
    wire(state);
    // The low column allows stage 3 at most: no lot of stage 4 (the west of it is not zoned).
    expect(blockersOf(state, 3, 5)).toEqual([{ code: 'no_lot', stage: 4 }]);
    zoneRect(state, 'R', 4, 5, 1, 3, 'high');
    expect(blockersOf(state, 3, 5)).toEqual([]);
  });
});

describe('density limit in the inspector (P2-01, P2-D51)', () => {
  it('is a reason of the next stage like any other; the chance is gone', () => {
    const state = servedTown();
    openStages(state); // every stage open by population
    pinDemand(state, { R: 100 });
    // P5-02 bands: low up to stage 3, medium up to 6.
    lot(state, 3, 6, { density: 'low', stage: 3 });
    lot(state, 4, 6, { density: 'medium', stage: 6 });
    lot(state, 5, 6, { density: 'medium' });
    setDesirability(state, 90, 3, 6, 3, 1);
    wire(state);
    expect(blockersOf(state, 3, 6)).toEqual([{ code: 'density_limit', value: DensityCode.low, required: DensityCode.medium, stage: 4 }]);
    expect(growthChance(state, 3, 6)).toBeNull();
    expect(blockersOf(state, 4, 6)).toEqual([{ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high, stage: 7 }]);
    expect(blockersOf(state, 5, 6)).toEqual([]);
    expect(growthChance(state, 5, 6)).toBe(upgradeChance(state, planUpgrade(state, getBuildingAt(state, 5, 6)!).candidates));
  });

  it('a building above its density keeps its decline reasons first, then every unmet condition of the next stage', () => {
    const state = servedTown();
    openStages(state);
    pinDemand(state, { R: 100 });
    lot(state, 3, 20, { stage: 4, density: 'low' }); // above low's band (up to 3); no road: fails its own stage
    expect(codes(state, 3, 20)).toEqual([
      'no_road_access', 'no_power', 'no_water', // its own stage (declining)
      'no_road_access', 'no_power', 'no_water', 'density_limit', // stage 5 (desirability 58 of bare land is enough)
    ]);
    expect(state.world.desirability[idx(state.world, 3, 20)]).toBeGreaterThanOrEqual(MIN);
  });
});

describe('housing demand in a town without power (D-43)', () => {
  it('is tagged noPower while the cap is in force, and only for homes', () => {
    const state = blankGame();
    zoneRect(state, 'R', 3, 5, 1, 2); // lots of 1×2 facing the highway (P5-02)
    zoneRect(state, 'C', 4, 5, 1, 2);
    lot(state, 5, 6, { stage: 1, bornAt: -12 * DAYS });
    setDesirability(state, 80, 3, 6, 3, 1);
    pinDemand(state, { R: G.spawnMinDemand - 2, C: G.spawnMinDemand - 2 });
    state.stats.population = 1200; // above noPowerCap.from: the cap is what keeps R down
    const lotReasons = blockersOf(state, 3, 6);
    expect(lotReasons).toEqual([
      { code: 'no_power' },
      { code: 'zone_demand_negative', value: (G.spawnMinDemand - 2) * 10, required: 0, noPower: true },
    ]);
    expect(blockersOf(state, 4, 6).every((b) => !b.noPower)).toBe(true);
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    expect(blockersOf(state, 5, 6).find((b) => b.code === 'low_demand')).toMatchObject({ noPower: true });

    // A small town is not held back by the cap yet; a working plant lifts it.
    state.stats.population = BALANCE.demand.noPowerCap.from;
    expect(blockersOf(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
    state.stats.population = 1200;
    place(state, 'coal_plant', 24, 5);
    expect(state.stats.powerSupply).toBeGreaterThan(0);
    expect(blockersOf(state, 5, 6).find((b) => b.code === 'low_demand')?.noPower).toBeUndefined();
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
    openStages(state);
    return state;
  }

  it('no road, road not connected, no power, pollution, negative demand', () => {
    const state = town();
    // 1. No road: a zone far from every road.
    zoneRect(state, 'R', 24, 24);
    expect(codes(state, 24, 24)).toEqual(['no_road_access', 'no_power', 'no_lot']);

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
    // Stage 2 needs no water (R2 dry through stage 3, X38): power only, for its stage and the next.
    expect(codes(state, 11, 20)).toEqual(['no_power', 'no_power']);

    // 4. Pollution: a coal plant next to homes drags their desirability below the stage-2 threshold.
    place(state, 'coal_plant', 28, 5);
    lot(state, 11, 12);
    place(state, 'coal_plant', 12, 10); // tiles 12..15, 10..13: next to the house
    wire(state);
    recomputeFields(state);
    const house = getDevelopmentBlockers(state, 11, 12);
    const d = state.world.desirability[idx(state.world, 11, 12)]!;
    // So low it is under 30 % full (P5-03, AP-55): it empties once no longer new — a decline before the next stage.
    expect(house).toEqual([
      { code: 'too_empty', value: d, required: 24, stage: 1, decline: true },
      { code: 'low_desirability', value: d, required: MIN, stage: 2 },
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
    expect(blockersOf(state, 9, 25)).toEqual([{ code: 'zone_demand_negative', value: glut * 10, required: 0 }]);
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
  it('a low-density stage-3 house in a town without water: water and density both unmet, water first', () => {
    // The UX review: the inspector named only the density, and the player paid for a denser zone to find the
    // houses still not growing — the next stage needs water as well (P5-02: R2 from stage 4; low allows up to 3).
    const state = blankGame();
    openStages(state, 2000);
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 3, 5, 2, 2, 'low');
    lot(state, 3, 5, { stage: 3, w: 2, h: 2, density: 'low' });
    wire(state);
    const desirable = MIN + 1;
    setDesirability(state, desirable, 3, 5);
    pinDemand(state, { R: 45 });
    const report = growthReport(state, 3, 5);
    expect(report.status).toEqual([]);
    expect(report.next).toBe(4);
    // The lot is checked once the density allows the stage (the simulation stops at the density).
    expect(lines(report)).toEqual([
      'road: ✓', 'power: ✓', 'water: ✗ no_water', 'density: ✗ density_limit', 'slope: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓', 'stage: ✓',
    ]);
    expect(check(report, 'density')).toEqual({
      code: 'density',
      value: DensityCode.low,
      required: DensityCode.medium,
      blocker: { code: 'density_limit', value: DensityCode.low, required: DensityCode.medium, stage: 4 },
    });
    // Met conditions carry their numbers too: slope, demand of its type, desirability, the population of its type against
    // the stage's threshold (P5-03).
    expect(check(report, 'slope')).toMatchObject({ value: 0, required: BALANCE.terrain.slope.lotStageFrom, blocker: null });
    expect(check(report, 'demand')).toMatchObject({ value: 450, required: G.upgradeMinDemand * 10, blocker: null });
    expect(check(report, 'desirability')).toMatchObject({ value: desirable, required: MIN, blocker: null });
    expect(check(report, 'stage')).toMatchObject({ value: 2000, required: 1114, blocker: null });
    expect(growthChance(state, 3, 5)).toBeNull();

    // A pump ticks water off; the density is what is left — and the simulation's one reason.
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    expect(lines(growthReport(state, 3, 5))).toEqual([
      'road: ✓', 'power: ✓', 'water: ✓', 'density: ✗ density_limit', 'slope: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓', 'stage: ✓',
    ]);
    expect(canUpgrade(state, getBuildingAt(state, 3, 5)!).map((b) => b.code)).toEqual(['density_limit']);
    // Medium density: all met, only chance stands before stage 4.
    zoneRect(state, 'R', 3, 5, 2, 2, 'medium');
    const ready = growthReport(state, 3, 5);
    expect(ready.checks.every((c) => c.blocker === null)).toBe(true);
    expect(check(ready, 'density')).toMatchObject({ value: DensityCode.medium, required: DensityCode.medium });
    expect(growthChance(state, 3, 5)).toBeCloseTo(upgradeChance(state, planUpgrade(state, getBuildingAt(state, 3, 5)!).candidates));
  });

  it('stage 4 adds water; a building that outgrows its lot lists the lot', () => {
    const state = servedTown();
    openStages(state);
    pinDemand(state, { R: 100 });
    // Twenty stage-1 homes of the type elsewhere: the stage shares (AP-48) leave room for the steps here.
    for (let k = 0; k < 20; k++) lot(state, 2 + k, 22);
    // Stage 2 on a 1×2 by the highway (a size of stage 3: in place); stage 3 on a 2×2 (a size of stage 4).
    zoneRect(state, 'R', 3, 5, 1, 2, 'medium');
    lot(state, 3, 5, { stage: 2, w: 1, h: 2, density: 'medium' });
    zoneRect(state, 'R', 5, 5, 2, 2, 'medium');
    lot(state, 5, 5, { stage: 3, w: 2, h: 2, density: 'medium' });
    setDesirability(state, 90, 3, 5, 4, 2);
    wire(state);
    const stage3 = growthReport(state, 3, 5);
    expect(stage3.next).toBe(3);
    expect(lines(stage3)).toEqual(['road: ✓', 'power: ✓', 'density: ✓', 'slope: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓', 'stage: ✓']);
    const stage4 = growthReport(state, 5, 5);
    expect(stage4.next).toBe(4);
    expect(lines(stage4)).toEqual(['road: ✓', 'power: ✓', 'water: ✓', 'density: ✓', 'slope: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓', 'stage: ✓']);
    expect(check(stage4, 'desirability')).toMatchObject({ value: 90, required: MIN });
    expect(check(stage4, 'lot')).toEqual({ code: 'lot', blocker: null });

    // A lone 1×1 stage 3 off the road front: no lot of stage 4 around it.
    lot(state, 9, 6, { stage: 3 });
    setDesirability(state, 90, 9, 6);
    wire(state);
    const alone = growthReport(state, 9, 6);
    expect(lines(alone)).toEqual(['road: ✓', 'power: ✓', 'water: ✓', 'density: ✓', 'slope: ✓', 'lot: ✗ no_lot', 'demand: ✓', 'desirability: ✓', 'stage: ✓']);
    expect(growthChance(state, 9, 6)).toBeNull();
    // Room for a 2×2 facing the highway.
    zoneRect(state, 'R', 9, 5, 2, 1);
    zoneRect(state, 'R', 10, 6);
    expect(lines(growthReport(state, 9, 6))).toContain('lot: ✓');
    expect(growthChance(state, 9, 6)).toBeCloseTo(upgradeChance(state, planUpgrade(state, getBuildingAt(state, 9, 6)!).candidates));
  });

  it('an empty lot: road, power, demand above the bound, desirability 50; tiles without a step have a status and no checklist', () => {
    const state = servedTown();
    pinDemand(state, { R: 50, C: G.spawnMinDemand });
    zoneRect(state, 'R', 3, 5, 1, 2, 'low'); // a 1×2 lot facing the highway (P5-02)
    wire(state);
    setDesirability(state, 60, 3, 6);
    expect(growthReport(state, 3, 6)).toMatchObject({ status: [], next: 'lot' });
    expect(lines(growthReport(state, 3, 6))).toEqual(['road: ✓', 'power: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓']);
    expect(check(growthReport(state, 3, 6), 'demand')).toMatchObject({ value: 500, required: 0 });
    expect(check(growthReport(state, 3, 6), 'desirability')).toMatchObject({ value: 60, required: BALANCE.zoneGrowth.minDesirability });
    setDesirability(state, 40, 3, 6);
    expect(lines(growthReport(state, 3, 6))).toEqual(['road: ✓', 'power: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✗ low_desirability']);
    // Demand exactly at the bound is not above it; off the network there is no power, and no lot reaches a road.
    zoneRect(state, 'C', 4, 20);
    setDesirability(state, 60, 4, 20);
    expect(lines(growthReport(state, 4, 20))).toEqual([
      'road: ✗ no_road_access', 'power: ✗ no_power', 'lot: ✗ no_lot', 'demand: ✗ zone_demand_negative', 'desirability: ✓',
    ]);
    // I zoned low is farmland (P5-02): a farm takes 4×4 up to 8×8 and never needs water.
    pinDemand(state, { I: 50 });
    zoneRect(state, 'I', 14, 5, 4, 3, 'low');
    wire(state);
    setDesirability(state, 60, 14, 5);
    expect(lines(growthReport(state, 14, 5))).toEqual(['road: ✓', 'power: ✓', 'lot: ✗ no_lot', 'demand: ✓', 'desirability: ✓']);
    zoneRect(state, 'I', 14, 8, 4, 1, 'low');
    expect(lines(growthReport(state, 14, 5))).toEqual(['road: ✓', 'power: ✓', 'lot: ✓', 'demand: ✓', 'desirability: ✓']);

    const none = { next: null, checks: [], troubleLimit: null };
    expect(growthReport(state, 3, HIGHWAY_ROW)).toEqual({ status: [{ code: 'on_road' }], ...none });
    expect(growthReport(state, 12, 12)).toEqual({ status: [{ code: 'no_zone' }], ...none });
    expect(growthReport(state, 28, 5)).toEqual({ status: [], ...none }); // the power plant
    lot(state, 6, 6, { state: 'construction', readyAt: 10 });
    lot(state, 7, 6, { stage: topStage('R') as 8, w: 2, h: 2 });
    lot(state, 22, 6, { kind: 'I', developer: 'IA', density: 'low' }); // a farm: no stages
    wire(state);
    expect(growthReport(state, 6, 6)).toMatchObject({ next: null, checks: [] });
    expect(growthReport(state, 8, 7)).toEqual({ status: [{ code: 'max_level', stage: topStage('R') }], ...none });
    expect(growthReport(state, 22, 6)).toEqual({ status: [{ code: 'max_level', stage: 1 }], ...none });
  });

  it('agrees with the rules the simulation runs, in random towns', () => {
    // canSpawn and canUpgrade decide; the report may only add what the density hides, and checks the lot
    // whatever else is missing (the rule looks for one only once the rest holds).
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
        else lot(state, x, y, { kind, density, stage: (1 + nextInt(rng, 3)) as 1 | 2 | 3, bornAt: state.tick - nextInt(rng, 20 * DAYS) });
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
            expect(unmet.map((c) => raw(c.blocker!.code)).sort()).toEqual(canSpawn(state, i).map((x) => x.code).sort());
          } else if (isZoneBuilding(b) && b.x === x && b.y === y && b.state === 'active' && report.next !== null) {
            const rule = canUpgrade(state, b).map((x) => x.code);
            const found = new Set(unmet.map((c) => raw(c.blocker!.code)));
            const density = check(report, 'density');
            if (density.blocker) expect(rule).toEqual(['density_limit']);
            else if (rule.includes('no_lot')) expect(found).toEqual(new Set(['no_lot']));
            else if (rule.length > 0) expect(new Set([...found].filter((c) => c !== 'no_lot'))).toEqual(new Set(rule));
            else expect(found).toEqual(new Set());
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
