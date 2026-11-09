import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { RoadType } from '../types.ts';
import { idx } from '../world/world.ts';
import { blankGame, lot, pinDemand, place, setDesirability, zoneRect } from './growth-fixtures.ts';
import {
  abandonChance,
  canSpawn,
  canUpgrade,
  checkRequirements,
  clearChance,
  spawnChance,
  stageRequires,
  upgradeChance,
} from './growth-rules.ts';
import { recomputeUtilities, spareCapacity } from './utilities.ts';

const G = BALANCE.growth;
const DAYS = BALANCE.time.daysPerMonth;

describe('canSpawn', () => {
  it('names what keeps an empty lot empty', () => {
    const state = blankGame();
    const { world } = state;
    const low = G.spawnMinDemand; // speculative building stops here (D-43)
    pinDemand(state, { R: 50, C: low, I: low - 20 });
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([{ code: 'no_zone' }]);

    zoneRect(state, 'R', 3, 6);
    expect(canSpawn(state, idx(world, 3, 6))).toEqual([]);
    zoneRect(state, 'R', 3, 20); // far from any road
    expect(canSpawn(state, idx(world, 3, 20))).toEqual([{ code: 'no_road_access' }]);

    zoneRect(state, 'C', 4, 6);
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([{ code: 'zone_demand_negative', value: low, required: low }]);
    pinDemand(state, { C: low + 1 }); // mildly negative demand: developers still build ahead of it
    expect(canSpawn(state, idx(world, 4, 6))).toEqual([]);
    zoneRect(state, 'I', 5, 20);
    expect(canSpawn(state, idx(world, 5, 20))).toEqual([
      { code: 'no_road_access' },
      { code: 'zone_demand_negative', value: low - 20, required: low },
    ]);

    lot(state, 6, 6);
    expect(canSpawn(state, idx(world, 6, 6))).toEqual([{ code: 'occupied' }]);
    world.road[idx(world, 7, 6)] = RoadType.Road; // a zone under a road cannot be made by commands
    zoneRect(state, 'R', 7, 6);
    expect(canSpawn(state, idx(world, 7, 6))).toEqual([{ code: 'on_road' }]);
  });
});

describe('checkRequirements', () => {
  it('stage 1 needs road access only; stage 2 adds power, stage 3 and 2×2 add water', () => {
    expect([1, 2, 3, 'big'].map((s) => stageRequires(s as 1, 'power'))).toEqual([false, true, true, true]);
    expect([1, 2, 3, 'big'].map((s) => stageRequires(s as 1, 'water'))).toEqual([false, false, true, true]);

    const state = blankGame();
    const near = lot(state, 3, 6, { level: 3 });
    const far = lot(state, 3, 20);
    expect(checkRequirements(state, near, 1)).toEqual([]);
    expect(checkRequirements(state, far)).toEqual([{ code: 'no_road_access' }]);
    expect(checkRequirements(state, near)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    expect(checkRequirements(state, near, 2)).toEqual([{ code: 'no_power' }]);
  });

  it('a working network with nothing to spare is a shortage, not a missing plant', () => {
    const state = blankGame();
    place(state, 'power_plant', 24, 5);
    const house = lot(state, 3, 6, { level: 2 });
    recomputeUtilities(state);
    expect(checkRequirements(state, house)).toEqual([]);
    // More consumers than the plant can serve: the farthest ones (our house) go without.
    for (let x = 0; x < 32; x++) {
      for (const y of [1, 2, 3]) if (state.world.building[idx(state.world, x, y)] === 0) lot(state, x, y, { kind: 'I', level: 3 });
    }
    recomputeUtilities(state);
    expect(state.stats.powerDemand).toBeGreaterThan(state.stats.powerSupply);
    expect(checkRequirements(state, house)).toEqual([{ code: 'power_shortage' }]);
  });
});

describe('canUpgrade', () => {
  it('construction, abandoned and top-stage buildings are not candidates', () => {
    const state = blankGame();
    expect(canUpgrade(state, lot(state, 2, 6, { state: 'construction' }))).toEqual([{ code: 'under_construction' }]);
    expect(canUpgrade(state, lot(state, 3, 6, { state: 'abandoned' }))).toEqual([{ code: 'abandoned' }]);
    expect(canUpgrade(state, lot(state, 4, 6, { level: 3 }))).toEqual([{ code: 'max_level' }]);
    expect(canUpgrade(state, lot(state, 5, 6, { level: 3, w: 2, h: 2 }))).toEqual([{ code: 'max_level' }]);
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
    ]);

    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[2] * DAYS;
    setDesirability(state, G.levelThreshold.R[2], 3, 6);
    place(state, 'power_plant', 24, 5);
    expect(canUpgrade(state, house)).toEqual([]);

    // Spare capacity below the extra need of the next stage: a shortage with the numbers.
    const extra = BALANCE.buildings.power.R[2];
    state.stats.powerDemand = state.stats.powerSupply - (extra - 1);
    expect(canUpgrade(state, house)).toEqual([{ code: 'power_shortage', value: extra - 1, required: extra }]);
    expect(spareCapacity(state, 'power')).toBe(extra - 1);
  });

  it('stage 2 → 3 waits for water and for the older age', () => {
    const state = blankGame();
    place(state, 'power_plant', 24, 5);
    const house = lot(state, 3, 6, { level: 2 });
    recomputeUtilities(state);
    setDesirability(state, 80, 3, 6);
    pinDemand(state, { R: 60 });
    state.tick = G.minAgeMonths[3] * DAYS - 1;
    expect(canUpgrade(state, house)).toEqual([
      { code: 'too_young', value: G.minAgeMonths[3] - 1, required: G.minAgeMonths[3] },
      { code: 'no_water' },
    ]);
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
