import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { DensityCode, RoadType, ZoneType, type BuildingStage } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx, PowerCode } from '../world/world.ts';
import { HIGHWAY_ROW } from '../rules/test-helpers.ts';
import { blankGame, lot, openStages, pinDemand, pinTypeDemand, place, setDesirability, wire, zoneRect } from './growth-fixtures.ts';
import {
  abandonChance,
  canSpawn,
  canUpgrade,
  checkRequirements,
  clearChance,
  densityBlock,
  planSpawn,
  planUpgrade,
  spawnChance,
  stageRequires,
  troubleLimit,
  upgradeChance,
} from './growth-rules.ts';
import { densityAllows, densityFor, stageUse, topStage } from './stages.ts';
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
    // No building at all without power (BALANCE §10 P); and no lot (P5-02): the tile alone does not touch the road.
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'no_power' }, { code: 'no_lot' }]);
    // Zoned up to the highway, the tile is the back of a 1×2 lot facing it.
    zoneRect(state, 'R', 3, 5);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'no_power' }]);
    place(state, 'wind_turbine', 24, 5);
    wire(state); // P4-01: a line from the turbine to the lot
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([]);
    zoneRect(state, 'R', 3, 20); // far from any road: no network, so no power either
    expect(canSpawn(state, idx(world, 3, 20))).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }, { code: 'no_lot' }]);

    // P5-03: a type is chosen only with positive demand (research 03 C01 p. 117): the highest of the zone's types shown.
    zoneRect(state, 'C', 4, 5, 1, 2);
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([{ code: 'zone_demand_negative', value: low * 10, required: 0 }]);
    pinTypeDemand(state, { Co3: 1 }); // high-wealth offices want to come, but need water from stage 1 (X38)
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([{ code: 'no_water' }]);
    pinTypeDemand(state, { Co2: 5 }); // medium-wealth offices are dry through stage 3
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([]);
    expect(planSpawn(state, idx(world, 4, 6)).candidates).toEqual([{ type: 'Co2', weight: 5 }]);
    zoneRect(state, 'I', 5, 20);
    expect(canSpawn(state, idx(world, 5, 20))).toEqual([
      { code: 'no_road_access' },
      { code: 'no_power' },
      { code: 'zone_demand_negative', value: (low - 20) * 10, required: 0 },
      { code: 'no_lot' },
    ]);

    // A lot builds only at desirability 50 and above (BALANCE §10, §13 P, X25).
    setDesirability(state, Z.minDesirability - 1, 3, 6);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'low_desirability', value: Z.minDesirability - 1, required: Z.minDesirability }]);
    setDesirability(state, Z.minDesirability, 3, 6);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([]);

    // A plant with nothing to spare: the network shows no power on the lot — a shortage, not a missing plant. P5-02:
    // a 1×1 factory draws ~1 MWh (capacity by the lot, AP-47), so the consumers are offices of the top stage.
    for (let x = 0; x < 32; x++) {
      for (const y of [1, 2, 3]) if (world.building[idx(world, x, y)] === 0 && world.road[idx(world, x, y)] === 0) lot(state, x, y, { kind: 'C', stage: 8 });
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
  it('power from stage 1, water above the developer type\'s dry stage, a farm never (BALANCE §10, X38)', () => {
    const at = (kind: 'R' | 'C' | 'I', developer: 'R2' | 'Cs2' | 'IM' | 'IA' | 'R3', resource: 'power' | 'water') =>
      Array.from({ length: topStage(kind) }, (_, k) => stageRequires({ kind, stage: (k + 1) as BuildingStage, developer }, resource));
    expect(at('R', 'R2', 'power').every(Boolean)).toBe(true);
    expect(at('I', 'IA', 'power')[0]).toBe(true);
    // The bridge types (P5-D17): R2 and Cs2 dry through stage 3, IM through stage 1; R3 needs water from stage 1.
    const dry = (d: 'R2' | 'Cs2' | 'IM' | 'R3') => BALANCE.developers.types[d].dryStage;
    expect(at('R', 'R2', 'water')).toEqual(Array.from({ length: 8 }, (_, k) => k + 1 > dry('R2')));
    expect(at('C', 'Cs2', 'water')).toEqual(Array.from({ length: 8 }, (_, k) => k + 1 > dry('Cs2')));
    expect(at('I', 'IM', 'water')).toEqual(Array.from({ length: 3 }, (_, k) => k + 1 > dry('IM')));
    expect(at('R', 'R3', 'water').every(Boolean)).toBe(true);
    expect(at('I', 'IA', 'water')).toEqual([false, false, false]);
    expect([dry('R2'), dry('Cs2'), dry('IM')]).toEqual([3, 3, 1]);
    // Without a developer (a planned building) the zone's bridge type decides.
    expect(stageRequires({ kind: 'R', stage: 4 }, 'water')).toBe(true);
    expect(stageRequires({ kind: 'R', stage: 3 }, 'water')).toBe(false);

    const state = blankGame();
    const near = lot(state, 3, 6, { stage: 4 });
    const far = lot(state, 3, 20);
    expect(checkRequirements(state, near, 1)).toEqual([{ code: 'no_power' }]);
    expect(checkRequirements(state, far)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    expect(checkRequirements(state, near)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    expect(checkRequirements(state, near, 3)).toEqual([{ code: 'no_power' }]);
    place(state, 'coal_plant', 24, 5);
    wire(state);
    expect(checkRequirements(state, near, 1)).toEqual([]);
    expect(checkRequirements(state, near, 3)).toEqual([]);
    expect(checkRequirements(state, near)).toEqual([{ code: 'no_water' }]);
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
    const house = lot(state, 3, 6, { stage: 4 }); // R2 needs water from stage 4 (P5-02, X38)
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
    // P5-02: the top stage of the zone (R, C 8; I 3); a farm has no stages.
    expect(canUpgrade(state, lot(state, 4, 6, { stage: topStage('R') as BuildingStage }))).toEqual([{ code: 'max_level' }]);
    expect(canUpgrade(state, lot(state, 5, 6, { kind: 'I', stage: topStage('I') as BuildingStage }))).toEqual([{ code: 'max_level' }]);
    expect(canUpgrade(state, lot(state, 6, 6, { kind: 'I', developer: 'IA', density: 'low', w: 4, h: 4 }))).toEqual([{ code: 'max_level' }]);
  });

  it('lists the demand of its type, the stage gate of its type (P5-03), desirability, the next stage requirements and spare capacity', () => {
    const state = blankGame();
    state.tick = 4 * DAYS + 10;
    // A stage-3 house on a 2×2 lot facing the highway (row 4): stage 4 takes a 2×2, so it grows in place (P5-02).
    zoneRect(state, 'R', 3, 5, 2, 2);
    const house = lot(state, 3, 5, { stage: 3, w: 2, h: 2 });
    setDesirability(state, 35, 3, 5);
    const weak = G.upgradeMinDemand - 1;
    pinDemand(state, { R: weak });
    expect(canUpgrade(state, house)).toEqual([
      { code: 'low_demand', value: weak * 10, required: G.upgradeMinDemand * 10 },
      { code: 'stage_threshold', value: 0, required: 1114 }, // R§§ stage 4 opens at 1 114 R§§ residents
      { code: 'low_desirability', value: 35, required: Z.minDesirability },
      { code: 'no_power' },
      { code: 'no_water' },
    ]);

    pinDemand(state, { R: 60 });
    openStages(state);
    setDesirability(state, Z.minDesirability, 3, 5);
    place(state, 'coal_plant', 24, 5);
    wire(state);
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_water' }]);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1); // by the highway's pipe, off the line the wiring laid along row 5
    expect(canUpgrade(state, house)).toEqual([]);
    expect(planUpgrade(state, house).lot).toMatchObject({ inPlace: true, absorbed: [] });

    // Spare capacity of its grid below the extra need of the next stage: a shortage with the numbers.
    const extra = stageUse({ ...house, stage: 4 }, 'power') - stageUse(house, 'power');
    expect(extra).toBeGreaterThan(0);
    const grid = state.stats.powerGrids[0]!;
    grid.demand = grid.supply - (extra - 1);
    expect(canUpgrade(state, house)).toEqual([{ code: 'power_shortage', value: extra - 1, required: extra }]);
    expect(spareCapacity(state, 'power', house)).toBe(extra - 1);
  });

  it('no lot of the next stage around it is the last reason (P5-02): a 1×1 house off the road front cannot grow to a 2×2', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    // Row 6 is two tiles from the highway: the road is within reach, but no lot of stage 4 (2×3, 2×2) touches it.
    const house = lot(state, 3, 6, { stage: 3 });
    wire(state);
    setDesirability(state, 90, 3, 6);
    pinDemand(state, { R: 60 });
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_lot' }]);
    // Zoned between it and the highway, a 2×2 lot facing the road takes it.
    zoneRect(state, 'R', 3, 5, 2, 1);
    zoneRect(state, 'R', 4, 6);
    expect(canUpgrade(state, house)).toEqual([]);
    expect(planUpgrade(state, house).lot).toMatchObject({ inPlace: false, absorbed: [], lot: { x: 3, y: 5, w: 2, h: 2, facing: 0 } });
  });

  it('stage 3 → 4 waits for water (stage 4 needs it, stage 3 does not) and for the population of its type (P5-03)', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 3, 5, 2, 2);
    const house = lot(state, 3, 5, { stage: 3, w: 2, h: 2 });
    wire(state);
    setDesirability(state, 80, 3, 5);
    pinDemand(state, { R: 60 });
    state.stats.typePopulation.R2 = 1113;
    expect(canUpgrade(state, house)).toEqual([{ code: 'stage_threshold', value: 1113, required: 1114 }, { code: 'no_water' }]);
    expect(checkRequirements(state, house)).toEqual([]);
    state.stats.typePopulation.R2 = 1114;
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_water' }]);
  });
});

