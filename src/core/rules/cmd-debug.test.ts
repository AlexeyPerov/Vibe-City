import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import { CIVIC_KINDS, MAX_FOOTPRINT_SIDE, UTILITY_KINDS, ZoneType } from '../types.ts';
import { idx } from '../world/world.ts';
import type { Command, CommandOf } from './commands.ts';
import { debugSpawnSpec } from './cmd-debug.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, run, snapshotBase } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const spawn = (spec: Omit<CommandOf<'debugSpawnBuilding'>, 'type'>): Command => ({ type: 'debugSpawnBuilding', ...spec });

describe('debugSpawnBuilding', () => {
  it('fills defaults: 1×1 stage 1 active, a lot of w × h (square without h) at stage 1, utilities take their catalog size', () => {
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'R', x: 1, y: 2 })).toEqual({
      kind: 'R', x: 1, y: 2, w: 1, h: 1, stage: 1, state: 'active', variant: null, developer: 'R2', facing: 0,
    });
    // P5-02: a zone building stands on a lot up to MAX_FOOTPRINT_SIDE at any stage of its zone; no 2×2 is stage 3 by itself.
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'C', x: 0, y: 0, w: 2 })).toMatchObject({ w: 2, h: 2, stage: 1 });
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'R', x: 0, y: 0, w: 4, h: 4, stage: 8 })).toMatchObject({ w: 4, h: 4, stage: 8 });
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'I', x: 0, y: 0, w: 1, h: 3 })).toMatchObject({ w: 1, h: 3, stage: 1 });
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'I', x: 0, y: 0, w: MAX_FOOTPRINT_SIDE, developer: 'IA' })).toMatchObject({
      w: MAX_FOOTPRINT_SIDE,
      h: MAX_FOOTPRINT_SIDE,
      stage: 1,
      developer: 'IA',
    });
    for (const kind of UTILITY_KINDS) {
      const { w, h } = placeableSpec(kind);
      expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind, x: 0, y: 0 }), kind).toMatchObject({ w, h, stage: 1 });
    }
    // Not square: the wind turbine is 2×1.
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'wind_turbine', x: 0, y: 0 })).toMatchObject({ w: 2, h: 1 });
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'water_pump', x: 0, y: 0 })).toMatchObject({ w: 1, h: 1, stage: 1 });
  });

  it('spawns civic buildings at their catalog size (P3-12: the showcase of every kind); abandoned only as a ruin (P4-00)', () => {
    for (const kind of CIVIC_KINDS) {
      const { w, h } = placeableSpec(kind);
      expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind, x: 0, y: 0 }), kind).toMatchObject({ w, h, stage: 1, state: 'active' });
    }
    expect(debugSpawnSpec({ type: 'debugSpawnBuilding', kind: 'clinic', x: 0, y: 0, state: 'abandoned' })).toMatchObject({ state: 'abandoned' });
    const state = blankGame();
    // A ruin: sunk (any kind) or exploded (a kind that explodes) — the only causes a placed kind is abandoned with.
    expect(run(state, spawn({ kind: 'clinic', x: 2, y: HIGHWAY_ROW + 3, state: 'abandoned' })).result.ok).toBe(true);
    expect(run(state, spawn({ kind: 'coal_plant', x: 20, y: HIGHWAY_ROW + 3, state: 'abandoned' })).result.ok).toBe(true);
    expect(state.buildings.map((b) => [b.kind, b.abandonCause])).toEqual([
      ['clinic', 'sinkhole'],
      ['coal_plant', 'explosion'],
    ]);
    const { result } = run(state, spawn({ kind: 'police_station', x: 10, y: HIGHWAY_ROW + 1 }));
    expect(result.ok).toBe(true);
    const b = state.buildings.find((x) => x.kind === 'police_station')!;
    expect(b).toMatchObject({ state: 'active', w: placeableSpec('police_station').w, h: placeableSpec('police_station').h, funding: 100 });
  });

  it('rejects bad arguments without touching the state', () => {
    const state = blankGame();
    const hash = hashState(state);
    const bad: Command[] = [
      spawn({ kind: 'X' as 'R', x: 1, y: 1 }),
      spawn({ kind: 'R', x: 1.5, y: 1 }),
      spawn({ kind: 'R', x: 1, y: 1, w: MAX_FOOTPRINT_SIDE + 1 }),
      spawn({ kind: 'R', x: 1, y: 1, w: 1, h: 0 }),
      spawn({ kind: 'R', x: 1, y: 1, w: 1.5 }),
      spawn({ kind: 'R', x: 1, y: 1, stage: (BALANCE.stages.max.R + 1) as 8 }),
      spawn({ kind: 'I', x: 1, y: 1, stage: (BALANCE.stages.max.I + 1) as 8 }),
      spawn({ kind: 'I', x: 1, y: 1, w: 4, stage: 2, developer: 'IA' }),
      spawn({ kind: 'water_pump', x: 1, y: 1, w: 2 }),
      spawn({ kind: 'coal_plant', x: 1, y: 1, w: 2 }),
      spawn({ kind: 'coal_plant', x: 1, y: 1, stage: 2 }),
      spawn({ kind: 'power_plant' as 'coal_plant', x: 1, y: 1 }),
      spawn({ kind: 'R', x: 1, y: 1, state: 'ruined' as 'active' }),
      spawn({ kind: 'R', x: 1, y: 1, variant: BALANCE.buildings.variants }),
    ];
    for (const cmd of bad) expect(run(state, cmd).result.issues[0]?.code, JSON.stringify(cmd)).toBe('invalid_value');
    expect(run(state, spawn({ kind: 'R', x: 31, y: 0, w: 2 })).result.issues[0]?.code).toBe('out_of_bounds');
    const onRoad = run(state, spawn({ kind: 'I', x: 5, y: HIGHWAY_ROW - 1, w: 2 })).result;
    expect(onRoad.ok).toBe(false);
    expect(onRoad.issues).toEqual([{ code: 'occupied', tiles: [idx(state.world, 5, HIGHWAY_ROW), idx(state.world, 6, HIGHWAY_ROW)] }]);
    expect(hashState(state)).toBe(hash);
  });

  it('puts the building on its zone for free, clears trees, reports the change; buildings block the tiles', () => {
    const state = blankGame();
    const { world } = state;
    world.tree[idx(world, 11, 11)] = 2;
    const before = snapshotBase(state);
    const preview = validateCommand(state, spawn({ kind: 'C', x: 10, y: 10, w: 2, stage: 3, state: 'construction' }));
    const { result, ctx, spent } = run(state, spawn({ kind: 'C', x: 10, y: 10, w: 2, stage: 3, state: 'construction' }));
    const footprint = [idx(world, 10, 10), idx(world, 11, 10), idx(world, 10, 11), idx(world, 11, 11)];
    expect(result).toEqual({ ok: true, cost: 0, affected: footprint, issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(0);
    expect(changedTiles(before, state)).toEqual(footprint);
    const b = state.buildings.at(-1)!;
    expect(b).toMatchObject({ kind: 'C', x: 10, y: 10, w: 2, h: 2, stage: 3, state: 'construction' });
    // A site larger than a tile takes the rebuild time (P5-02: `zoneStages.rebuildDays`, was the merge's).
    expect(b.readyAt).toBe(state.tick + BALANCE.zoneStages.rebuildDays);
    expect(b.variant).toBeGreaterThanOrEqual(0);
    expect(b.variant).toBeLessThan(BALANCE.buildings.variants);
    for (const i of footprint) {
      expect(world.zone[i]).toBe(ZoneType.C);
      expect(world.tree[i]).toBe(0);
    }
    expect(ctx.changes.buildingsAdded).toEqual([b.id]);
    expect([...ctx.changes.dirty.tiles.buildings].sort((p, q) => p - q)).toEqual(footprint);
    expect([...ctx.changes.dirty.tiles.decor]).toEqual([idx(world, 11, 11)]);
    expect(run(state, spawn({ kind: 'R', x: 11, y: 11 })).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 11, 11)] }]);
  });

  it('takes a given variant and level; utilities clear the zone and count for power at once', () => {
    const state = blankGame();
    const { world } = state;
    expect(run(state, { type: 'zone', rect: { x: 2, y: 6, w: 3, h: 1 }, zone: 'R' }).result.ok).toBe(true);
    expect(run(state, spawn({ kind: 'R', x: 2, y: 6, stage: 2, variant: 9, state: 'abandoned' })).result.ok).toBe(true);
    expect(state.buildings.at(-1)).toMatchObject({ stage: 2, variant: 9, state: 'abandoned', readyAt: state.tick });
    expect(run(state, spawn({ kind: 'coal_plant', x: 3, y: 6 })).result.ok).toBe(true);
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'coal_plant', w: 4, h: 4 });
    expect(world.zone[idx(world, 3, 6)]).toBe(ZoneType.None);
    expect(world.zone[idx(world, 4, 6)]).toBe(ZoneType.None);
    expect(state.stats.powerSupply).toBe(placeableSpec('coal_plant').capacity);
  });
});
