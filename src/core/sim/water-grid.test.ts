import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, wirePower } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import type { Building } from '../world/buildings.ts';
import { idx, PipeCode } from '../world/world.ts';
import { stageUse } from './stages.ts';
import { recomputeUtilities } from './utilities.ts';
import { footprintWater, pipeRoute, waterField, WaterCode } from './water-grid.ts';

const PUMP = placeableSpec('water_pump');
/** An office tower: a stage-8 C on a 2×2 lot (stamped), the thirstiest building that fits here since P5-02 (AP-57). */
const TOWER_C = { kind: 'C', stage: 8, w: 2, h: 2 } as const;
const TOWER_C_WATER = stageUse(TOWER_C, 'water');

/** A town on a blank map with power everywhere it needs it: a coal plant above the highway, lines to whatever stands. */
function town(): GameState {
  const state = blankGame();
  stampPlaceable(state, 'coal_plant', 26, HIGHWAY_ROW - 4);
  state.world.access.fill(1); // road access without roads: these tests are about the pipes
  return state;
}

function pipes(state: GameState, path: readonly { x: number; y: number }[]): void {
  for (const t of path) state.world.pipe[idx(state.world, t.x, t.y)] = PipeCode.Pipe;
}

const water = (state: GameState, x: number, y: number): number => state.world.water[idx(state.world, x, y)] ?? -1;

