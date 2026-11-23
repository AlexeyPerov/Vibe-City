import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import type { SimEvent } from '../events.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, type UtilityKind } from '../types.ts';
import type { Building, NewBuilding } from '../world/buildings.ts';
import { createDirtySet } from '../world/chunks.ts';
import { idx } from '../world/world.ts';
import { isMonthStart } from './clock.ts';
import { stepTick } from './tick.ts';
import { computeDemand, computeStats } from './economy.ts';
import {
  consumptionOf,
  distanceOf,
  footprintDistance,
  recomputeUtilities,
  reserveCapacity,
  roadDistances,
  spareCapacity,
  tileDistances,
  UNREACHED,
  utilitiesMonthly,
} from './utilities.ts';

// The coal plant (4×4) is the successor of the proto-2 power plant: 500 network units through the bridge.
const PLANT = placeableSpec('coal_plant');
const PUMP = placeableSpec('water_pump');
const BIG_I_POWER = BALANCE.buildings.power.I.big;

/** A road along column `x` from `y0` to `y1` built with the real command. */
function roadColumn(state: GameState, x: number, y0: number, y1: number): void {
  const path = Array.from({ length: y1 - y0 + 1 }, (_, k) => ({ x, y: y0 + k }));
  expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
}

function place(state: GameState, kind: UtilityKind, x: number, y: number): Building {
  expect(run(state, { type: 'placeBuilding', kind, x, y }).result.ok).toBe(true);
  return state.buildings.at(-1)!;
}

const bigI = (x: number, y: number): Partial<NewBuilding> & Pick<NewBuilding, 'x' | 'y'> => ({
  x,
  y,
  kind: 'I',
  level: 3,
  w: 2,
  h: 2,
});

function tile(state: GameState, layer: 'power' | 'water', x: number, y: number): number {
  return state.world[layer][idx(state.world, x, y)] ?? -1;
}

/** Runs the real systems until the current month is closed. */
function closeMonth(state: GameState): ReturnType<typeof stepTick>['events'] {
  const events = [];
  do events.push(...stepTick(state).events);
  while (!isMonthStart(state.tick));
  return events;
}

describe('consumptionOf', () => {
  it('follows the stage tables (proto-2 network units until P3-10); only active buildings draw; a pump draws power', () => {
    const b = { kind: 'R', level: 1, w: 1, h: 1, state: 'active' } as const;
    // Stage 1 needs power and stage 2 water since P3-08, but draws none until P3-10 (AP-08).
    expect(consumptionOf(b, 'power')).toBe(0);
    expect(consumptionOf({ ...b, level: 2 }, 'power')).toBe(BALANCE.buildings.power.R[2]);
    expect(consumptionOf({ ...b, level: 2 }, 'water')).toBe(0);
    expect(consumptionOf({ ...b, kind: 'I', level: 3 }, 'water')).toBe(BALANCE.buildings.water.I[3]);
    expect(consumptionOf({ ...b, kind: 'C', level: 3, w: 2, h: 2 }, 'power')).toBe(BALANCE.buildings.power.C.big);
    expect(consumptionOf({ ...b, level: 3, state: 'construction' }, 'power')).toBe(0);
    expect(consumptionOf({ ...b, level: 3, state: 'abandoned' }, 'water')).toBe(0);
    expect(consumptionOf({ ...b, kind: 'water_pump' }, 'power')).toBe(PUMP.powerUse);
    expect(consumptionOf({ ...b, kind: 'water_pump' }, 'water')).toBe(0);
    expect(consumptionOf({ ...b, kind: 'coal_plant', w: PLANT.w, h: PLANT.h }, 'power')).toBe(0);
  });
});

