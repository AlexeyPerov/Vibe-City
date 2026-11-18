import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { RoadType, ZoneType } from '../types.ts';
import { idx } from '../world/world.ts';
import type { Command } from './commands.ts';
import { HIGHWAY_NET, RoadMask } from './roads.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const ROAD = BALANCE.money.road.cost;

/** Vertical path at column `x` from row `y0` to `y1` inclusive. */
function column(x: number, y0: number, y1: number): Command {
  const path = [];
  for (let y = y0; y <= y1; y++) path.push({ x, y });
  return { type: 'buildRoad', path };
}

describe('buildRoad', () => {
  it('charges ROAD_COST per new tile, exactly what validation promised', () => {
    const state = blankGame();
    const cmd = column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 6);
    const preview = validateCommand(state, cmd);
    const before = snapshotBase(state);
    const { result, spent } = run(state, cmd);
    expect(result).toEqual(preview);
    expect(result.ok).toBe(true);
    expect(result.cost).toBe(6 * ROAD);
    expect(spent).toBe(result.cost);
    expect(result.affected).toEqual(changedTiles(before, state));
    for (const i of result.affected) expect(state.world.road[i]).toBe(RoadType.Road);
  });

  it('skips existing roads and the highway for free', () => {
    const state = blankGame();
    run(state, column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 3));
    const { world } = state;
    const cmd = column(5, HIGHWAY_ROW, HIGHWAY_ROW + 5); // highway, 3 existing, 2 new
    const { result, spent } = run(state, cmd);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.affected).toEqual([idx(world, 5, HIGHWAY_ROW + 4), idx(world, 5, HIGHWAY_ROW + 5)]);
    expect(spent).toBe(2 * ROAD);
    expect(world.road[idx(world, 5, HIGHWAY_ROW)]).toBe(RoadType.Highway);
    // Nothing new at all → not ok, nothing charged.
    const again = run(state, cmd);
    expect(again.result).toMatchObject({ ok: false, cost: 0, affected: [], issues: [{ code: 'nothing_to_do' }] });
    expect(again.spent).toBe(0);
  });

  it('applies partially around buildings, which are reported as occupied', () => {
    const state = blankGame();
    const { world } = state;
    stampBuilding(state, { x: 5, y: HIGHWAY_ROW + 3 });
    const before = snapshotBase(state);
    const { result, spent } = run(state, column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 5));
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 5, HIGHWAY_ROW + 3)] }]);
    expect(result.affected).toHaveLength(4);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(spent).toBe(4 * ROAD);
    expect(world.road[idx(world, 5, HIGHWAY_ROW + 3)]).toBe(RoadType.None);
  });

  it('clears zones and trees on the way and reports the render channels', () => {
    const state = blankGame();
    const { world } = state;
    const zoned = idx(world, 5, HIGHWAY_ROW + 1);
    const wooded = idx(world, 5, HIGHWAY_ROW + 2);
    world.zone[zoned] = ZoneType.R;
    world.tree[wooded] = 3;
    const { result, ctx } = run(state, column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 3));
    expect(result.cost).toBe(3 * ROAD); // trees go for free
    expect(world.zone[zoned]).toBe(ZoneType.None);
    expect(world.tree[wooded]).toBe(0);
    const { dirty } = ctx.changes;
    expect([...dirty.tiles.ground]).toEqual([zoned]);
    expect([...dirty.tiles.decor]).toEqual([wooded]);
    // New road tiles plus the highway tile whose mask gained a south link.
    const highwayTile = idx(world, 5, HIGHWAY_ROW);
    expect([...dirty.tiles.roads].sort((a, b) => a - b)).toEqual([highwayTile, ...result.affected]);
    expect(world.roadMask[highwayTile]).toBe(RoadMask.E | RoadMask.S | RoadMask.W);
    expect(dirty.tiles.overlays.size).toBeGreaterThan(0);
  });

  it('connects roads built from the highway and gives access around them', () => {
    const state = blankGame();
    const { world } = state;
    run(state, column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 10));
    expect(world.roadNet[idx(world, 5, HIGHWAY_ROW + 10)]).toBe(HIGHWAY_NET);
    expect(world.access[idx(world, 8, HIGHWAY_ROW + 10)]).toBe(1);
    expect(world.access[idx(world, 9, HIGHWAY_ROW + 10)]).toBe(0);
  });

  it('rejects malformed or broken paths without touching the state', () => {
    const state = blankGame();
    const bad = [
      { type: 'buildRoad', path: [] },
      { type: 'buildRoad', path: 'east' },
      { type: 'buildRoad', path: [{ x: 1.5, y: 2 }] },
      { type: 'buildRoad', path: [{ x: 1, y: 8 }, { x: 3, y: 8 }] }, // gap
      { type: 'buildRoad', path: [{ x: 1, y: 8 }, { x: 2, y: 9 }] }, // diagonal
    ] as unknown as Command[];
    const before = snapshotBase(state);
    for (const cmd of bad) {
      const { result, spent } = run(state, cmd);
      expect(result).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
      expect(spent).toBe(0);
    }
    expect(changedTiles(before, state)).toEqual([]);
  });

  it('builds the in-map part of a path that leaves the map', () => {
    const state = blankGame();
    const path = [-2, -1, 0, 1].map((x) => ({ x, y: 10 }));
    const { result } = run(state, { type: 'buildRoad', path });
    expect(result.ok).toBe(true);
    expect(result.affected).toEqual([idx(state.world, 0, 10), idx(state.world, 1, 10)]);
    expect(result.issues).toEqual([{ code: 'out_of_bounds', detail: '2 path tile(s) outside the map' }]);
    const outside = run(state, { type: 'buildRoad', path: [{ x: 40, y: 3 }] });
    expect(outside.result).toMatchObject({ ok: false, issues: [{ code: 'out_of_bounds' }] });
  });

  it('is rejected whole when the funds do not cover it, also while in debt', () => {
    const state = blankGame({ funds: 5 * ROAD - 1 });
    const before = snapshotBase(state);
    const cmd = column(5, HIGHWAY_ROW + 1, HIGHWAY_ROW + 5);
    const { result, spent } = run(state, cmd);
    expect(result.ok).toBe(false);
    expect(result.cost).toBe(5 * ROAD); // the preview still shows the price
    expect(result.affected).toHaveLength(5);
    expect(result.issues.map((issue) => issue.code)).toContain('insufficient_funds');
    expect(spent).toBe(0);
    expect(changedTiles(before, state)).toEqual([]);

    state.economy.funds = 5 * ROAD;
    expect(run(state, cmd).spent).toBe(5 * ROAD);
    state.economy.funds = -100;
    expect(validateCommand(state, column(6, HIGHWAY_ROW + 1, HIGHWAY_ROW + 1)).issues).toEqual([
      { code: 'insufficient_funds' },
    ]);
  });
});