describe('water networks (P4-02, GAME_DESIGN proto-4 §3, AP-25, AP-27, AP-28)', () => {
  it('a pump without pipes waters the 13×13 square around it; a 30-tile pipe a band 13 wide; 7 tiles off is dry', () => {
    const state = town();
    stampPlaceable(state, 'water_pump', 10, 15);
    wirePower(state);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const d = Math.max(Math.abs(x - 10), Math.abs(y - 15));
        if (state.world.building[idx(state.world, x, y)] !== 0) continue;
        expect(water(state, x, y), `${x},${y}`).toBe(d <= 6 ? WaterCode.On : WaterCode.None);
      }
    }
    // A pipe from the pump along row 15 to x = 30: a band of rows 9..21 all along it.
    pipes(state, Array.from({ length: 20 }, (_, k) => ({ x: 11 + k, y: 15 })));
    recomputeUtilities(state);
    expect(water(state, 30, 9)).toBe(WaterCode.On);
    expect(water(state, 30, 21)).toBe(WaterCode.On);
    expect(water(state, 30, 22)).toBe(WaterCode.None);
    // A house 7 tiles from the pipe: dry; roads, zones and buildings carry nothing.
    const house = stampBuilding(state, { x: 25, y: 23, stage: 2 });
    stampBuilding(state, { x: 25, y: 22, stage: 1 });
    wirePower(state);
    expect(water(state, house.x, house.y)).toBe(WaterCode.None);
  });

  it('pipes lie under roads and buildings and work there; bulldozing the road leaves the pipe; removePipes takes it at 1', () => {
    const state = blankGame();
    run(state, { type: 'buildRoad', path: Array.from({ length: 10 }, (_, k) => ({ x: 8, y: HIGHWAY_ROW + 1 + k })) });
    const house = stampBuilding(state, { x: 9, y: 12, stage: 2 });
    const path = Array.from({ length: 12 }, (_, k) => ({ x: 8, y: HIGHWAY_ROW + 1 + k }));
    const laid = run(state, { type: 'buildPipe', path });
    expect(laid.result.ok).toBe(true);
    expect(laid.spent).toBe(12 * BALANCE.networks.pipe.cost); // under the road, under the house's neighbour, on grass
    run(state, { type: 'bulldoze', rect: { x: 8, y: HIGHWAY_ROW + 1, w: 1, h: 10 } });
    expect(state.world.road[idx(state.world, 8, HIGHWAY_ROW + 3)]).toBe(0);
    expect(state.world.pipe[idx(state.world, 8, HIGHWAY_ROW + 3)]).toBe(PipeCode.Pipe);
    expect(state.buildingIndex.has(house.id)).toBe(true);
    const removed = run(state, { type: 'removePipes', rect: { x: 8, y: HIGHWAY_ROW + 1, w: 1, h: 3 } });
    expect(removed.spent).toBe(3 * BALANCE.networks.pipe.demolish);
    expect(state.world.pipe[idx(state.world, 8, HIGHWAY_ROW + 2)]).toBe(PipeCode.None);
    // Again over whole pipes: nothing to lay; a broken one is laid again at the full price.
    expect(run(state, { type: 'buildPipe', path: path.slice(5) }).result).toMatchObject({ ok: false, issues: [{ code: 'nothing_to_do' }] });
    state.world.pipe[idx(state.world, 8, HIGHWAY_ROW + 8)] = PipeCode.Broken;
    expect(run(state, { type: 'buildPipe', path: path.slice(5) }).spent).toBe(BALANCE.networks.pipe.cost);
  });

  it('short of water the radius shrinks: the farthest go dry; a second pipe cuts the far ones more; a new pump brings water back', () => {
    // A tower (2 400 m³) at (2, 20) on a pipe along row 20; office towers (436 m³) at 1..6 tiles from the pipe.
    const state = town();
    stampPlaceable(state, 'water_tower', 2, 20);
    pipes(state, Array.from({ length: 26 }, (_, k) => ({ x: 3 + k, y: 20 })));
    const factories: Building[] = [];
    for (const [x, y] of [[4, 21], [8, 21], [12, 22], [16, 23], [20, 24], [24, 25], [12, 16], [16, 15]] as const) {
      factories.push(stampBuilding(state, { x, y, ...TOWER_C }));
    }
    wirePower(state);
    let report = recomputeUtilities(state);
    // 8 towers × 436 = 3 488 > 2 400: the 5 within 3 tiles fit (2 180), the three farthest (4, 4 and 5 tiles off) go dry.
    expect(TOWER_C_WATER).toBe(436);
    const net = report.networks.find((n) => n.supply > 0)!;
    expect(net).toMatchObject({ supply: 2400, demand: 8 * TOWER_C_WATER, served: 5 });
    const dry = factories.filter((b) => water(state, b.x, b.y) !== WaterCode.On);
    expect(dry.map((b) => footprintWater(state.world, waterField(state), b).dist).sort()).toEqual([4, 4, 5]);
    expect(net.radius).toBe(4);
    // A second pipe, joined to the first, by the far ones brings them close to a pipe: now others are the farthest.
    pipes(state, [...Array.from({ length: 6 }, (_, k) => ({ x: 28, y: 21 + k })), ...Array.from({ length: 8 }, (_, k) => ({ x: 20 + k, y: 26 }))]);
    report = recomputeUtilities(state);
    expect(report.networks.find((n) => n.supply > 0)!.served).toBe(5);
    expect(factories.filter((b) => water(state, b.x, b.y) !== WaterCode.On)).not.toEqual(dry);
    // A pump on the pipe: water for everyone.
    stampPlaceable(state, 'water_pump', 3, 21); // beside the pipe by side: in its network
    wirePower(state);
    report = recomputeUtilities(state);
    expect(report.networks.find((n) => n.supply > 0)).toMatchObject({ supply: 2400 + PUMP.capacity, served: 8 });
    for (const b of factories) expect(water(state, b.x, b.y)).toBe(WaterCode.On);
  });

  it('a building watered by two networks takes the nearest (AP-28); a pump in a network with no power pumps nothing', () => {
    const state = town();
    stampPlaceable(state, 'water_pump', 2, 20);
    stampPlaceable(state, 'water_pump', 20, 20);
    const between = stampBuilding(state, { x: 14, y: 20, kind: 'I', stage: 3 });
    wirePower(state);
    const field = waterField(state);
    expect(field.count).toBe(2);
    expect(footprintWater(state.world, field, between)).toEqual({ network: field.network[idx(state.world, 20, 20)], dist: 6 });
    expect(water(state, between.x, between.y)).toBe(WaterCode.On);
    // A pump whose grid has no plant: its network gives nothing.
    const lone = blankGame();
    stampPlaceable(lone, 'water_pump', 10, 20);
    lone.world.access.fill(1);
    expect(recomputeUtilities(lone).water.supply).toBe(0);
  });

  it('water funding at 50 % halves a pump, and the watering follows it', () => {
    const state = town();
    stampPlaceable(state, 'water_pump', 10, 20);
    wirePower(state);
    expect(recomputeUtilities(state).water.supply).toBe(PUMP.capacity);
    run(state, { type: 'setFunding', department: 'water', level: 50 });
    expect(state.stats.waterSupply).toBe(PUMP.capacity / 2);
  });

  it('pipeRoute joins two networks by the fewest tiles, starting under a water building', () => {
    const state = town();
    stampPlaceable(state, 'water_tower', 2, 20);
    pipes(state, Array.from({ length: 6 }, (_, k) => ({ x: 20 + k, y: 20 })));
    const field = waterField(state);
    const tower = field.network[idx(state.world, 2, 20)]!;
    const pipe = field.network[idx(state.world, 20, 20)]!;
    const route = pipeRoute({ ...state, stats: { ...state.stats, waterGrids: [] } }, tower, (n) => n === pipe);
    // From the tower's own tile to the tile beside the pipe: 18 tiles.
    expect(route).toHaveLength(18);
    expect(route![0]).toEqual({ x: 2, y: 20 });
    expect(route!.at(-1)).toEqual({ x: 19, y: 20 });
  });
});
