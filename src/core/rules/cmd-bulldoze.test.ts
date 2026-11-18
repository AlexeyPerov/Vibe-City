import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { RoadType, ZoneType } from '../types.ts';
import { densityAt, setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { demolitionCost } from './cmd-bulldoze.ts';
import type { Command } from './commands.ts';
import { HIGHWAY_NET } from './roads.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase, stampBuilding, stampPlaceable } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const { costs } = BALANCE;

describe('bulldoze', () => {
  it('removes roads and trees at their prices, protects the highway, skips grass', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'buildRoad', path: [{ x: 5, y: HIGHWAY_ROW + 1 }, { x: 5, y: HIGHWAY_ROW + 2 }] });
    world.tree[idx(world, 6, HIGHWAY_ROW + 1)] = 4;
    world.zone[idx(world, 7, HIGHWAY_ROW + 1)] = ZoneType.I; // zoned grass: nothing to bulldoze
    const cmd: Command = { type: 'bulldoze', rect: { x: 4, y: HIGHWAY_ROW, w: 4, h: 2 } };
    const preview = validateCommand(state, cmd);
    const before = snapshotBase(state);
    const { result, spent, ctx } = run(state, cmd);
    expect(result).toEqual(preview);
    expect(result.ok).toBe(true);
    expect(result.affected).toEqual([idx(world, 5, HIGHWAY_ROW + 1), idx(world, 6, HIGHWAY_ROW + 1)]);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(result.cost).toBe(costs.bulldozeRoad + costs.bulldozeTree);
    expect(spent).toBe(result.cost);
    expect(result.issues).toEqual([
      { code: 'highway_protected', tiles: [4, 5, 6, 7].map((x) => idx(world, x, HIGHWAY_ROW)) },
    ]);
    expect(world.road[idx(world, 5, HIGHWAY_ROW)]).toBe(RoadType.Highway);
    expect(world.zone[idx(world, 7, HIGHWAY_ROW + 1)]).toBe(ZoneType.I);
    expect([...ctx.changes.dirty.tiles.decor]).toEqual([idx(world, 6, HIGHWAY_ROW + 1)]);
    expect(ctx.changes.dirty.tiles.roads.has(idx(world, 5, HIGHWAY_ROW + 1))).toBe(true);
    expect(ctx.changes.dirty.tiles.roads.has(idx(world, 5, HIGHWAY_ROW + 2))).toBe(true); // mask lost N
  });

  it('cannot touch the highway at all', () => {
    const state = blankGame();
    const { result, spent } = run(state, { type: 'bulldoze', rect: { x: 0, y: HIGHWAY_ROW, w: 32, h: 1 } });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([{ code: 'highway_protected', tiles: expect.any(Array) }]);
    expect(result.issues[0]?.tiles).toHaveLength(32);
    expect(spent).toBe(0);
  });

  it('removes a whole 2×2 building touched by one tile; its zone stays', () => {
    const state = blankGame();
    const { world } = state;
    const house = stampBuilding(state, { kind: 'R', x: 10, y: 10, w: 2, h: 2, level: 3 });
    for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]] as const) world.zone[idx(world, x, y)] = ZoneType.R;
    const before = snapshotBase(state);
    const { result, spent, ctx } = run(state, { type: 'bulldoze', rect: { x: 11, y: 11, w: 3, h: 3 } });
    expect(result.cost).toBe(120);
    expect(spent).toBe(120);
    expect(result.affected).toEqual([idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)]);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(state.buildings).toEqual([]);
    expect(state.buildingIndex.has(house.id)).toBe(false);
    expect(world.zone[idx(world, 10, 10)]).toBe(ZoneType.R);
    expect(ctx.changes.buildingsRemoved).toEqual([house.id]);
    expect([...ctx.changes.dirty.tiles.buildings].sort((a, b) => a - b)).toEqual(result.affected);
  });

  it('prices buildings by kind, stage, size and state', () => {
    expect(demolitionCost({ kind: 'C', level: 2, state: 'active', w: 1, h: 1 })).toBe(20);
    expect(demolitionCost({ kind: 'I', level: 1, state: 'construction', w: 1, h: 1 })).toBe(10);
    expect(demolitionCost({ kind: 'R', level: 3, state: 'abandoned', w: 2, h: 2 })).toBe(4 * costs.bulldozeAbandonedPerTile);
    // Placed kinds: the catalog's demolition price (SC4 Bulldoze Cost), whatever the size or state.
    const coal = placeableSpec('coal_plant');
    expect(demolitionCost({ kind: 'coal_plant', level: 1, state: 'active', w: coal.w, h: coal.h })).toBe(coal.demolishCost);
    expect(demolitionCost({ kind: 'water_pump', level: 1, state: 'active', w: 1, h: 1 })).toBe(placeableSpec('water_pump').demolishCost);
    expect(demolitionCost({ kind: 'clinic', level: 1, state: 'construction', w: 2, h: 2 })).toBe(placeableSpec('clinic').demolishCost);

    const state = blankGame();
    const plant = stampPlaceable(state, 'coal_plant', 0, 20);
    const shop = stampBuilding(state, { kind: 'C', x: 5, y: 20, level: 2 });
    const ruin = stampBuilding(state, { kind: 'R', x: 6, y: 20, state: 'abandoned' });
    const before = snapshotBase(state);
    const { result, spent, ctx } = run(state, { type: 'bulldoze', rect: { x: 3, y: 20, w: 4, h: 1 } });
    expect(result.cost).toBe(coal.demolishCost + 20 + costs.bulldozeAbandonedPerTile);
    expect(spent).toBe(result.cost);
    expect(result.affected).toHaveLength(coal.w * coal.h + 2);
    expect(result.affected).toEqual(changedTiles(before, state));
    expect(ctx.changes.buildingsRemoved).toEqual([plant.id, shop.id, ruin.id]);
    expect(state.buildings).toEqual([]);
  });

  it('breaks the connection when the bridge to the highway is bulldozed', () => {
    const state = blankGame();
    const { world } = state;
    const path = [];
    for (let y = HIGHWAY_ROW + 1; y <= HIGHWAY_ROW + 10; y++) path.push({ x: 5, y });
    run(state, { type: 'buildRoad', path });
    run(state, { type: 'zone', rect: { x: 6, y: HIGHWAY_ROW + 8, w: 1, h: 3 }, zone: 'R' });
    const zoned = idx(world, 6, HIGHWAY_ROW + 9);
    expect(world.access[zoned]).toBe(1);

    const { result, ctx } = run(state, { type: 'bulldoze', rect: { x: 5, y: HIGHWAY_ROW + 1, w: 1, h: 1 } });
    expect(result.cost).toBe(costs.bulldozeRoad);
    expect(world.access[zoned]).toBe(0);
    expect(world.accessNet[zoned]).toBe(0);
    expect(world.roadNet[idx(world, 5, HIGHWAY_ROW + 2)]).toBeGreaterThan(HIGHWAY_NET);
    expect(ctx.changes.dirty.tiles.overlays.has(zoned)).toBe(true);
  });

  it('has nothing to do on grass and is rejected whole when unaffordable', () => {
    const state = blankGame();
    expect(validateCommand(state, { type: 'bulldoze', rect: { x: 0, y: 10, w: 5, h: 5 } })).toMatchObject({
      ok: false,
      issues: [{ code: 'nothing_to_do' }],
    });
    stampBuilding(state, { kind: 'R', x: 3, y: 12, level: 2 });
    state.economy.funds = 19;
    const before = snapshotBase(state);
    const { result, spent } = run(state, { type: 'bulldoze', rect: { x: 0, y: 10, w: 5, h: 5 } });
    expect(result).toMatchObject({ ok: false, cost: 20, issues: [{ code: 'insufficient_funds' }] });
    expect(spent).toBe(0);
    expect(changedTiles(before, state)).toEqual([]);
    expect(state.buildings).toHaveLength(1);
  });
});

describe('bulldoze and density (P2-01)', () => {
  it('a demolished building leaves its zone and density: the lot grows by them again', () => {
    const state = blankGame();
    const { world } = state;
    for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]] as const) setZone(world, idx(world, x, y), ZoneType.C, 'low');
    stampBuilding(state, { kind: 'C', x: 10, y: 10, w: 2, h: 2, level: 3 }); // a 2×2 kept after a downzone
    const { result } = run(state, { type: 'bulldoze', rect: { x: 11, y: 11, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(state.buildings).toEqual([]);
    expect(result.affected.map((i) => [world.zone[i], densityAt(world, i)])).toEqual(Array(4).fill([ZoneType.C, 'low']));
  });
});
