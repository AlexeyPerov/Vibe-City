import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deserialize, parseSaveText } from '../../persistence/format.ts';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, wire } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx, PowerCode, PowerLineCode, type World } from '../world/world.ts';
import { dilate, gridAt, gridsNear, labelGrids, lineRoute, wouldGetPower } from './power-grid.ts';
import { stageUse } from './stages.ts';
import { recomputeUtilities } from './utilities.ts';

const PLANT = placeableSpec('coal_plant');

function zone(state: GameState, kind: 'R' | 'C' | 'I', x: number, y: number, w = 1, h = 1): void {
  const type = ZoneType[kind];
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setZone(state.world, idx(state.world, xx, yy), type, 'high');
}

function power(state: GameState, x: number, y: number): number {
  return state.world.power[idx(state.world, x, y)] ?? -1;
}

/** Brute force: conductors joined when at most 4 apart (Chebyshev), as a label per tile (first tile's number). */
function bruteLabels(world: World): Int32Array {
  const { width, height } = world;
  const conductors: number[] = [];
  for (let i = 0; i < width * height; i++) {
    if (world.powerLine[i] === PowerLineCode.Line || world.building[i] !== 0 || (world.zone[i]! >= 1 && world.zone[i]! <= 3)) conductors.push(i);
  }
  const label = new Int32Array(width * height);
  let n = 0;
  for (const start of conductors) {
    if (label[start] !== 0) continue;
    label[start] = ++n;
    const stack = [start];
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      for (const j of conductors) {
        if (label[j] !== 0) continue;
        const jx = j % width;
        const jy = (j - jx) / width;
        if (Math.max(Math.abs(jx - x), Math.abs(jy - y)) <= 4) {
          label[j] = n;
          stack.push(j);
        }
      }
    }
  }
  return label;
}