describe('distances', () => {
  it('a producer enters the roads in its reach at their offset, then each road tile adds 1', () => {
    const state = blankGame();
    roadColumn(state, 13, 5, 15);
    // A 4×4 plant on tiles (8..11, 6..9): 2 below the highway, 2 left of the road.
    const plant = stampPlaceable(state, 'coal_plant', 8, 6);
    const dist = roadDistances(state.world, [plant]);
    const at = (x: number, y: number): number => dist[idx(state.world, x, y)] ?? -1;
    expect([at(8, HIGHWAY_ROW), at(11, HIGHWAY_ROW), at(12, HIGHWAY_ROW), at(7, HIGHWAY_ROW)]).toEqual([2, 2, 3, 3]);
    expect(at(13, HIGHWAY_ROW)).toBe(4);
    expect(at(6, HIGHWAY_ROW)).toBe(4); // 4 off the footprint: through the highway from (7, 4)
    expect(at(0, HIGHWAY_ROW)).toBe(10);
    expect([at(13, 5), at(13, 6), at(13, 9), at(13, 10), at(13, 11), at(13, 15)]).toEqual([3, 2, 2, 3, 4, 8]);
    expect(at(5, 5)).toBe(UNREACHED); // not a road
    expect(roadDistances(state.world, []).every((d) => d === UNREACHED)).toBe(true);

    // A building adds its own walk to the road: from (14, 10) it is 1 to (13, 10), 2 to (13, 9), 3 to (13, 8).
    const house = stampBuilding(state, { x: 14, y: 10, kind: 'R', level: 2 });
    expect(distanceOf(state.world, house, dist)).toBe(4);
    // The nearest of several producers counts: (13, 11) is 1 from the second plant (14..17, 11..14), (13, 10) is 2.
    const second = stampPlaceable(state, 'coal_plant', 14, 11);
    expect(distanceOf(state.world, house, roadDistances(state.world, [plant, second]))).toBe(3);
  });

  it('overlapping producers: every road tile keeps its shortest entry', () => {
    const state = blankGame();
    roadColumn(state, 13, 5, 15);
    const a = stampPlaceable(state, 'coal_plant', 8, 6); // (8..11, 6..9): (13, 10) is 3 off
    const b = stampPlaceable(state, 'coal_plant', 14, 8); // (14..17, 8..11): (13, 10) is 1 off
    const dist = roadDistances(state.world, [a, b]);
    const at = (x: number, y: number): number => dist[idx(state.world, x, y)] ?? -1;
    expect([at(13, 6), at(13, 7), at(13, 8), at(13, 10), at(13, 12), at(13, 14)]).toEqual([2, 2, 1, 1, 2, 4]);
    expect(at(11, HIGHWAY_ROW)).toBe(2);
  });
});

describe('tileDistances', () => {
  it('gives every building the same distance as distanceOf (1×1 and 2×2, near and far, unreached)', () => {
    const state = blankGame();
    roadColumn(state, 13, 5, 15);
    roadColumn(state, 20, 2, 12);
    roadColumn(state, 26, 6, 9); // not connected: never reached
    const plant = stampPlaceable(state, 'coal_plant', 8, 6);
    const second = stampPlaceable(state, 'coal_plant', 21, HIGHWAY_ROW - 4);
    // A building every 3 tiles where it fits: 2×2 R and 1×1 C alternating, near and far from the roads.
    const { world } = state;
    const fits = (x: number, y: number, side: number): boolean => {
      for (let ty = y; ty < y + side; ty++) {
        for (let tx = x; tx < x + side; tx++) {
          if (tx >= world.width || ty >= world.height) return false;
          const i = idx(world, tx, ty);
          if (world.road[i] !== 0 || world.building[i] !== 0) return false;
        }
      }
      return true;
    };
    const buildings: Building[] = [];
    for (let y = 0; y < world.height; y += 3) {
      for (let x = 0; x < world.width; x += 3) {
        const side = (x + y) % 2 === 0 ? 2 : 1;
        if (!fits(x, y, side)) continue;
        buildings.push(stampBuilding(state, side === 2 ? { x, y, kind: 'R', level: 3, w: 2, h: 2 } : { x, y, kind: 'C', level: 2 }));
      }
    }
    for (const producers of [[plant], [second], [plant, second]]) {
      const dist = roadDistances(state.world, producers);
      const tiles = tileDistances(state.world, dist);
      for (const b of buildings) expect(footprintDistance(state.world, b, tiles), `#${b.id} at ${b.x},${b.y}`).toBe(distanceOf(state.world, b, dist));
    }
    expect(buildings.length).toBeGreaterThan(40);
    expect(buildings.some((b) => distanceOf(state.world, b, roadDistances(state.world, [plant])) === UNREACHED)).toBe(true);
  });
});

