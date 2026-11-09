import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { fullWorldChange, type WorldChange } from '../core/events.ts';
import { applyCommand } from '../core/rules/apply.ts';
import type { Command } from '../core/rules/commands.ts';
import { RoadMask } from '../core/rules/roads.ts';
import { blankGame, newContext } from '../core/rules/test-helpers.ts';
import { createNewGame, type GameState } from '../core/state.ts';
import { RoadType } from '../core/types.ts';
import { idx } from '../core/world/world.ts';
import { DECOR_IDS, lampPositions, treeTransforms, type DecorInstance } from '../procgen/decor/index.ts';
import { DecorLayer, DecorStore, InstanceBuffer, LAMP_BASE, tileDecor } from './decor.ts';

const tree = (x: number): DecorInstance => ({ template: 'tree-spruce', x, y: 0, z: 0, rotation: 0, scaleXZ: 1, scaleY: 1 });

/** Translation x of every live instance of a buffer, by slot. */
function xs(buffer: InstanceBuffer): number[] {
  return Array.from({ length: buffer.count }, (_, s) => buffer.data[s * 16 + 12]!);
}

describe('DecorStore', () => {
  it('swap-removes a tile’s instances and re-points the instance that moved into the hole', () => {
    const store = new DecorStore();
    const spruce = store.buffers[DECOR_IDS.indexOf('tree-spruce')]!;
    store.setTile(1, [tree(1), tree(1.5)]);
    store.setTile(2, [tree(2)]);
    store.setTile(3, [tree(3), tree(3.5)]);
    expect(xs(spruce)).toEqual([1, 1.5, 2, 3, 3.5]);

    store.clearTile(1);
    // Slot 1 took the last instance (3.5), then slot 0 took the new last (3).
    expect(spruce.count).toBe(3);
    expect(new Set(xs(spruce))).toEqual(new Set([2, 3, 3.5]));
    for (const tile of [2, 3]) {
      for (const { slot } of store.slotsOf(tile)) {
        expect(Math.floor(spruce.data[slot * 16 + 12]!)).toBe(tile);
        expect(spruce.tiles[slot]).toBe(tile);
      }
    }
    store.clearTile(3);
    expect(xs(spruce)).toEqual([2]);
    expect(store.slotsOf(2)).toEqual([{ template: 'tree-spruce', slot: 0 }]);
    expect(store.takeChanged()).toEqual([DECOR_IDS.indexOf('tree-spruce')]);
    expect(store.takeChanged()).toEqual([]);
  });

  it('keeps every tile consistent through random edits (buffers grow past the initial capacity)', () => {
    const store = new DecorStore();
    const spruce = store.buffers[DECOR_IDS.indexOf('tree-spruce')]!;
    let seed = 12345;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return (seed >>> 16) % n;
    };
    const expected = new Map<number, number>();
    for (let step = 0; step < 2000; step++) {
      const tile = rand(120);
      const count = rand(4);
      store.setTile(tile, Array.from({ length: count }, (_, k) => tree(tile + k * 0.1)));
      if (count === 0) expected.delete(tile);
      else expected.set(tile, count);
    }
    expect(spruce.count).toBe([...expected.values()].reduce((a, b) => a + b, 0));
    expect(spruce.capacity).toBeGreaterThan(64);
    for (const [tile, count] of expected) {
      const slots = store.slotsOf(tile);
      expect(slots).toHaveLength(count);
      for (const { slot } of slots) {
        expect(spruce.tiles[slot]).toBe(tile);
        expect(Math.round((spruce.data[slot * 16 + 12]! - tile) * 10)).toBeLessThan(4);
      }
    }
  });
});

describe('tileDecor', () => {
  it('trees on tree tiles without a building, lamps on straight roads at sidewalk or shoulder height', () => {
    const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });
    const { world } = state;
    const treeTile = world.tree.findIndex((v) => v > 0);
    const x = treeTile % 64;
    const y = (treeTile - x) / 64;
    expect(tileDecor(state, treeTile)).toEqual(treeTransforms(x, y, world.tree[treeTile]!, 42));
    world.building[treeTile] = 99;
    expect(tileDecor(state, treeTile)).toEqual([]);

    // Seed 42: the highway runs along X on row 39; some of its straight tiles have lamps.
    const highway = Array.from({ length: 64 }, (_, k) => idx(world, k, 39)).filter((i) => world.road[i] === RoadType.Highway);
    const lamps = highway.flatMap((i) => tileDecor(state, i));
    expect(lamps.length).toBeGreaterThan(5);
    for (const lamp of lamps) {
      expect(lamp.template).toBe('street-lamp');
      expect(lamp.y).toBe(LAMP_BASE.highway);
    }
    const blank = blankGame({ highwayRow: null });
    for (let k = 0; k < 32; k++) blank.world.road[idx(blank.world, 5, k)] = RoadType.Road;
    for (let k = 0; k < 32; k++) blank.world.roadMask[idx(blank.world, 5, k)] = RoadMask.N | RoadMask.S;
    const street = Array.from({ length: 32 }, (_, k) => tileDecor(blank, idx(blank.world, 5, k))).flat();
    expect(street.length).toBeGreaterThan(5);
    expect(street.every((l) => l.y === LAMP_BASE.road)).toBe(true);
    expect(street.map((l) => l.x)).toEqual(Array.from({ length: 32 }, (_, k) => lampPositions(RoadMask.N | RoadMask.S, 5, k)).flat().map((l) => l.x));
    // Crossings and corners never get lamps.
    blank.world.roadMask[idx(blank.world, 5, 10)] = RoadMask.N | RoadMask.S | RoadMask.E | RoadMask.W;
    expect(tileDecor(blank, idx(blank.world, 5, 10))).toEqual([]);
  });
});