describe('density limit (P2-01, GAME_DESIGN proto-2 §1; P5-02 bands)', () => {
  it('R and C: low allows stages 1–3, medium up to 6, high up to 8; I: low 1 (farms), medium up to 2, high up to 3', () => {
    const allows = (zone: 'R' | 'C' | 'I') =>
      (['none', 'low', 'medium', 'high'] as const).map((d) => Array.from({ length: topStage(zone) }, (_, k) => densityAllows(zone, d, k + 1)));
    const upTo = (n: number, length: number) => Array.from({ length }, (_, k) => k + 1 <= n);
    for (const zone of ['R', 'C'] as const) {
      expect(allows(zone), zone).toEqual([upTo(0, 8), upTo(3, 8), upTo(6, 8), upTo(8, 8)]);
      expect([1, 2, 3, 4, 5, 6, 7, 8].map((s) => densityFor(zone, s)), zone).toEqual(['low', 'low', 'low', 'medium', 'medium', 'medium', 'high', 'high']);
    }
    expect(allows('I')).toEqual([upTo(0, 3), upTo(1, 3), upTo(2, 3), upTo(3, 3)]);
    expect([1, 2, 3].map((s) => densityFor('I', s))).toEqual(['low', 'medium', 'high']);
    const state = blankGame();
    const { world } = state;
    setZone(world, idx(world, 3, 6), ZoneType.R, 'high');
    setZone(world, idx(world, 4, 6), ZoneType.R, 'medium');
    // A rect reports its lowest lot; a lot without a zone allows nothing.
    expect(densityBlock(world, 'R', { x: 3, y: 6, w: 1, h: 1 }, 8)).toBeNull();
    expect(densityBlock(world, 'R', { x: 3, y: 6, w: 2, h: 1 }, 6)).toBeNull();
    expect(densityBlock(world, 'R', { x: 3, y: 6, w: 2, h: 1 }, 7)).toEqual({ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high });
    expect(densityBlock(world, 'R', { x: 5, y: 6, w: 1, h: 1 }, 1)).toEqual({ code: 'density_limit', value: DensityCode.none, required: DensityCode.low });
  });

  it('canUpgrade: a density below the next stage is the one reason, whatever else holds', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    // 1×1 houses: a 1×1 lot is a size of stage 2, so stage 1 grows in place wherever the density allows it.
    const low1 = lot(state, 3, 6, { density: 'low' });
    const lowTop = lot(state, 4, 6, { density: 'low', stage: 3 });
    const medium1 = lot(state, 5, 6, { density: 'medium' });
    const mediumTop = lot(state, 6, 6, { density: 'medium', stage: 6 });
    const high1 = lot(state, 7, 6, { density: 'high' });
    const lowAbove = lot(state, 8, 6, { density: 'low', stage: 6 }); // above its limit (downzoned)
    wire(state);
    setDesirability(state, 90, 3, 6, 6, 1);
    pinDemand(state, { R: 100 });
    const limit = (value: number, required: number) => [{ code: 'density_limit', value, required }];
    expect(canUpgrade(state, low1)).toEqual([]);
    expect(canUpgrade(state, lowTop)).toEqual(limit(DensityCode.low, DensityCode.medium));
    expect(canUpgrade(state, medium1)).toEqual([]);
    expect(canUpgrade(state, mediumTop)).toEqual(limit(DensityCode.medium, DensityCode.high));
    expect(canUpgrade(state, high1)).toEqual([]);
    expect(canUpgrade(state, lowAbove)).toEqual(limit(DensityCode.low, DensityCode.high));

    // Young, unwanted, without power: still the one reason.
    pinDemand(state, { R: G.upgradeMinDemand - 1 });
    const young = lot(state, 3, 20, { density: 'low', stage: 3 });
    young.bornAt = state.tick;
    expect(canUpgrade(state, young)).toEqual(limit(DensityCode.low, DensityCode.medium));
    // The state of the building comes first: construction and abandonment are not about density.
    expect(canUpgrade(state, lot(state, 9, 6, { density: 'low', stage: 3, state: 'construction' }))).toEqual([{ code: 'under_construction' }]);
  });

  it('a steep lot holds the larger stages back (AP-43): over 4 m up to stage 5 (R/C), 2 (I)', () => {
    const state = blankGame();
    openStages(state);
    const from = BALANCE.terrain.slope.lotStageFrom;
    zoneRect(state, 'R', 3, 5, 3, 3);
    const house = lot(state, 3, 5, { stage: BALANCE.terrain.slope.lotStageMax.R as BuildingStage, w: 3, h: 3 });
    // The far corner of the lot rises past `lotStageFrom` metres.
    state.world.elevation[idx(state.world, 5, 7)] = from + 1;
    expect(canUpgrade(state, house)).toEqual([{ code: 'too_steep', value: from + 1, required: BALANCE.terrain.slope.lotStageMax.R }]);
    state.world.elevation[idx(state.world, 5, 7)] = from;
    expect(canUpgrade(state, house).map((b) => b.code)).not.toContain('too_steep');
  });
});

