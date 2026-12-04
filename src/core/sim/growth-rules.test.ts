import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { DensityCode, RoadType, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx, PowerCode } from '../world/world.ts';
import { blankGame, lot, pinDemand, place, setDesirability, wire, zoneRect } from './growth-fixtures.ts';
import {
  abandonChance,
  canSpawn,
  canUpgrade,
  checkRequirements,
  clearChance,
  densityAllows,
  densityBlock,
  densityFor,
  spawnChance,
  stageRequires,
  troubleLimit,
  upgradeChance,
} from './growth-rules.ts';
import { recomputeUtilities, spareCapacity } from './utilities.ts';

const G = BALANCE.growth;
const Z = BALANCE.zoneGrowth;
const DAYS = BALANCE.time.daysPerMonth;

describe('canSpawn', () => {
  it('names what keeps an empty lot empty: road, power, demand, desirability (proto-3 §7)', () => {
    const state = blankGame();
    const { world } = state;
    const low = G.spawnMinDemand; // speculative building stops here (D-43)
    pinDemand(state, { R: 50, C: low, I: low - 20 });
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'no_zone' }]);

    zoneRect(state, 'R', 3, 6);
    // No building at all without power (BALANCE §10 P).
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'no_power' }]);
    place(state, 'wind_turbine', 24, 5);
    wire(state); // P4-01: a line from the turbine to the lot
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([]);
    zoneRect(state, 'R', 3, 20); // far from any road: no network, so no power either
    expect(canSpawn(state, idx(world, 3, 20))).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);

    zoneRect(state, 'C', 4, 6);
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([{ code: 'zone_demand_negative', value: low, required: low }]);
    pinDemand(state, { C: low + 1 }); // mildly negative demand: developers still build ahead of it
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([]);
    zoneRect(state, 'I', 5, 20);
    expect(canSpawn(state, idx(world, 5, 20))).toEqual([
      { code: 'no_road_access' },
      { code: 'no_power' },
      { code: 'zone_demand_negative', value: low - 20, required: low },
    ]);

    // A lot builds only at desirability 50 and above (BALANCE §10, §13 P, X25).
    setDesirability(state, Z.minDesirability - 1, 3, 6);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'low_desirability', value: Z.minDesirability - 1, required: Z.minDesirability }]);
    setDesirability(state, Z.minDesirability, 3, 6);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([]);

    // A plant with nothing to spare: the network shows no power on the lot — a shortage, not a missing plant.
    for (let x = 0; x < 32; x++) {
      for (const y of [1, 2, 3]) if (world.building[idx(world, x, y)] === 0 && world.road[idx(world, x, y)] === 0) lot(state, x, y, { kind: 'I', stage: 3 });
    }
    recomputeUtilities(state);
    expect(state.stats.powerDemand).toBeGreaterThan(state.stats.powerSupply);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'power_shortage' }]);

    lot(state, 6, 6);
    expect(canSpawn(state, idx(world, 6, 6))).toEqual([{ code: 'occupied' }]);
    world.road[idx(world, 7, 6)] = RoadType.Road; // a zone under a road cannot be made by commands
    zoneRect(state, 'R', 7, 6);
    expect(canSpawn(state, idx(world, 7, 6))).toEqual([{ code: 'on_road' }]);
  });
});