describe('recomputeUtilities', () => {
  it('without producers nothing has power; demand still counts the consumers in the network', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 10);
    stampBuilding(state, { x: 6, y: 8, kind: 'R', level: 2 });
    const report = recomputeUtilities(state);
    expect(report.power).toMatchObject({ supply: 0, demand: BALANCE.buildings.power.R[2], spare: 0, served: 0 });
    expect(state.world.power.every((v) => v === 0)).toBe(true);
    expect(state.world.water.every((v) => v === 0)).toBe(true);
    expect(state.stats).toMatchObject({ powerSupply: 0, powerDemand: 2, waterSupply: 0, waterDemand: 0 });
  });

  it('a plant with access powers the whole network: empty lots, roads, the highway; nothing outside it', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    const plant = place(state, 'coal_plant', 6, 6); // tiles (6..9, 6..9)
    const { world } = state;
    expect(state.stats.powerSupply).toBe(PLANT.capacity);
    expect(tile(state, 'power', 6, 6)).toBe(1); // the plant itself
    expect(tile(state, 'power', 5, 12)).toBe(1); // road
    expect(tile(state, 'power', 25, HIGHWAY_ROW)).toBe(1); // highway, far along it
    expect(tile(state, 'power', 8, 12)).toBe(1); // 3 tiles off the road
    expect(tile(state, 'power', 9, 12)).toBe(0); // 4 tiles off: no access
    // The working plant shows power on its whole footprint, also on its corner (9, 9) beyond the access radius.
    expect(world.accessNet[idx(world, 9, 9)]).toBe(0);
    const onPlant = (i: number): boolean => {
      const x = i % world.width;
      const y = (i - x) / world.width;
      return x >= plant.x && x < plant.x + plant.w && y >= plant.y && y < plant.y + plant.h;
    };
    for (let i = 0; i < world.power.length; i++) {
      expect(world.power[i], `tile ${i}`).toBe(onPlant(i) || world.accessNet[i] === 1 ? 1 : 0);
    }
    // No pump: water reaches nobody, the plant's tiles included.
    expect(tile(state, 'water', plant.x, plant.y)).toBe(0);
  });

  it('a producer without road access produces nothing', () => {
    const state = blankGame();
    const plant = place(state, 'coal_plant', 20, 20); // ≥ 4 tiles from the highway
    expect(state.world.access[idx(state.world, 20, 20)]).toBe(0);
    expect(state.stats.powerSupply).toBe(0);
    expect(tile(state, 'power', plant.x, plant.y)).toBe(0);
    expect(tile(state, 'power', 5, HIGHWAY_ROW)).toBe(0);
  });

  it('a consumer not connected to the highway gets nothing, even right next to a plant', () => {
    const state = blankGame();
    roadColumn(state, 12, 5, 7); // connects the plant
    place(state, 'coal_plant', 13, 6); // tiles (13..16, 6..9)
    // An isolated road below, with a stage-2 house on it, a few tiles from the plant.
    state.world.road.fill(RoadType.Road, idx(state.world, 15, 12), idx(state.world, 21, 12));
    recomputeRoadNetwork(state.world);
    const house = stampBuilding(state, { x: 15, y: 11, kind: 'R', level: 2 });
    const report = recomputeUtilities(state);

    expect(state.world.access[idx(state.world, house.x, house.y)]).toBe(0);
    expect(tile(state, 'power', house.x, house.y)).toBe(0);
    expect(tile(state, 'power', 18, 12)).toBe(0); // the isolated road
    expect(report.power).toMatchObject({ supply: PLANT.capacity, demand: 0, consumers: 0 });
  });

  describe('shortage', () => {
    // Highway on row 4, a plant at its west end (tiles 0..3, 5..8), a road down column 20. Big I
    // factories (30 power each) in pairs on both sides of the road from row 8 on (the highway is out of
    // their reach), so a pair is equally far from the plant; one more factory right next to the plant
    // goes first.
    function shortageCity(eastFirstAtRow = -1): { state: GameState; pairs: Map<number, [Building, Building]> } {
      const state = blankGame();
      roadColumn(state, 20, 5, 31);
      place(state, 'coal_plant', 0, 5);
      stampBuilding(state, bigI(4, 5));
      const pairs = new Map<number, [Building, Building]>();
      for (let y = 8; y <= 30; y += 2) {
        const sides = y === eastFirstAtRow ? [21, 18] : [18, 21];
        const [a, b] = sides.map((x) => stampBuilding(state, bigI(x, y))) as [Building, Building];
        pairs.set(y, a.x === 18 ? [a, b] : [b, a]);
      }
      // A small shop at the far end: it would fit in what is left, but its turn never comes.
      stampBuilding(state, { x: 23, y: 31, kind: 'C', level: 2 });
      return { state, pairs };
    }

    it('the nearest consumers are served, the farther ones are not; ties go to the lower id', () => {
      const { state, pairs } = shortageCity();
      const report = recomputeUtilities(state);
      // 500 = 30 (next to the plant) + 7 pairs · 60 + 30 + 20 left: the west factory of row 22 (lower
      // id) still fits, its twin does not, and nobody after it is served.
      const shop = BALANCE.buildings.power.C[2];
      expect(report.power).toMatchObject({ supply: 500, demand: 25 * BIG_I_POWER + shop, spare: 0, consumers: 26, served: 16 });
      expect(tile(state, 'power', 4, 5)).toBe(1);
      for (const [y, [west, east]] of pairs) {
        expect(tile(state, 'power', west.x, west.y), `west ${y}`).toBe(y <= 22 ? 1 : 0);
        expect(tile(state, 'power', east.x + 1, east.y + 1), `east ${y}`).toBe(y < 22 ? 1 : 0);
      }
      expect(report.power.firstUnserved).toBe(idx(state.world, 21, 22));
      expect(tile(state, 'power', 23, 31)).toBe(0); // 20 left would cover the shop: served in order only
      // Shortage: no spare capacity, so empty network tiles show no power either; the plant still works.
      expect(tile(state, 'power', 20, 31)).toBe(0);
      expect(tile(state, 'power', 0, 5)).toBe(1);
      expect(spareCapacity(state, 'power')).toBe(0);
    });

    it('swapping the ids of the tied pair swaps who is served; the result does not depend on anything else', () => {
      const { state, pairs } = shortageCity(22);
      recomputeUtilities(state);
      const [west, east] = pairs.get(22)!;
      expect(east.id).toBeLessThan(west.id);
      expect(tile(state, 'power', east.x, east.y)).toBe(1);
      expect(tile(state, 'power', west.x, west.y)).toBe(0);
      const layer = state.world.power.slice();
      recomputeUtilities(state);
      expect(state.world.power).toEqual(layer);
    });
  });

  it('a water pump without power gives no water; with power it serves the stage-3 houses', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 20);
    const pump = place(state, 'water_pump', 6, 15);
    const house = stampBuilding(state, { x: 4, y: 16, kind: 'R', level: 3 });
    recomputeUtilities(state);
    expect(state.stats).toMatchObject({
      powerSupply: 0,
      powerDemand: PUMP.powerUse + BALANCE.buildings.power.R[3],
      waterSupply: 0,
      waterDemand: BALANCE.buildings.water.R[3],
    });
    expect(tile(state, 'power', pump.x, pump.y)).toBe(0);
    expect(tile(state, 'water', pump.x, pump.y)).toBe(0);
    expect(tile(state, 'water', house.x, house.y)).toBe(0);

    place(state, 'coal_plant', 6, 5);
    expect(state.stats).toMatchObject({ powerSupply: PLANT.capacity, waterSupply: PUMP.capacity });
    expect(tile(state, 'power', pump.x, pump.y)).toBe(1);
    expect(tile(state, 'water', pump.x, pump.y)).toBe(1);
    expect(tile(state, 'water', house.x, house.y)).toBe(1);
    expect(tile(state, 'power', house.x, house.y)).toBe(1);
    expect(tile(state, 'water', 7, 20)).toBe(1); // an empty lot in the network
  });

  it('reacts to commands at once: cutting the road link unpowers the street', () => {
    const state = blankGame();
    roadColumn(state, 15, 5, 25);
    place(state, 'coal_plant', 16, 5);
    const house = stampBuilding(state, { x: 16, y: 22, kind: 'R', level: 2 });
    recomputeUtilities(state);
    expect(tile(state, 'power', house.x, house.y)).toBe(1);

    const { ctx } = run(state, { type: 'bulldoze', rect: { x: 15, y: 12, w: 1, h: 1 } });
    expect(tile(state, 'power', house.x, house.y)).toBe(0);
    expect(tile(state, 'power', 16, 5)).toBe(1); // the plant still works on the highway side
    expect(ctx.changes.dirty.tiles.overlays.has(idx(state.world, house.x, house.y))).toBe(true);
    expect(state.stats.powerDemand).toBe(0); // the house left the network
  });

  it('marks exactly the tiles whose power or water changed on the overlays channel', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 8);
    stampPlaceable(state, 'coal_plant', 6, 5);
    const dirty = createDirtySet();
    recomputeUtilities(state, dirty);
    const powered = state.world.power.reduce((n, v) => n + v, 0);
    expect(powered).toBeGreaterThan(0);
    expect(dirty.tiles.overlays.size).toBe(powered);
    const again = createDirtySet();
    recomputeUtilities(state, again);
    expect(again.tiles.overlays.size).toBe(0);
  });

  it('a 2×2 consumer counts from its best footprint tile and shows one value on all four', () => {
    const state = blankGame();
    place(state, 'coal_plant', 0, 5);
    stampBuilding(state, bigI(10, 7)); // row 7 is 3 tiles from the highway, row 8 is out of reach
    recomputeUtilities(state);
    expect(state.world.accessNet[idx(state.world, 10, 8)]).toBe(0);
    for (const [x, y] of [[10, 7], [11, 7], [10, 8], [11, 8]] as const) expect(tile(state, 'power', x, y)).toBe(1);
    expect(tile(state, 'power', 12, 8)).toBe(0);
    expect(state.stats.powerDemand).toBe(BIG_I_POWER);
  });
});