describe('chances', () => {
  it('follow GAME_DESIGN §6.3 on the demand of the types (P5-03)', () => {
    const state = blankGame();
    const bias = G.spawnDesirabilityBias + 0.5;
    const R = [{ type: 'R1' as const, weight: 600 }, { type: 'R2' as const, weight: 200 }];
    // The strongest candidate pulls; speculative building rides on it (D-43).
    expect(spawnChance(state, R, 50)).toBeCloseTo((G.spawnBase * 0.6 + G.speculativeChance) * bias);
    expect(spawnChance(state, [], 50)).toBeCloseTo(G.speculativeChance * bias);
    expect(spawnChance(state, R, 0)).toBeLessThan(spawnChance(state, R, 50));
    expect(upgradeChance(state, R)).toBeCloseTo(G.upgradeBase * 0.6);
    pinDemand(state, { R: 60, C: -65, I: 20 });
    expect(abandonChance(state, { kind: 'R', developer: 'R1' })).toBe(0);
    expect(abandonChance(state, { kind: 'C', developer: 'Cs1' })).toBeCloseTo((G.abandon.base * (G.abandon.demandBelow + 65)) / G.abandon.span);
    pinDemand(state, { C: G.abandon.demandBelow });
    expect(abandonChance(state, { kind: 'C', developer: 'Cs2' })).toBe(0);
    pinDemand(state, { C: -100 });
    expect(abandonChance(state, { kind: 'C', developer: 'Co3' })).toBeCloseTo(G.abandon.base);
    expect(clearChance(state, 'R')).toBe(G.abandonedSelfClear.chance);
    expect(clearChance(state, 'C')).toBe(0);
    pinDemand(state, { I: G.abandonedSelfClear.demandAbove });
    expect(clearChance(state, 'I')).toBe(0);
  });
});
