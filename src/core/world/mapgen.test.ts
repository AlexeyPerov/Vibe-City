import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { HIGHWAY_NET, RoadMask } from '../rules/roads.ts';
import { fork, seedRng } from '../rng.ts';
import { createNewGame, type GameState } from '../state.ts';
import { MAP_PRESETS, RoadType, type MapPreset, type MapSize } from '../types.ts';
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
import { hasWater, isWaterTile } from './terrain.ts';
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

describe('terrain presets (P5-01, GAME_DESIGN proto-5 §1, AP-44)', () => {
  const SIZES = [32, 64, 128] as const;

  function preset(seed: number, p: MapPreset, size: MapSize = 64): { state: GameState; highway: Highway } {
    const world = createWorld(size, size);
    const highway = generateMap(world, fork(seed, MAPGEN_SALT), p);
    const state = createNewGame({ seed, size, preset: p });
    expect(state.world.elevation).toEqual(world.elevation);
    return { state, highway };
  }

  /** Highway tiles in order from one map edge to the other. */
  function highwayTiles(state: GameState, highway: Highway): number[] {
    const { width } = state.world;
    const n = highway.axis === 'horizontal' ? width : state.world.height;
    return Array.from({ length: n }, (_, k) => (highway.axis === 'horizontal' ? highway.offset * width + k : k * width + highway.offset));
  }

  it('flat is the proto-4 map: same highway and trees, every height 0, no water', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const flat = generate(seed);
      const { state } = preset(seed, 'flat');
      expect(state.map).toEqual({ preset: 'flat', waterLevel: 0 });
      expect(state.world.tree).toEqual(flat.world.tree);
      expect(state.world.road.filter((r) => r === RoadType.Highway).length).toBe(64);
      expect(count(state.world.elevation, (h) => h !== 0)).toBe(0);
      expect(hasWater(state)).toBe(false);
    }
  });

  it('is deterministic per seed and preset; presets differ', () => {
    for (const p of MAP_PRESETS.filter((x) => x !== 'flat')) {
      expect(preset(3, p).state.world.elevation).toEqual(preset(3, p).state.world.elevation);
      expect(preset(4, p).state.world.elevation).not.toEqual(preset(3, p).state.world.elevation);
    }
    expect(preset(3, 'hills').state.world.elevation).not.toEqual(preset(3, 'lakes').state.world.elevation);
  });

  it('every preset on seeds 1–5: the highway is whole, on land or on a bridge only over the river, climbing ≤ 4 m a tile; trees never on water', () => {
    const climb = BALANCE.terrain.slope.road;
    for (const size of SIZES) {
      for (const p of MAP_PRESETS) {
        for (let seed = 1; seed <= 5; seed++) {
          const { state, highway } = preset(seed, p, size);
          const { world } = state;
          expect(state.map.waterLevel).toBe(BALANCE.terrain.waterLevel[p]);
          const tiles = highwayTiles(state, highway);
          for (const i of tiles) expect(world.road[i]).toBe(RoadType.Highway);
          expect(world.roadNet[tiles[0]!]).toBe(HIGHWAY_NET);
          const wet = tiles.filter((i) => isWaterTile(state, i));
          if (p === 'river') {
            // One bridge: a single run of water, land at both ends.
            expect(wet.length, `${p} ${size} seed ${seed}`).toBeGreaterThan(0);
            const first = tiles.indexOf(wet[0]!);
            expect(tiles.slice(first, first + wet.length)).toEqual(wet);
            expect(wet.length).toBeLessThanOrEqual(BALANCE.terrain.bridge.maxLength);
          } else {
            expect(wet, `${p} ${size} seed ${seed}`).toEqual([]);
          }
          let last = -1;
          for (const i of tiles) {
            if (isWaterTile(state, i)) continue;
            if (last >= 0) expect(Math.abs((world.elevation[i] ?? 0) - (world.elevation[last] ?? 0)), `${p} seed ${seed}`).toBeLessThanOrEqual(climb);
            last = i;
          }
          for (let i = 0; i < world.tree.length; i++) if (world.tree[i] !== 0) expect(isWaterTile(state, i)).toBe(false);
        }
      }
    }
  });

  it('presets look as named: hills without water and with relief, coast with a sea along one side, river and lakes with water', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const share = (p: MapPreset): number => {
        const { state } = preset(seed, p);
        return count(state.world.elevation, (h) => h < state.map.waterLevel) / state.world.elevation.length;
      };
      const hills = preset(seed, 'hills').state.world.elevation;
      expect(Math.max(...hills) - Math.min(...hills)).toBeGreaterThanOrEqual(100);
      expect(share('hills')).toBe(0);
      expect(share('coast')).toBeGreaterThan(0.1);
      expect(share('river')).toBeGreaterThan(0.02);
      expect(share('lakes')).toBeGreaterThan(0.05);
      // The coast's sea touches the map edge along a whole side.
      const { state, highway } = preset(seed, 'coast');
      const { width, height } = state.world;
      const side = (y: number): boolean => Array.from({ length: width }, (_, x) => isWaterTile(state, y * width + x)).every(Boolean);
      const sideX = (x: number): boolean => Array.from({ length: height }, (_, y) => isWaterTile(state, y * width + x)).every(Boolean);
      expect(highway.axis === 'horizontal' ? side(0) || side(height - 1) : sideX(0) || sideX(width - 1)).toBe(true);
    }
  });

  it('generates any preset within budget: ≤ 50 ms on 64, ≤ 200 ms on 128 (PLAN §8)', () => {
    for (const [size, budget] of [[64, 50], [128, 200]] as const) {
      for (const p of MAP_PRESETS) {
        const world = createWorld(size, size);
        const t0 = performance.now();
        generateMap(world, fork(9, MAPGEN_SALT), p);
        expect(performance.now() - t0, `${p} ${size}`).toBeLessThan(budget);
      }
    }
  });
});