describe('DecorLayer', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  function setup(state: GameState) {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const listeners = new Set<(c: WorldChange) => void>();
    const session = {
      state,
      onChange(cb: (c: WorldChange) => void) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      emit(c: WorldChange) {
        for (const cb of listeners) cb(c);
      },
    };
    const casters: unknown[] = [];
    const shadows = { addShadowCaster: (m: unknown) => casters.push(m), removeShadowCaster: () => undefined };
    const decor = new DecorLayer(scene, session, { material: new StandardMaterial('m', scene), shadows });
    return { scene, session, decor, casters };
  }

  const run = (state: GameState, cmd: Command): WorldChange => {
    const ctx = newContext();
    expect(applyCommand(state, cmd, ctx).ok).toBe(true);
    return ctx.changes;
  };

  it('one shadow-casting host per template; the whole map on the first update', () => {
    const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });
    const { decor, casters, scene } = setup(state);
    expect(decor.hosts).toHaveLength(DECOR_IDS.length);
    expect(casters).toHaveLength(DECOR_IDS.length);
    decor.update();
    expect(decor.updatedTiles).toBe(64 * 64);
    const counts = decor.counts();
    expect(counts['street-lamp']).toBeGreaterThan(0);
    const trees = counts['tree-deciduous'] + counts['tree-spruce'] + counts['tree-poplar'] + counts['tree-shrub'];
    expect(trees).toBeGreaterThan(600);
    decor.hosts.forEach((host, k) => {
      const count = decor.store.buffers[k]!.count;
      expect(host.thinInstanceCount).toBe(count);
      expect(host.isEnabled()).toBe(count > 0);
    });
    const meshes = scene.meshes.length;
    decor.update();
    expect(decor.updatedTiles).toBe(0);
    expect(scene.meshes.length).toBe(meshes);
  });

  it('updates only the tiles a change touches: trees go under roads and buildings, lamps follow the road', () => {
    const state = blankGame({ highwayRow: null, funds: 1_000_000 });
    const { world } = state;
    for (let x = 2; x < 12; x++) world.tree[idx(world, x, 10)] = 1;
    const { decor, session } = setup(state);
    decor.update();
    const trees = (): number => decor.counts()['tree-deciduous'];
    const start = trees();
    expect(start).toBeGreaterThanOrEqual(10);
    const lampHost = decor.hosts[DECOR_IDS.indexOf('street-lamp')]!;
    expect(lampHost.isEnabled()).toBe(false);

    // A street over the tree row: the trees under it go, lamps appear on its straight tiles.
    session.emit(run(state, { type: 'buildRoad', path: Array.from({ length: 12 }, (_, k) => ({ x: 6, y: k + 4 })) }));
    decor.update();
    expect(decor.updatedTiles).toBeLessThan(20);
    expect(decor.store.slotsOf(idx(world, 6, 10))).toEqual(
      lampPositions(world.roadMask[idx(world, 6, 10)]!, 6, 10).length > 0 ? [{ template: 'street-lamp', slot: expect.any(Number) }] : [],
    );
    expect(trees()).toBeLessThan(start);
    expect(decor.counts()['street-lamp']).toBeGreaterThan(0);
    expect(lampHost.isEnabled()).toBe(true);

    // A building on a tree tile hides its trees.
    const before = trees();
    expect(decor.store.slotsOf(idx(world, 3, 10)).length).toBeGreaterThan(0);
    session.emit(run(state, { type: 'debugSpawnBuilding', kind: 'R', x: 3, y: 10 }));
    decor.update();
    expect(decor.store.slotsOf(idx(world, 3, 10))).toEqual([]);
    expect(trees()).toBeLessThan(before);

    // A new game re-reads the whole map.
    session.state = blankGame({ highwayRow: null });
    session.emit(fullWorldChange());
    decor.update();
    expect(decor.store.instanceCount).toBe(0);
    expect(decor.hosts.every((h) => !h.isEnabled())).toBe(true);
  });
});
