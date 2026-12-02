import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import type { SimEvent } from '../events.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, type UtilityKind } from '../types.ts';
import type { Building, NewBuilding } from '../world/buildings.ts';
import { createDirtySet } from '../world/chunks.ts';
import { idx, PowerCode, PowerLineCode } from '../world/world.ts';
import { isMonthStart } from './clock.ts';
import { stepTick } from './tick.ts';
import { computeDemand, computeStats } from './economy.ts';
import {
  blackoutPhase,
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
  utilitiesSystem,
} from './utilities.ts';

// The coal plant (4×4): 6 000 MWh a month (P3-10); the pump 20 000 m³ for 3 MWh, the tower 2 400 m³ for 1 MWh.
const PLANT = placeableSpec('coal_plant');
const PUMP = placeableSpec('water_pump');
const TOWER = placeableSpec('water_tower');
const BIG_I_POWER = BALANCE.consumption.power.I.big;
const BIG_I_WATER = BALANCE.consumption.water.I.big;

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
  it('R/C/I draw MWh and m³ by zone and stage (AP-08): power from stage 1, water from stage 2; only active buildings draw', () => {
    const b = { kind: 'R', level: 1, w: 1, h: 1, state: 'active' } as const;
    const C = BALANCE.consumption;
    // Stage 1 needs power and draws it; it needs no water and draws none (P3-08, P3-10).
    expect(consumptionOf(b, 'power')).toBe(C.power.R[1]);
    expect(C.power.R[1]).toBeGreaterThan(0);
    expect(consumptionOf(b, 'water')).toBe(0);
    for (const zone of ['R', 'C', 'I'] as const) {
      for (const stage of [1, 2, 3, 'big'] as const) {
        expect(C.power[zone][stage], `${zone} ${stage} power`).toBeGreaterThan(0);
        expect(C.water[zone][stage] > 0, `${zone} ${stage} water`).toBe(stage !== 1);
      }
      // A larger building draws more, never less.
      expect(C.power[zone][1] <= C.power[zone][2] && C.power[zone][2] <= C.power[zone][3] && C.power[zone][3] < C.power[zone].big).toBe(true);
      expect(C.water[zone][2] < C.water[zone][3] && C.water[zone][3] < C.water[zone].big).toBe(true);
    }
    expect(consumptionOf({ ...b, level: 2 }, 'water')).toBe(C.water.R[2]);
    expect(consumptionOf({ ...b, kind: 'I', level: 3 }, 'water')).toBe(C.water.I[3]);
    expect(consumptionOf({ ...b, kind: 'C', level: 3, w: 2, h: 2 }, 'power')).toBe(C.power.C.big);
    expect(consumptionOf({ ...b, level: 3, state: 'construction' }, 'power')).toBe(0);
    expect(consumptionOf({ ...b, level: 3, state: 'abandoned' }, 'water')).toBe(0);
    // A pump draws 3 MWh, a tower 1 (BALANCE §15 P); plants draw nothing.
    expect(consumptionOf({ ...b, kind: 'water_pump' }, 'power')).toBe(3);
    expect(consumptionOf({ ...b, kind: 'water_tower' }, 'power')).toBe(1);
    expect(consumptionOf({ ...b, kind: 'water_pump' }, 'water')).toBe(0);
    expect(consumptionOf({ ...b, kind: 'coal_plant', w: PLANT.w, h: PLANT.h }, 'power')).toBe(0);
    // The ordinances' factor multiplies every consumer.
    expect(consumptionOf({ ...b, kind: 'I', level: 3 }, 'power', 0.9)).toBeCloseTo(0.9 * C.power.I[3], 10);
  });

  it('Power Conservation takes 10% off every power consumer, Water Conservation off water; the networks follow at once', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    place(state, 'coal_plant', 6, 5);
    place(state, 'water_pump', 4, 9);
    for (let y = 6; y <= 12; y++) stampBuilding(state, { x: 3, y, kind: 'C', level: 3 });
    recomputeUtilities(state);
    const power = state.stats.powerDemand;
    const water = state.stats.waterDemand;
    expect(power).toBe(7 * BALANCE.consumption.power.C[3] + PUMP.powerUse);
    expect(water).toBe(7 * BALANCE.consumption.water.C[3]);
    state.tick = 40; // ordinances are offered from the second month
    expect(run(state, { type: 'enactOrdinance', id: 'power_saving' }).result.ok).toBe(true);
    expect(state.stats.powerDemand).toBeCloseTo(0.9 * power, 9);
    expect(state.stats.waterDemand).toBe(water);
    expect(run(state, { type: 'enactOrdinance', id: 'water_saving' }).result.ok).toBe(true);
    expect(state.stats.waterDemand).toBeCloseTo(0.9 * water, 9);
    expect(run(state, { type: 'repealOrdinance', id: 'power_saving' }).result.ok).toBe(true);
    expect(state.stats.powerDemand).toBeCloseTo(power, 9);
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
    expect(report.power).toMatchObject({ supply: 0, demand: BALANCE.consumption.power.R[2], spare: 0, served: 0, blackout: null });
    expect(state.world.power.every((v) => v === 0)).toBe(true);
    expect(state.world.water.every((v) => v === 0)).toBe(true);
    expect(state.stats).toMatchObject({
      powerSupply: 0,
      powerDemand: BALANCE.consumption.power.R[2],
      waterSupply: 0,
      waterDemand: BALANCE.consumption.water.R[2],
    });
  });

  it('a plant with road access powers what lies within 4 tiles of it (P4-01): empty land, roads, the highway; nothing farther', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    const plant = place(state, 'coal_plant', 6, 6); // tiles (6..9, 6..9)
    const { world } = state;
    expect(state.stats.powerSupply).toBe(PLANT.capacity);
    expect(tile(state, 'power', 6, 6)).toBe(PowerCode.On); // the plant itself
    expect(tile(state, 'power', 5, 12)).toBe(PowerCode.On); // a road 3 tiles below it
    expect(tile(state, 'power', 13, 13)).toBe(PowerCode.On); // bare land 4 tiles off its corner
    expect(tile(state, 'power', 14, 9)).toBe(PowerCode.None); // 5 tiles off
    expect(tile(state, 'power', 5, 14)).toBe(PowerCode.None); // the road goes on, the power does not
    expect(tile(state, 'power', 25, HIGHWAY_ROW)).toBe(PowerCode.None); // the highway far along it
    // Exactly the square of 4 around the footprint.
    for (let i = 0; i < world.power.length; i++) {
      const x = i % world.width;
      const y = (i - x) / world.width;
      const d = Math.max(Math.max(0, plant.x - x, x - (plant.x + plant.w - 1)), Math.max(0, plant.y - y, y - (plant.y + plant.h - 1)));
      expect(world.power[i], `tile ${x},${y}`).toBe(d <= 4 ? PowerCode.On : PowerCode.None);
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

  it('a building near a plant gets power without any road (P4-01): roads neither carry it nor are needed for it', () => {
    const state = blankGame();
    roadColumn(state, 12, 5, 7); // the plant's road access
    place(state, 'coal_plant', 13, 6); // tiles (13..16, 6..9)
    // An isolated road below, with a stage-2 house on it, a few tiles from the plant.
    state.world.road.fill(RoadType.Road, idx(state.world, 15, 12), idx(state.world, 21, 12));
    recomputeRoadNetwork(state.world);
    const house = stampBuilding(state, { x: 15, y: 11, kind: 'R', level: 2 });
    const report = recomputeUtilities(state);

    expect(state.world.access[idx(state.world, house.x, house.y)]).toBe(0);
    expect(tile(state, 'power', house.x, house.y)).toBe(PowerCode.On);
    expect(report.power).toMatchObject({ supply: PLANT.capacity, demand: BALANCE.consumption.power.R[2], consumers: 1, served: 1 });
    expect(report.grids).toHaveLength(1);
  });

  describe('water shortage: the farthest go dry', () => {
    // Highway on row 4, a water tower at its west end (0, 5) and the coal plant in the top-right corner for its
    // power, a road down column 20. Big I factories (360 m³ each) in pairs on both sides of the road from row 8 on
    // (the highway is out of their reach), so a pair is equally far from the tower; one more factory near the tower
    // goes first.
    function shortageCity(eastFirstAtRow = -1): { state: GameState; pairs: Map<number, [Building, Building]> } {
      const state = blankGame();
      roadColumn(state, 20, 5, 31);
      stampPlant(state);
      place(state, 'water_tower', 0, 5);
      stampBuilding(state, bigI(4, 5));
      const pairs = new Map<number, [Building, Building]>();
      for (let y = 8; y <= 30; y += 2) {
        const sides = y === eastFirstAtRow ? [21, 18] : [18, 21];
        const [a, b] = sides.map((x) => stampBuilding(state, bigI(x, y))) as [Building, Building];
        pairs.set(y, a.x === 18 ? [a, b] : [b, a]);
      }
      // A small shop at the far end: it would fit in what is left, but its turn never comes.
      stampBuilding(state, { x: 23, y: 31, kind: 'C', level: 2 });
      // Power by lines from the plant (P4-01): the tower and every factory get it.
      wire(state);
      return { state, pairs };
    }

    it('the nearest consumers are served, the farther ones are not; ties go to the lower id', () => {
      const { state, pairs } = shortageCity();
      const report = recomputeUtilities(state);
      // 2 400 = 360 (near the tower) + 2 pairs · 720 + 360 + 240 left: the west factory of row 12 (lower id) still
      // fits, its twin does not, and nobody after it is served.
      const shop = BALANCE.consumption.water.C[2];
      expect(report.water).toMatchObject({ supply: TOWER.capacity, demand: 25 * BIG_I_WATER + shop, spare: 0, consumers: 26, served: 6, blackout: null });
      // Power covers everyone: the tower pumps.
      expect(report.power.demand).toBeLessThan(report.power.supply);
      expect(tile(state, 'water', 4, 5)).toBe(1);
      for (const [y, [west, east]] of pairs) {
        expect(tile(state, 'water', west.x, west.y), `west ${y}`).toBe(y <= 12 ? 1 : 0);
        expect(tile(state, 'water', east.x + 1, east.y + 1), `east ${y}`).toBe(y < 12 ? 1 : 0);
      }
      expect(report.water.firstUnserved).toBe(idx(state.world, 21, 12));
      expect(tile(state, 'water', 23, 31)).toBe(0); // 240 left would cover the shop: served in order only
      // Shortage: no spare capacity, so empty network tiles show no water either; the tower still works.
      expect(tile(state, 'water', 20, 31)).toBe(0);
      expect(tile(state, 'water', 0, 5)).toBe(1);
      expect(spareCapacity(state, 'water', { x: 0, y: 0 })).toBe(0);
    });

    it('swapping the ids of the tied pair swaps who is served; the result does not depend on anything else', () => {
      const { state, pairs } = shortageCity(12);
      recomputeUtilities(state);
      const [west, east] = pairs.get(12)!;
      expect(east.id).toBeLessThan(west.id);
      expect(tile(state, 'water', east.x, east.y)).toBe(1);
      expect(tile(state, 'water', west.x, west.y)).toBe(0);
      const layer = state.world.water.slice();
      recomputeUtilities(state);
      expect(state.world.water).toEqual(layer);
    });
  });

  describe('rolling blackout (BALANCE §14 P, AP-24)', () => {
    /**
     * A town at the highway of a blank map: stage-1 houses (1 MWh) on every free tile of rows 1–3 and 5–7 and a wind
     * turbine (200 MWh) at (0, 3): 190 houses. At `funding` 85 % it makes 170 MWh: ~90 % of the 190 they draw.
     */
    function blackoutTown(funding = 85, pump = false): { state: GameState; houses: Building[]; turbine: Building } {
      const state = blankGame();
      const turbine = stampPlaceable(state, 'wind_turbine', 0, 3, { funding });
      if (pump) stampPlaceable(state, 'water_pump', 0, 1);
      const houses: Building[] = [];
      for (const y of [1, 2, 3, 5, 6, 7]) {
        for (let x = 0; x < state.world.width; x++) {
          if (state.world.building[idx(state.world, x, y)] === 0) houses.push(stampBuilding(state, { x, y }));
        }
      }
      return { state, houses, turbine };
    }

    /** Recomputes the networks in the middle of month `m` and returns which houses are dark. */
    function darkIn(state: GameState, houses: readonly Building[], m: number): Set<number> {
      state.tick = m * 30 + 10;
      recomputeUtilities(state);
      return new Set(houses.filter((h) => tile(state, 'power', h.x, h.y) !== PowerCode.On).map((h) => h.id));
    }

    it('a shortfall darkens a part of the city as large as the shortfall at least; the rest draws no more than the plants make', () => {
      const { state, houses } = blackoutTown();
      expect(houses).toHaveLength(190);
      state.tick = 10;
      const report = recomputeUtilities(state);
      expect(report.power).toMatchObject({ supply: 170, demand: 190, spare: 0 });
      const blackout = report.power.blackout!;
      expect(blackout.month).toBe(0);
      expect(blackout.cut).toBeGreaterThanOrEqual(20);
      // Arcs of 1 MWh: the window of 20 meets 20 or 21 of them.
      expect(blackout.dark === 20 || blackout.dark === 21).toBe(true);
      expect(report.power.served).toBe(190 - blackout.dark);
      expect(report.power.served * 1).toBeLessThanOrEqual(report.power.supply);
      // The dark part is one run of the ring (by anchor tile): consecutive tiles, not scattered houses.
      const dark = houses.filter((h) => tile(state, 'power', h.x, h.y) === PowerCode.Short);
      expect(dark).toHaveLength(blackout.dark);
      const order = houses.map((h) => h.y * state.world.width + h.x).sort((a, b) => a - b);
      const positions = dark.map((h) => order.indexOf(h.y * state.world.width + h.x)).sort((a, b) => a - b);
      const runs = positions.filter((p, k) => k === 0 || positions[k - 1] !== p - 1).length;
      expect(runs).toBeLessThanOrEqual(2); // one run, or two when the window wraps past the ring's end
      // The turbine works; the grid has no power to spare, so tiles in its reach show it (P4-01).
      expect(tile(state, 'power', 0, 3)).toBe(PowerCode.On);
      expect(spareCapacity(state, 'power', { x: 0, y: 3 })).toBe(0);
      expect(tile(state, 'power', 10, 9)).toBe(PowerCode.Short);
    });

    it('at 90% of demand for 12 months no building is dark two months in a row, and the dark part moves every month', () => {
      const { state, houses } = blackoutTown();
      const streak = new Map<number, number>();
      let longest = 0;
      const everDark = new Set<number>();
      let previous = new Set<number>();
      for (let m = 0; m < 12; m++) {
        const dark = darkIn(state, houses, m);
        expect(dark.size).toBeGreaterThanOrEqual(20);
        for (const h of houses) {
          const n = dark.has(h.id) ? (streak.get(h.id) ?? 0) + 1 : 0;
          streak.set(h.id, n);
          longest = Math.max(longest, n);
        }
        // Another part every month: the windows of two months in a row do not meet (the stride, 0.618 of the ring).
        if (m > 0) expect([...dark].some((id) => previous.has(id)), `month ${m}`).toBe(false);
        for (const id of dark) everDark.add(id);
        previous = dark;
      }
      expect(longest).toBe(1); // the criterion (PLAN §6, P3-10): at most 2
      // Over a year the burden is spread: 12 windows of ~20 out of 190 — more than half the town took a turn.
      expect(everDark.size).toBeGreaterThan(houses.length / 2);
    });

    it('also with the real monthly step: a year at 90% leaves no house dark two months in a row, and a notification says so', () => {
      const { state, houses } = blackoutTown();
      recomputeUtilities(state);
      const streak = new Map<number, number>();
      let longest = 0;
      const notified: SimEvent[] = [];
      for (let m = 0; m < 12; m++) {
        do notified.push(...stepTick(state, [], [utilitiesSystem]).events.filter((e) => e.kind === 'notification'));
        while (!isMonthStart(state.tick));
        for (const h of houses) {
          const n = tile(state, 'power', h.x, h.y) !== PowerCode.On ? (streak.get(h.id) ?? 0) + 1 : 0;
          streak.set(h.id, n);
          longest = Math.max(longest, n);
        }
      }
      expect(longest).toBeLessThanOrEqual(1);
      // The first close warns (then the cooldown keeps it quiet for 6 months): a blackout, not "no power".
      expect(notified[0]).toMatchObject({ key: 'rolling_blackout', params: { supply: 170, demand: 190 } });
      expect(notified.filter((e) => e.kind === 'notification' && e.key === 'rolling_blackout')).toHaveLength(2);
      expect(notified.some((e) => e.kind === 'notification' && e.key === 'power_shortage')).toBe(false);
    });

    it('is a pure function of the city and the month: the same month gives the same dark part, twins agree', () => {
      const a = blackoutTown();
      const b = blackoutTown();
      for (const m of [0, 1, 7, 35, 120]) {
        const darkA = darkIn(a.state, a.houses, m);
        expect(darkIn(b.state, b.houses, m)).toEqual(darkA);
        // Again in the same month (a command mid-month recomputes): the same houses.
        expect(darkIn(a.state, a.houses, m)).toEqual(darkA);
        expect(a.state.world.power).toEqual(b.state.world.power);
      }
      // The phase is frac(m · stride): month 0 starts the ring, the next ones move 0.618 of it each time.
      expect(blackoutPhase(0)).toBe(0);
      expect(blackoutPhase(1)).toBeCloseTo(0.618034, 6);
      expect(blackoutPhase(2)).toBeCloseTo(0.236068, 6);
      // A month close recomputes for the coming month: on the last day of month 0 the window is month 1's.
      a.state.tick = 29;
      expect(recomputeUtilities(a.state).power.blackout?.month).toBe(1);
    });

    it('a pump in the dark part pumps nothing that month (BALANCE §14 P: the water goes with it)', () => {
      // The pump on the first lot of the ring: month 0's window starts there.
      const { state } = blackoutTown(85, true);
      const pump = state.buildings.find((b) => b.kind === 'water_pump')!;
      state.tick = 10;
      const report = recomputeUtilities(state);
      expect(tile(state, 'power', pump.x, pump.y)).toBe(PowerCode.Short);
      expect(report.water.supply).toBe(0);
      expect(tile(state, 'water', pump.x, pump.y)).toBe(0);
      // The next month its part is lit again and it pumps.
      state.tick = 40;
      const next = recomputeUtilities(state);
      expect(tile(state, 'power', pump.x, pump.y)).toBe(1);
      expect(next.water.supply).toBe(PUMP.capacity);
    });
  });

  describe('output by funding (AP-17)', () => {
    it('a coal plant at 50% makes 3 000 MWh, at 120% no more than 6 000, at 0% nothing and does not work', () => {
      const state = blankGame();
      roadColumn(state, 5, 5, 12);
      const plant = place(state, 'coal_plant', 6, 5);
      expect(state.stats.powerSupply).toBe(6000);
      expect(run(state, { type: 'setBuildingFunding', id: plant.id, funding: 50 }).result.ok).toBe(true);
      // The networks follow at once.
      expect(state.stats.powerSupply).toBe(3000);
      expect(run(state, { type: 'setBuildingFunding', id: plant.id, funding: 120 }).result.ok).toBe(true);
      expect(state.stats.powerSupply).toBe(6000);
      expect(run(state, { type: 'setBuildingFunding', id: plant.id, funding: 55 }).result.ok).toBe(true);
      expect(state.stats.powerSupply).toBe(3300);
      expect(run(state, { type: 'setBuildingFunding', id: plant.id, funding: 0 }).result.ok).toBe(true);
      expect(state.stats.powerSupply).toBe(0);
      expect(tile(state, 'power', plant.x, plant.y)).toBe(0);
      expect(tile(state, 'power', 5, 12)).toBe(0);
    });

    it('every power plant and water building gives its SC4 output; the waste-to-energy plant gives its `output`', () => {
      const outputs: Record<string, number> = { wind_turbine: 200, gas_plant: 3000, coal_plant: 6000, oil_plant: 7000, water_tower: 2400, water_pump: 20000 };
      for (const [kind, output] of Object.entries(outputs)) {
        const state = blankGame();
        roadColumn(state, 5, 5, 12);
        const water = kind.startsWith('water');
        if (water) place(state, 'coal_plant', 6, 5);
        if (water) place(state, kind as UtilityKind, 4, 10);
        else place(state, kind as UtilityKind, 6, 5);
        expect(water ? state.stats.waterSupply : state.stats.powerSupply, kind).toBe(output);
      }
      const state = blankGame();
      roadColumn(state, 5, 5, 12);
      const wte = stampPlaceable(state, 'waste_to_energy', 6, 5, { output: 1140 });
      expect(recomputeUtilities(state).power).toMatchObject({ supply: 1140, producers: 1 });
      wte.output = 0;
      expect(recomputeUtilities(state).power).toMatchObject({ supply: 0, producers: 0 });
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
      powerDemand: PUMP.powerUse + BALANCE.consumption.power.R[3],
      waterSupply: 0,
      waterDemand: BALANCE.consumption.water.R[3],
    });
    expect(tile(state, 'power', pump.x, pump.y)).toBe(0);
    expect(tile(state, 'water', pump.x, pump.y)).toBe(0);
    expect(tile(state, 'water', house.x, house.y)).toBe(0);

    place(state, 'coal_plant', 6, 5);
    // The plant (6..9, 5..8) is 7 rows above the pump: its own grid until a line joins them (P4-01).
    expect(state.stats).toMatchObject({ powerSupply: PLANT.capacity, waterSupply: 0 });
    expect(run(state, { type: 'buildPowerLine', path: [9, 10, 11, 12].map((y) => ({ x: 7, y })) }).result.ok).toBe(true);
    expect(state.stats).toMatchObject({ powerSupply: PLANT.capacity, waterSupply: PUMP.capacity });
    expect(tile(state, 'power', pump.x, pump.y)).toBe(1);
    expect(tile(state, 'water', pump.x, pump.y)).toBe(1);
    expect(tile(state, 'water', house.x, house.y)).toBe(1);
    expect(tile(state, 'power', house.x, house.y)).toBe(1);
    expect(tile(state, 'water', 7, 20)).toBe(1); // an empty lot in the network
  });

  it('reacts to commands at once: bulldozing a line tile cuts the grid in two', () => {
    const state = blankGame();
    roadColumn(state, 15, 5, 25);
    place(state, 'coal_plant', 16, 5); // tiles (16..19, 5..8)
    const house = stampBuilding(state, { x: 16, y: 22, kind: 'R', level: 2 });
    const path = Array.from({ length: 13 }, (_, k) => ({ x: 17, y: 9 + k })); // (17, 9..21)
    expect(run(state, { type: 'buildPowerLine', path }).result.ok).toBe(true);
    expect(tile(state, 'power', house.x, house.y)).toBe(PowerCode.On);
    expect(state.stats.powerGrids).toHaveLength(1);

    // Two tiles out of the middle leave a gap of 2 + 1: still one grid (power jumps 3). Five make it two.
    run(state, { type: 'bulldoze', rect: { x: 17, y: 14, w: 1, h: 2 } });
    expect(tile(state, 'power', house.x, house.y)).toBe(PowerCode.On);
    const { ctx } = run(state, { type: 'bulldoze', rect: { x: 17, y: 12, w: 1, h: 6 } });
    expect(tile(state, 'power', house.x, house.y)).toBe(PowerCode.None);
    expect(tile(state, 'power', 16, 5)).toBe(PowerCode.On); // the plant still works
    expect(ctx.changes.dirty.tiles.overlays.has(idx(state.world, house.x, house.y))).toBe(true);
    expect(state.stats.powerGrids).toHaveLength(2);
    expect(state.stats.powerGrids[1]).toEqual({ supply: 0, demand: BALANCE.consumption.power.R[2] });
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

  it('a 2×2 consumer is one conductor: one value on all four tiles, and power reaches 4 tiles from each of them', () => {
    const state = blankGame();
    place(state, 'coal_plant', 0, 5); // tiles (0..3, 5..8)
    stampBuilding(state, bigI(7, 7)); // (7..8, 7..8): 4 tiles from the plant
    recomputeUtilities(state);
    for (const [x, y] of [[7, 7], [8, 7], [7, 8], [8, 8]] as const) expect(tile(state, 'power', x, y)).toBe(PowerCode.On);
    expect(tile(state, 'power', 12, 12)).toBe(PowerCode.On); // 4 off the factory, 9 off the plant
    expect(tile(state, 'power', 13, 8)).toBe(PowerCode.None);
    expect(state.stats.powerDemand).toBe(BIG_I_POWER);
    expect(state.stats.powerGrids).toEqual([{ supply: PLANT.capacity, demand: BIG_I_POWER }]);
  });
});

describe('spare capacity', () => {
  it('is supply minus demand, never negative, and reservations take from it until the next recompute', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    place(state, 'coal_plant', 6, 5);
    stampBuilding(state, { x: 4, y: 10, kind: 'C', level: 2 });
    recomputeUtilities(state);
    const use = BALANCE.consumption.power.C[2];
    const shop = { x: 4, y: 10 };
    expect(spareCapacity(state, 'power', shop)).toBe(PLANT.capacity - use);
    expect(spareCapacity(state, 'water', shop)).toBe(0);
    reserveCapacity(state, 'power', 100, shop);
    expect(spareCapacity(state, 'power', shop)).toBe(PLANT.capacity - use - 100);
    expect(state.stats.powerDemand).toBe(use + 100); // the city total follows its grids
    reserveCapacity(state, 'power', 10000, shop);
    expect(spareCapacity(state, 'power', shop)).toBe(0);
    recomputeUtilities(state);
    expect(spareCapacity(state, 'power', shop)).toBe(PLANT.capacity - use);
    // A tile off every grid has no spare power, whatever the city makes.
    expect(spareCapacity(state, 'power', { x: 30, y: 30 })).toBe(0);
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
    // A wind turbine above the highway: 200 MWh for 24 big factories (672 MWh) — a rolling blackout — and water with no pump at all.
    place(state, 'wind_turbine', 6, HIGHWAY_ROW - 2);
    for (let y = 8; y <= 30; y += 2) for (const x of [3, 6]) stampBuilding(state, bigI(x, y));
    // A short line below the highway joins the turbine (6, 2) and the factories from row 8 into one grid (P4-01).
    expect(run(state, { type: 'buildPowerLine', path: [5, 6].map((y) => ({ x: 7, y })) }).result.ok).toBe(true);
    const isShortage = (e: SimEvent): boolean =>
      e.kind === 'notification' && (e.key === 'power_shortage' || e.key === 'rolling_blackout' || e.key === 'water_shortage');
    const events = closeMonth(state).filter(isShortage);
    expect(events).toHaveLength(2);
    const [power, water] = events;
    // The close recomputes for the coming month 1: its window starts at 0.618 of the ring and darkens 472 MWh or more.
    expect(power).toMatchObject({ kind: 'notification', key: 'rolling_blackout', severity: 'warning', params: { supply: 200, demand: 24 * BIG_I_POWER, grids: 1 } });
    if (power?.kind !== 'notification') throw new Error('no notification');
    // Arcs of 28 MWh: the window [415.3, 887.3) of the 672 ring meets arcs 14–23 and, wrapped, 0–7 — 18 factories.
    expect(power.params.buildings).toBe(18);
    expect(Number(power.params.cut)).toBeGreaterThanOrEqual(472);
    expect(water).toEqual({
      kind: 'notification',
      key: 'water_shortage',
      severity: 'warning',
      params: { supply: 0, demand: 24 * BIG_I_WATER },
      tile: idx(state.world, 3, 8), // nobody is reachable: the lowest id goes first
    });
    expect(closeMonth(state).filter(isShortage)).toEqual([]);
  });

  it('without a working plant the shortage is "no power", not a blackout', () => {
    const state = blankGame();
    roadColumn(state, 5, 5, 12);
    stampBuilding(state, bigI(6, 8));
    const ctx = newContext();
    utilitiesMonthly(state, ctx);
    expect(ctx.events).toMatchObject([{ kind: 'notification', key: 'power_shortage', params: { demand: BIG_I_POWER, buildings: 1, grids: 1 } }, { key: 'water_shortage' }]);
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
    // ~3 000 buildings draw far less than six coal plants make (one coal plant covers a city of ~30 000, AP-08).
    expect(powerDemand).toBeLessThan(powerSupply);
    // Soft bound against CI noise; the budget itself (3 ms) is recorded in the T06 notes.
    expect(ms).toBeLessThan(30);
  });
});
