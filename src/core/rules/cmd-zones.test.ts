import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { RoadType, ZoneType } from '../types.ts';
import { idx } from '../world/world.ts';
import type { Command } from './commands.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const { zone: ZONE, dezone: DEZONE } = BALANCE.costs;

describe('zone', () => {
  it('zones grass and trees at ZONE_COST per tile, trees stay', () => {
    const state = blankGame();
    const { world } = state;
    world.tree[idx(world, 11, 11)] = 2;
    const cmd: Command = { type: 'zone', rect: { x: 10, y: 10, w: 3, h: 2 }, zone: 'R' };
    const preview = validateCommand(state, cmd);
    const before = snapshotBase(state);
    const { result, spent, ctx } = run(state, cmd);
    expect(result).toEqual(preview);
    expect(result).toMatchObject({ ok: true, cost: 6 * ZONE, issues: [] });
    expect(spent).toBe(6 * ZONE);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(world.zone[idx(world, 12, 11)]).toBe(ZoneType.R);
    expect(world.tree[idx(world, 11, 11)]).toBe(2);
    expect([...ctx.changes.dirty.tiles.ground]).toEqual(result.affected);
  });

  it('skips roads, the highway, buildings and tiles already in the zone; rezoning costs the same', () => {
    const state = blankGame();
    const { world } = state;
    // Row HIGHWAY_ROW is the highway; a road at (2, 6); a house at (3, 6); (4, 6) is already C.
    world.road[idx(world, 2, 6)] = RoadType.Road;
    stampBuilding(state, { x: 3, y: 6 });
    world.zone[idx(world, 3, 6)] = ZoneType.R;
    world.zone[idx(world, 4, 6)] = ZoneType.C;
    world.zone[idx(world, 5, 6)] = ZoneType.R; // rezoned to C
    const before = snapshotBase(state);
    const { result, spent } = run(state, { type: 'zone', rect: { x: 2, y: HIGHWAY_ROW, w: 4, h: 3 }, zone: 'C' });
    expect(result.issues).toEqual([
      { code: 'on_road', tiles: [2, 3, 4, 5].map((x) => idx(world, x, HIGHWAY_ROW)).concat(idx(world, 2, 6)) },
      { code: 'occupied', tiles: [idx(world, 3, 6)] },
      { code: 'same_zone', tiles: [idx(world, 4, 6)] },
    ]);
    // 4 tiles of row 5 + (5, 6) rezoned.
    expect(result.affected).toEqual([2, 3, 4, 5].map((x) => idx(world, x, 5)).concat(idx(world, 5, 6)));
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(spent).toBe(5 * ZONE);
    expect(world.zone[idx(world, 3, 6)]).toBe(ZoneType.R);
    expect(world.zone[idx(world, 5, 6)]).toBe(ZoneType.C);
  });

  it('is not ok when every tile is already in the zone', () => {
    const state = blankGame();
    const rect = { x: 10, y: 10, w: 2, h: 2 };
    run(state, { type: 'zone', rect, zone: 'I' });
    const { result, spent } = run(state, { type: 'zone', rect, zone: 'I' });
    expect(result).toMatchObject({ ok: false, cost: 0, affected: [], issues: [{ code: 'same_zone' }] });
    expect(spent).toBe(0);
  });

  it('validates the zone and the rect, clipping a rect that sticks out of the map', () => {
    const state = blankGame();
    const bad = [
      { type: 'zone', rect: { x: 1, y: 1, w: 2, h: 2 }, zone: 'X' },
      { type: 'zone', rect: { x: 1, y: 1, w: 0, h: 2 }, zone: 'R' },
      { type: 'zone', rect: { x: 1, y: 1, w: 2.5, h: 2 }, zone: 'R' },
      { type: 'zone', zone: 'R' },
    ] as unknown as Command[];
    for (const cmd of bad) expect(validateCommand(state, cmd)).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    expect(validateCommand(state, { type: 'zone', rect: { x: 40, y: 0, w: 2, h: 2 }, zone: 'R' })).toMatchObject({
      ok: false,
      issues: [{ code: 'out_of_bounds' }],
    });
    const clipped = run(state, { type: 'zone', rect: { x: 30, y: 20, w: 5, h: 1 }, zone: 'R' });
    expect(clipped.result.affected).toEqual([idx(state.world, 30, 20), idx(state.world, 31, 20)]);
    expect(clipped.result.issues).toEqual([{ code: 'out_of_bounds', detail: 'rect is clipped to the map' }]);
  });

  it('is rejected whole when unaffordable', () => {
    const state = blankGame({ funds: 4 * ZONE - 1 });
    const before = snapshotBase(state);
    const { result, spent } = run(state, { type: 'zone', rect: { x: 10, y: 10, w: 2, h: 2 }, zone: 'R' });
    expect(result).toMatchObject({ ok: false, cost: 4 * ZONE });
    expect(result.issues).toEqual([{ code: 'insufficient_funds' }]);
    expect(spent).toBe(0);
    expect(changedTiles(before, state)).toEqual([]);
  });
});

describe('dezone', () => {
  it('removes zones at DEZONE_COST per tile, skips unzoned tiles silently and buildings as occupied', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: 10, w: 3, h: 1 }, zone: 'R' });
    stampBuilding(state, { x: 12, y: 10 });
    const before = snapshotBase(state);
    const cmd: Command = { type: 'dezone', rect: { x: 9, y: 10, w: 5, h: 1 } };
    const preview = validateCommand(state, cmd);
    const { result, spent, ctx } = run(state, cmd);
    expect(result).toEqual(preview);
    expect(result.affected).toEqual([idx(world, 10, 10), idx(world, 11, 10)]);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 12, 10)] }]);
    expect(spent).toBe(2 * DEZONE);
    expect(world.zone[idx(world, 12, 10)]).toBe(ZoneType.R);
    expect([...ctx.changes.dirty.tiles.ground]).toEqual(result.affected);
  });

  it('has nothing to do on unzoned land and is rejected whole when unaffordable', () => {
    const state = blankGame();
    expect(validateCommand(state, { type: 'dezone', rect: { x: 0, y: 10, w: 8, h: 8 } })).toMatchObject({
      ok: false,
      issues: [{ code: 'nothing_to_do' }],
    });
    run(state, { type: 'zone', rect: { x: 0, y: 10, w: 2, h: 1 }, zone: 'C' });
    state.economy.funds = 1;
    const { result, spent } = run(state, { type: 'dezone', rect: { x: 0, y: 10, w: 2, h: 1 } });
    expect(result).toMatchObject({ ok: false, cost: 2 * DEZONE, issues: [{ code: 'insufficient_funds' }] });
    expect(spent).toBe(0);
  });
});