describe('checkRequirements', () => {
  it('power from stage 1, water from stage 2, a 2×2 both (BALANCE §10, X38)', () => {
    expect([1, 2, 3, 'big'].map((s) => stageRequires(s as 1, 'power'))).toEqual([true, true, true, true]);
    expect([1, 2, 3, 'big'].map((s) => stageRequires(s as 1, 'water'))).toEqual([false, true, true, true]);

    const state = blankGame();
    const near = lot(state, 3, 6, { stage: 3 });
    const far = lot(state, 3, 20);
    expect(checkRequirements(state, near, 1)).toEqual([{ code: 'no_power' }]);
    expect(checkRequirements(state, far)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    expect(checkRequirements(state, near)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    expect(checkRequirements(state, near, 2)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    place(state, 'coal_plant', 24, 5);
    wire(state);
    expect(checkRequirements(state, near, 1)).toEqual([]);
    expect(checkRequirements(state, near, 2)).toEqual([{ code: 'no_water' }]);
  });

  it('the months a building lasts follow the cause now: 2 without a road, 6 without power or water', () => {
    expect(troubleLimit([{ code: 'no_road_access' }])).toBe(Z.troubleMonths.road);
    expect(troubleLimit([{ code: 'no_road_access' }, { code: 'no_power' }])).toBe(2);
    expect(troubleLimit([{ code: 'no_power' }])).toBe(Z.troubleMonths.resource);
    expect(troubleLimit([{ code: 'power_shortage' }, { code: 'no_water' }])).toBe(6);
    expect(Z.troubleMonths).toEqual({ resource: 6, road: 2 });
  });

  it('a working network with nothing to spare is a shortage, not a missing plant', () => {
    const state = blankGame();
    const turbine = place(state, 'wind_turbine', 24, 5); // 200 MWh
    place(state, 'water_pump', 22, 5);
    const house = lot(state, 3, 6, { stage: 2 });
    const small = lot(state, 4, 6); // stage 1 draws power too since P3-10 (AP-08)
    wire(state);
    expect(checkRequirements(state, house)).toEqual([]);
    expect(checkRequirements(state, small)).toEqual([]);
    // More consumers than the turbine at 10 % can serve: a rolling blackout leaves most of them dark, ours too.
    turbine.funding = 10;
    for (let x = 0; x < 32; x++) {
      for (const y of [1, 2, 3]) if (state.world.building[idx(state.world, x, y)] === 0) lot(state, x, y, { kind: 'I', stage: 3 });
    }
    // Month 1: the lit 20 MWh lie before 0.618 of the ring, among the factories of rows 1–3.
    state.tick = 40;
    recomputeUtilities(state);
    expect(state.stats.powerDemand).toBeGreaterThan(state.stats.powerSupply);
    expect(state.stats.powerSupply).toBe(20);
    // The pump is in the dark part too: no water this month (BALANCE §14 P).
    expect(checkRequirements(state, house)).toEqual([{ code: 'power_shortage' }, { code: 'no_water' }]);
    // No bridge any more (P3-08's, removed by P3-10): a stage-1 house in the dark part is short of power like any other.
    expect(state.world.power[idx(state.world, small.x, small.y)]).toBe(PowerCode.Short);
    expect(checkRequirements(state, small)).toEqual([{ code: 'power_shortage' }]);
  });
});

describe('canUpgrade', () => {
  it('construction, abandoned and top-stage buildings are not candidates', () => {
    const state = blankGame();
    expect(canUpgrade(state, lot(state, 2, 6, { state: 'construction' }))).toEqual([{ code: 'under_construction' }]);
    expect(canUpgrade(state, lot(state, 3, 6, { state: 'abandoned' }))).toEqual([{ code: 'abandoned' }]);
    expect(canUpgrade(state, lot(state, 4, 6, { stage: 3 }))).toEqual([{ code: 'max_level' }]);
    expect(canUpgrade(state, lot(state, 5, 6, { stage: 3, w: 2, h: 2 }))).toEqual([{ code: 'max_level' }]);
  });

  it('lists demand, age, desirability, the next stage requirements and spare capacity', () => {
    const state = blankGame();
    state.tick = 4 * DAYS + 10;
    const house = lot(state, 3, 6);
    setDesirability(state, 35, 3, 6);
    const weak = G.upgradeMinDemand - 1;
    pinDemand(state, { R: weak });
    expect(canUpgrade(state, house)).toEqual([
      { code: 'low_demand', value: weak, required: G.upgradeMinDemand },
      { code: 'too_young', value: 4, required: G.minAgeMonths[2] },
      { code: 'low_desirability', value: 35, required: G.levelThreshold.R[2] },
      { code: 'no_power' },
      { code: 'no_water' },
    ]);

    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[2] * DAYS;
    setDesirability(state, G.levelThreshold.R[2], 3, 6);
    place(state, 'coal_plant', 24, 5);
    wire(state);
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_water' }]);
    place(state, 'water_pump', 22, 5);
    expect(canUpgrade(state, house)).toEqual([]);

    // Spare capacity of its grid below the extra need of the next stage: a shortage with the numbers.
    const extra = BALANCE.consumption.power.R[2] - BALANCE.consumption.power.R[1];
    const grid = state.stats.powerGrids[0]!;
    grid.demand = grid.supply - (extra - 1);
    expect(canUpgrade(state, house)).toEqual([{ code: 'power_shortage', value: extra - 1, required: extra }]);
    expect(spareCapacity(state, 'power', house)).toBe(extra - 1);
  });

  it('stage 2 → 3 waits for water (its own stage needs it too) and for the older age', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    const house = lot(state, 3, 6, { stage: 2 });
    wire(state);
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[3] * DAYS - 1;
    expect(canUpgrade(state, house)).toEqual([
      { code: 'too_young', value: G.minAgeMonths[3] - 1, required: G.minAgeMonths[3] },
      { code: 'no_water' },
    ]);
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_water' }]);
  });
});

describe('density limit (P2-01, GAME_DESIGN proto-2 §1)', () => {
  it('low allows stage 1, medium 1–2, high 1–3; a 2×2 merge only high', () => {
    const stages = [1, 2, 3, 'big'] as const;
    expect(stages.map((s) => densityFor(s))).toEqual(['low', 'medium', 'high', 'high']);
    expect((['none', 'low', 'medium', 'high'] as const).map((d) => stages.map((s) => densityAllows(d, s)))).toEqual([
      [false, false, false, false],
      [true, false, false, false],
      [true, true, false, false],
      [true, true, true, true],
    ]);
    const state = blankGame();
    const { world } = state;
    setZone(world, idx(world, 3, 6), ZoneType.R, 'high');
    setZone(world, idx(world, 4, 6), ZoneType.R, 'medium');
    // A rect reports its lowest lot; a lot without a zone allows nothing.
    expect(densityBlock(world, { x: 3, y: 6, w: 1, h: 1 }, 'big')).toBeNull();
    expect(densityBlock(world, { x: 3, y: 6, w: 2, h: 1 }, 'big')).toEqual({ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high });
    expect(densityBlock(world, { x: 5, y: 6, w: 1, h: 1 }, 1)).toEqual({ code: 'density_limit', value: DensityCode.none, required: DensityCode.low });
  });

  it('canUpgrade: a density below the next stage is the one reason, whatever else holds', () => {
    const state = blankGame();
    state.tick = 2 * 12 * DAYS; // old enough for any stage
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    const low1 = lot(state, 3, 6, { density: 'low' });
    const medium1 = lot(state, 4, 6, { density: 'medium' });
    const medium2 = lot(state, 5, 6, { density: 'medium', stage: 2 });
    const high2 = lot(state, 6, 6, { density: 'high', stage: 2 });
    const lowAbove = lot(state, 7, 6, { density: 'low', stage: 2 }); // above its limit (downzoned)
    wire(state);
    setDesirability(state, 90, 3, 6, 5, 1);
    pinDemand(state, { R: 100 });
    const limit = (value: number, required: number) => [{ code: 'density_limit', value, required }];
    expect(canUpgrade(state, low1)).toEqual(limit(DensityCode.low, DensityCode.medium));
    expect(canUpgrade(state, medium1)).toEqual([]);
    expect(canUpgrade(state, medium2)).toEqual(limit(DensityCode.medium, DensityCode.high));
    expect(canUpgrade(state, high2)).toEqual([]);
    expect(canUpgrade(state, lowAbove)).toEqual(limit(DensityCode.low, DensityCode.high));

    // Young, unwanted, without power: still the one reason.
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    const young = lot(state, 3, 20, { density: 'low' });
    young.bornAt = state.tick;
    expect(canUpgrade(state, young)).toEqual(limit(DensityCode.low, DensityCode.medium));
    // The state of the building comes first: construction and abandonment are not about density.
    expect(canUpgrade(state, lot(state, 8, 6, { density: 'low', state: 'construction' }))).toEqual([{ code: 'under_construction' }]);
  });
});

describe('chances', () => {
  it('follow GAME_DESIGN §6.3', () => {
    const state = blankGame();
    pinDemand(state, { R: 60, C: -65, I: 20 });
    const bias = G.spawnDesirabilityBias + 0.5;
    expect(spawnChance(state, 'R', 50)).toBeCloseTo((G.spawnBase * 0.6 + G.speculativeChance) * bias);
    // At or below zero demand only speculative building is left (canSpawn stops it at spawnMinDemand).
    pinDemand(state, { R: -10 });
    expect(spawnChance(state, 'R', 50)).toBeCloseTo(G.speculativeChance * bias);
    expect(spawnChance(state, 'R', 0)).toBeLessThan(spawnChance(state, 'R', 50));
    pinDemand(state, { R: 60 });
    expect(upgradeChance(state, 'R')).toBeCloseTo(G.upgradeBase * 0.6);
    expect(abandonChance(state, 'R')).toBe(0);
    expect(abandonChance(state, 'C')).toBeCloseTo((G.abandon.base * (G.abandon.demandBelow + 65)) / G.abandon.span);
    pinDemand(state, { C: G.abandon.demandBelow });
    expect(abandonChance(state, 'C')).toBe(0);
    pinDemand(state, { C: -100 });
    expect(abandonChance(state, 'C')).toBeCloseTo(G.abandon.base); // span reaches the floor of demand
    expect(clearChance(state, 'R')).toBe(G.abandonedSelfClear.chance);
    expect(clearChance(state, 'C')).toBe(0);
    pinDemand(state, { I: G.abandonedSelfClear.demandAbove });
    expect(clearChance(state, 'I')).toBe(0);
  });
});