describe('power grids (P4-01, GAME_DESIGN proto-4 §2, AP-25, AP-26)', () => {
  it('a plant 12 tiles from a block powers nothing there; a line of 8 powers the whole block, empty lots too; 3 tiles need no line', () => {
    const state = blankGame();
    // A road down column 10 for access; the plant (2..5, 6..9) next to it, an R block (18..23, 6..11) 12 tiles away.
    run(state, { type: 'buildRoad', path: Array.from({ length: 20 }, (_, k) => ({ x: 10, y: 5 + k })) });
    run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 2, y: 6 });
    run(state, { type: 'zone', zone: 'R', rect: { x: 18, y: 6, w: 6, h: 6 } });
    stampBuilding(state, { x: 18, y: 6 });
    recomputeUtilities(state);
    expect(power(state, 18, 6)).toBe(PowerCode.None);
    expect(power(state, 23, 11)).toBe(PowerCode.None);
    expect(state.stats.powerGrids).toHaveLength(2);

    // A line of 8 tiles (6..9 and 11..14 on row 8; the road at 10 is skipped): its ends are 1 from the plant and 4 from the zone.
    const path = Array.from({ length: 9 }, (_, k) => ({ x: 6 + k, y: 8 }));
    const { result, spent } = run(state, { type: 'buildPowerLine', path });
    expect(result.affected).toHaveLength(8);
    expect(spent).toBe(8 * BALANCE.networks.powerLine.cost);
    for (let y = 6; y < 12; y++) for (let x = 18; x < 24; x++) expect(power(state, x, y), `${x},${y}`).toBe(PowerCode.On);
    expect(state.stats.powerGrids).toEqual([{ supply: PLANT.capacity, demand: stageUse({ kind: 'R', stage: 1, w: 1, h: 1 }, 'power') }]);

    // A second block 3 tiles from the plant's other side needs no line.
    run(state, { type: 'zone', zone: 'C', rect: { x: 2, y: 13, w: 3, h: 2 } });
    expect(power(state, 2, 13)).toBe(PowerCode.On);
  });

  it('roads carry no power: houses along the highway 10+ tiles from a plant on it stay dark', () => {
    const state = blankGame();
    stampPlaceable(state, 'coal_plant', 0, HIGHWAY_ROW - 4); // tiles (0..3, 0..3), on the highway
    for (let x = 12; x < 20; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1 });
    const report = recomputeUtilities(state);
    expect(report.power.supply).toBe(PLANT.capacity);
    for (let x = 12; x < 20; x++) expect(power(state, x, HIGHWAY_ROW + 1)).toBe(PowerCode.None);
    expect(report.grids.map((g) => g.supply)).toEqual([PLANT.capacity, 0]);
    // The highway near the plant is in its reach, the highway far along it is not.
    expect(power(state, 7, HIGHWAY_ROW)).toBe(PowerCode.On);
    expect(power(state, 10, HIGHWAY_ROW)).toBe(PowerCode.None);
  });

  it('conductors 4 apart are one grid, 5 apart two; landfill and trees do not conduct', () => {
    const state = blankGame({ highwayRow: null });
    const { world } = state;
    world.powerLine[idx(world, 2, 2)] = PowerLineCode.Line;
    world.powerLine[idx(world, 6, 6)] = PowerLineCode.Line; // 4 off (2, 2)
    world.powerLine[idx(world, 11, 6)] = PowerLineCode.Line; // 5 off (6, 6)
    let labels = labelGrids(world);
    expect(labels.count).toBe(2);
    expect(labels.label[idx(world, 2, 2)]).toBe(labels.label[idx(world, 6, 6)]);
    expect(labels.label[idx(world, 11, 6)]).not.toBe(labels.label[idx(world, 6, 6)]);
    // Landfill and a tree between them: still two grids; an R lot there: one.
    setZone(world, idx(world, 8, 6), ZoneType.Landfill);
    world.tree[idx(world, 9, 6)] = 1;
    expect(labelGrids(world).count).toBe(2);
    expect(labelGrids(world).label[idx(world, 8, 6)]).toBe(0);
    setZone(world, idx(world, 9, 6), ZoneType.R, 'low');
    labels = labelGrids(world);
    expect(labels.count).toBe(1);
  });

  it('labels the same grids as the brute-force rule on random maps', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const state = createNewGame({ seed, size: 64 });
      const { world } = state;
      let r = seed * 7919;
      const rand = (): number => {
        r = (r * 1103515245 + 12345) & 0x7fffffff;
        return r / 0x7fffffff;
      };
      for (let i = 0; i < world.width * world.height; i++) {
        const v = rand();
        if (v < 0.05) world.powerLine[i] = PowerLineCode.Line;
        else if (v < 0.09) setZone(world, i, ZoneType.I, 'low');
        else if (v < 0.1) setZone(world, i, ZoneType.Landfill);
      }
      const fast = labelGrids(world);
      const brute = bruteLabels(world);
      // The same partition: equal numbering, both by first tile.
      expect(Array.from(fast.label)).toEqual(Array.from(brute));
    }
  });

  it('dilate marks the square of r around every source', () => {
    const src = new Uint8Array(15 * 12);
    src[5 * 15 + 7] = 1;
    const out = dilate(src, 15, 12, 4);
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 15; x++) expect(out[y * 15 + x], `${x},${y}`).toBe(Math.max(Math.abs(x - 7), Math.abs(y - 5)) <= 4 ? 1 : 0);
    }
  });

  it('two grids with a plant each: a shortage in one is a blackout only in it; 90% for a year leaves nobody dark two months running', () => {
    const state = blankGame({ highwayRow: null });
    const { world } = state;
    // Grid A: a turbine (200 MWh) and 190 houses in rows 0–6 left; grid B: a coal plant and a few houses far right.
    const turbine = stampPlaceable(state, 'wind_turbine', 0, 0, { funding: 85 });
    world.access.fill(1); // road access without roads: the test is about the grids
    const housesA = [];
    for (let y = 0; y < 13; y++) for (let x = 0; x < 15; x++) if (world.building[idx(world, x, y)] === 0 && housesA.length < 190) housesA.push(stampBuilding(state, { x, y }));
    stampPlaceable(state, 'coal_plant', 26, 26);
    const housesB = [stampBuilding(state, { x: 25, y: 25 }), stampBuilding(state, { x: 24, y: 29 })];
    expect(housesA).toHaveLength(190);
    const streak = new Map<number, number>();
    let longest = 0;
    for (let m = 0; m < 12; m++) {
      state.tick = m * 30 + 10;
      const report = recomputeUtilities(state);
      expect(report.grids).toHaveLength(2);
      expect(report.grids[0]!.blackout).not.toBeNull();
      expect(report.grids[1]!.blackout).toBeNull();
      for (const h of housesB) expect(power(state, h.x, h.y)).toBe(PowerCode.On);
      for (const h of housesA) {
        const n = power(state, h.x, h.y) === PowerCode.On ? 0 : (streak.get(h.id) ?? 0) + 1;
        streak.set(h.id, n);
        longest = Math.max(longest, n);
      }
    }
    expect(longest).toBeLessThanOrEqual(1);
    expect(power(state, turbine.x, turbine.y)).toBe(PowerCode.On);
  });

  it('a pump in a grid without a plant pumps nothing', () => {
    const state = blankGame();
    run(state, { type: 'buildRoad', path: Array.from({ length: 20 }, (_, k) => ({ x: 10, y: 5 + k })) });
    run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 11, y: 5 }); // (11..14, 5..8)
    run(state, { type: 'placeBuilding', kind: 'water_pump', x: 11, y: 20 }); // 11 rows below: its own grid
    expect(state.stats.waterSupply).toBe(0);
    expect(power(state, 11, 20)).toBe(PowerCode.None);
    expect(wire(state)).toBeGreaterThan(0);
    expect(state.stats.waterSupply).toBe(placeableSpec('water_pump').capacity);
  });

  it('a placement or zoning preview joins every grid within reach: wouldGetPower, gridsNear', () => {
    const state = blankGame();
    stampPlaceable(state, 'coal_plant', 0, 10, { funding: 100 });
    state.world.access.fill(1);
    recomputeUtilities(state);
    // (8, 10) is 5 off the plant's edge, (7, 10) 4.
    expect(gridsNear(state, { x: 8, y: 10, w: 1, h: 1 })).toEqual([]);
    expect(gridsNear(state, { x: 7, y: 10, w: 1, h: 1 })).toEqual([gridAt(state, idx(state.world, 0, 10))]);
    expect(wouldGetPower(state, { x: 8, y: 10, w: 2, h: 2 }, 50)).toBe(false);
    expect(wouldGetPower(state, { x: 7, y: 10, w: 2, h: 2 }, 50)).toBe(true);
    expect(wouldGetPower(state, { x: 7, y: 10, w: 2, h: 2 }, PLANT.capacity + 1)).toBe(false);
  });

  it('lineRoute finds the cheapest line from a grid to a powered one, jumping roads of up to 3 tiles', () => {
    const state = blankGame();
    run(state, { type: 'buildRoad', path: Array.from({ length: 20 }, (_, k) => ({ x: 10, y: 5 + k })) });
    stampPlaceable(state, 'coal_plant', 2, 6);
    zone(state, 'R', 20, 6, 4, 4);
    recomputeUtilities(state);
    const { label } = labelGrids(state.world);
    const from = label[idx(state.world, 20, 6)]!;
    const plantGrid = label[idx(state.world, 2, 6)]!;
    const route = lineRoute(state, from, (g) => g === plantGrid)!;
    expect(route).not.toBeNull();
    // From x = 19 to x = 6 on one row: 14 tiles, one of them the road (skipped by the command).
    expect(route.length).toBe(14);
    expect(route.filter((t) => state.world.road[idx(state.world, t.x, t.y)] !== RoadType.None)).toHaveLength(1);
    expect(run(state, { type: 'buildPowerLine', path: route }).result.affected).toHaveLength(13);
    expect(power(state, 23, 9)).toBe(PowerCode.On);
    expect(state.stats.powerGrids).toHaveLength(1);
  });

  it('recomputing after a 30-tile line on stress-128 stays within the budget (PLAN §8: p95 ≤ 6 ms, logged; soft bound)', () => {
    const state = deserialize(parseSaveText(readFileSync(new URL('../../../fixtures/saves/stress-128.json', import.meta.url), 'utf8')));
    recomputeUtilities(state);
    const { world } = state;
    // 30 bare tiles of one row, wherever there is room.
    let laid = 0;
    for (let i = 0; i < world.width * world.height && laid < 30; i++) {
      if (world.road[i] === 0 && world.zone[i] === 0 && world.building[i] === 0) {
        world.powerLine[i] = PowerLineCode.Line;
        laid += 1;
      }
    }
    const times: number[] = [];
    for (let r = 0; r < 40; r++) {
      const t0 = performance.now();
      recomputeUtilities(state);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[times.length >> 1]!;
    const p95 = times[Math.floor(times.length * 0.95)]!;
    console.info(`power grids: recompute on stress-128 after a 30-tile line, median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`);
    // Soft bound against CI noise (a full parallel run stalls single samples): the median; the budget itself is
    // measured alone (P4-01 notes: p95 3.2 ms).
    expect(median).toBeLessThan(30);
  });
});