describe('spare capacity', () => {
  it('is supply minus demand, never negative, and reservations take from it until the next recompute', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    place(state, 'coal_plant', 6, 5);
    stampBuilding(state, { x: 4, y: 10, kind: 'C', level: 2 });
    recomputeUtilities(state);
    const use = BALANCE.buildings.power.C[2];
    expect(spareCapacity(state, 'power')).toBe(PLANT.capacity - use);
    expect(spareCapacity(state, 'water')).toBe(0);
    reserveCapacity(state, 'power', 100);
    expect(spareCapacity(state, 'power')).toBe(PLANT.capacity - use - 100);
    reserveCapacity(state, 'power', 1000);
    expect(spareCapacity(state, 'power')).toBe(0);
    recomputeUtilities(state);
    expect(spareCapacity(state, 'power')).toBe(PLANT.capacity - use);
  });
});

describe('monthly system', () => {
  it('runs before the economy: upkeep goes to lastMonth.expenses, stats are fresh', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 8);
    place(state, 'coal_plant', 6, 5); // tiles (6..9, 5..8)
    place(state, 'water_pump', 4, 8);
    closeMonth(state);
    expect(state.economy.lastMonth?.expenses).toMatchObject({ power: PLANT.upkeep, water: PUMP.upkeep });
    expect(state.stats).toMatchObject({ powerSupply: PLANT.capacity, powerDemand: PUMP.powerUse, waterSupply: PUMP.capacity });
  });

  it('warns about a shortage with supply, demand and the first consumer left out, then cools down', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 31);
    place(state, 'coal_plant', 6, HIGHWAY_ROW - 4); // above the highway, clear of the factories
    // 24 big factories: 720 power for 500, and water with no pump at all.
    for (let y = 8; y <= 30; y += 2) for (const x of [3, 6]) stampBuilding(state, bigI(x, y));
    const isShortage = (e: SimEvent): boolean =>
      e.kind === 'notification' && (e.key === 'power_shortage' || e.key === 'water_shortage');
    const shortages = closeMonth(state).filter(isShortage);
    expect(shortages).toEqual([
      {
        kind: 'notification',
        key: 'power_shortage',
        severity: 'warning',
        params: { supply: PLANT.capacity, demand: 24 * BIG_I_POWER },
        // 16 nearest factories are served (rows 8–22), the 17th is the west one of row 24.
        tile: idx(state.world, 3, 24),
      },
      {
        kind: 'notification',
        key: 'water_shortage',
        severity: 'warning',
        params: { supply: 0, demand: 24 * BALANCE.buildings.water.I.big },
        tile: idx(state.world, 3, 8), // nobody is reachable: the lowest id goes first
      },
    ]);
    expect(closeMonth(state).filter(isShortage)).toEqual([]);
  });

  it('the economy of the same month already sees the fresh numbers (utilities run first)', () => {
    // Twins with a factory stamped behind the system's back: one recomputed at once, one not.
    const fresh = blankGame();
    const stale = blankGame();
    for (const state of [fresh, stale]) {
      roadColumn(state, 5, 5, 8);
      stampBuilding(state, bigI(6, 6));
    }
    recomputeUtilities(fresh);
    expect(fresh.stats.powerDemand).toBeGreaterThan(fresh.stats.powerSupply);
    expect(stale.stats.powerDemand).toBe(0);
    closeMonth(fresh);
    closeMonth(stale);
    expect(stale.economy.demand).toEqual(fresh.economy.demand);
    const penalty = computeDemand(fresh, computeStats(fresh)).shortage;
    expect(penalty.R).toBe(BALANCE.demand.shortagePenalty);
  });

  it('notifies nothing while supply covers demand', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 8);
    place(state, 'coal_plant', 6, 5);
    const ctx = newContext();
    utilitiesMonthly(state, ctx);
    expect(ctx.events).toEqual([]);
  });
});

