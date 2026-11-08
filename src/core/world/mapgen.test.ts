import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { HIGHWAY_NET, RoadMask } from '../rules/roads.ts';
import { fork, seedRng } from '../rng.ts';
import { createNewGame } from '../state.ts';
import { RoadType, type MapSize } from '../types.ts';
import {
  createGrowthOrder,
  generateMap,
  growthOrder,
  growthSlice,
  highwayDistance,
  highwayOffsetRange,
  MAPGEN_SALT,
  type Highway,
} from './mapgen.ts';
import { createWorld, type World } from './world.ts';

function generate(seed: number, size: MapSize = 64): { world: World; highway: Highway } {
  const world = createWorld(size, size);
  const highway = generateMap(world, fork(seed, MAPGEN_SALT));
  return { world, highway };
}

function count(layer: ArrayLike<number>, test: (v: number) => boolean): number {
  let n = 0;
  for (let i = 0; i < layer.length; i++) if (test(layer[i] ?? 0)) n++;
  return n;
}

describe('generateMap', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = generate(5);
    const b = generate(5);
    expect(a.highway).toEqual(b.highway);
    expect(a.world.road).toEqual(b.world.road);
    expect(a.world.tree).toEqual(b.world.tree);
    expect(generate(6).world.tree).not.toEqual(a.world.tree);
  });

  it('lays one straight highway from edge to edge in the middle third', () => {
    const axes = new Set<string>();
    for (const size of [32, 64, 128] as const) {
      for (let seed = 1; seed <= 12; seed++) {
        const { world, highway } = generate(seed, size);
        axes.add(highway.axis);
        const range = highwayOffsetRange(size);
        expect(highway.offset).toBeGreaterThanOrEqual(range.min);
        expect(highway.offset).toBeLessThanOrEqual(range.max);
        expect(highway.offset).toBeGreaterThanOrEqual(size / 3);
        expect(highway.offset).toBeLessThanOrEqual((2 * size) / 3);
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const onLine = highwayDistance(highway, x, y) === 0;
            expect(world.road[y * size + x]).toBe(onLine ? RoadType.Highway : RoadType.None);
          }
        }
      }
    }
    expect([...axes].sort()).toEqual(['horizontal', 'vertical']);
  });

  it('covers ~15% of the map with clustered trees of all variants, none next to the highway', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const { world, highway } = generate(seed);
      const size = world.width;
      const trees = count(world.tree, (v) => v > 0);
      expect(trees / (size * size)).toBeGreaterThan(0.13);
      expect(trees / (size * size)).toBeLessThan(0.17);

      const variants = new Set<number>();
      let treeNeighbours = 0;
      let neighbours = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const v = world.tree[y * size + x] ?? 0;
          if (v === 0) continue;
          variants.add(v);
          expect(highwayDistance(highway, x, y)).toBeGreaterThan(BALANCE.map.highwayTreeClearRadius);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            neighbours++;
            if ((world.tree[ny * size + nx] ?? 0) > 0) treeNeighbours++;
          }
        }
      }
      expect([...variants].sort()).toEqual([1, 2, 3, 4]);
      // Scattered at random, ~15% of a tree's neighbours would be trees; clusters give far more.
      expect(treeNeighbours / neighbours).toBeGreaterThan(0.45);
    }
  });
});

describe('createNewGame map', () => {
  it('starts with the highway connected, masked and giving access nearby', () => {
    const state = createNewGame({ seed: 9, size: 64 });
    const { world } = state;
    const highway = generate(9).highway;
    expect(world.tree).toEqual(generate(9).world.tree);
    const along = highway.axis === 'horizontal' ? RoadMask.E | RoadMask.W : RoadMask.N | RoadMask.S;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = y * 64 + x;
        const d = highwayDistance(highway, x, y);
        expect(world.roadNet[i]).toBe(d === 0 ? HIGHWAY_NET : 0);
        expect(world.roadMask[i]).toBe(d === 0 ? along : 0);
        expect(world.access[i]).toBe(d <= BALANCE.roads.accessRadius ? 1 : 0);
        expect(world.accessNet[i]).toBe(d <= BALANCE.roads.accessRadius ? HIGHWAY_NET : 0);
      }
    }
  });

  it('leaves the simulation RNG untouched by map generation', () => {
    expect(createNewGame({ seed: 9 }).rng).toEqual(seedRng(9));
  });
});

describe('growth order', () => {
  it('is a deterministic permutation of all tiles, different per seed', () => {
    const order = createGrowthOrder(3, 64 * 64);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: 64 * 64 }, (_, i) => i));
    expect(createGrowthOrder(3, 64 * 64)).toEqual(order);
    expect(createGrowthOrder(4, 64 * 64)).not.toEqual(order);
    // Not the identity, nor close to it.
    expect(count(order, (v) => v < 64 * 32) - count(order.subarray(0, 64 * 32), (v) => v < 64 * 32)).toBeGreaterThan(500);
  });

  it('is restored from seed and size, memoized', () => {
    const a = growthOrder(11, 32, 32);
    expect(growthOrder(11, 32, 32)).toBe(a);
    expect(a).toEqual(createGrowthOrder(11, 32 * 32));
    expect(growthOrder(11, 64, 64)).toHaveLength(64 * 64);
  });

  it('splits into one slice per day that together visit every tile exactly once a month', () => {
    const days = BALANCE.time.daysPerMonth;
    for (const size of [32, 64, 128]) {
      const order = growthOrder(2, size, size);
      const seen = new Uint8Array(size * size);
      const lengths: number[] = [];
      for (let day = 0; day < days; day++) {
        const slice = growthSlice(order, day);
        lengths.push(slice.length);
        for (const i of slice) seen[i] = (seen[i] ?? 0) + 1;
      }
      expect(count(seen, (v) => v === 1)).toBe(size * size);
      expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
      expect(growthSlice(order, days + 3)).toEqual(growthSlice(order, 3));
    }
  });
});