describe('recompute cost', () => {
  it('stays under 3 ms on 128×128 with ~3 000 buildings (soft bound, logged)', () => {
    const size = 128;
    const state = createNewGame({ seed: 1, size });
    const { world } = state;
    world.tree.fill(0);
    world.road.fill(0);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (y === 40) world.road[y * size + x] = RoadType.Highway;
        else if (x % 4 === 0 || y % 4 === 0) world.road[y * size + x] = RoadType.Road;
      }
    }
    // Utilities in a few blocks, then houses, shops and factories of every stage on the free tiles. A
    // 4×4 plant does not fit between roads 4 tiles apart: the road under its footprint is left out.
    const plants = [[1, 1], [61, 61], [121, 121], [1, 121], [121, 1], [61, 1]] as const;
    for (const [x, y] of plants) {
      for (let ty = y; ty < y + PLANT.h; ty++) world.road.fill(0, ty * size + x, ty * size + x + PLANT.w);
    }
    recomputeRoadNetwork(world);
    for (const [x, y] of plants) stampPlaceable(state, 'coal_plant', x, y);
    for (const [x, y] of [[1, 5], [61, 65], [121, 125], [5, 121], [125, 5]] as const) stampBuilding(state, { kind: 'water_pump', x, y });
    const kinds = ['R', 'R', 'C', 'I'] as const;
    let n = 0;
    for (let y = 0; y < size && n < 3000; y++) {
      for (let x = 0; x < size && n < 3000; x++) {
        const i = y * size + x;
        if (world.road[i] !== 0 || world.building[i] !== 0 || (x + y) % 3 === 0) continue;
        stampBuilding(state, { x, y, kind: kinds[n % 4]!, level: ((n % 3) + 1) as 1 | 2 | 3 });
        n += 1;
      }
    }
    expect(state.buildings.length).toBeGreaterThanOrEqual(3000);
    const runs = 30;
    recomputeUtilities(state); // warm-up
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) recomputeUtilities(state, createDirtySet());
    const ms = (performance.now() - t0) / runs;
    const { powerSupply, powerDemand, waterSupply, waterDemand } = state.stats;
    console.info(
      `utilities recompute 128×128, ${state.buildings.length} buildings: ${ms.toFixed(3)} ms ` +
        `(power ${powerDemand}/${powerSupply}, water ${waterDemand}/${waterSupply})`,
    );
    expect(powerSupply).toBe(6 * PLANT.capacity);
    // Soft bound against CI noise; the budget itself (3 ms) is recorded in the T06 notes.
    expect(ms).toBeLessThan(30);
  });
});
