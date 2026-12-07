// Starting map (GAME_DESIGN §2; proto-5 §1): the terrain of the chosen preset (mapgen-terrain.ts, AP-44), a straight
// highway from edge to edge on a flat corridor — over land, or over the river on a bridge — and clustered trees from
// value noise, never on water. Also the growth traversal order (§6.3), which is restored from the seed, not saved
// (D-29). The flat preset draws exactly what proto-4's generator drew: the same RNG draws, every height 0.

import { BALANCE } from '../config/balance.ts';
import { fork, hash32, nextInt, nextU32, type RngState } from '../rng.ts';
import { RoadType, type MapPreset, type TileIndex } from '../types.ts';
import { generateTerrain, latticeValue, valueNoise, type Highway } from './mapgen-terrain.ts';
import type { World } from './world.ts';

export type { Highway } from './mapgen-terrain.ts';

/** Salt of the map generator's RNG, forked from the game seed (the simulation RNG is untouched). */
export const MAPGEN_SALT = 0x6d617067;
const GROWTH_ORDER_SALT = 0x67726f77;

/** Octave ids of the noise lattices (any distinct numbers). */
const OCTAVE = { base: 1, detail: 2, jitter: 3, species: 4, speciesPick: 5 } as const;

/** Allowed highway offsets (inclusive) for a map side: from `size/3` to `2·size/3`. */
export function highwayOffsetRange(side: number): { min: number; max: number } {
  const { min, max } = BALANCE.map.highwayOffset;
  return { min: Math.ceil(side * min), max: Math.floor(side * max) };
}

/** Distance from a tile to the highway line (perpendicular to its axis). */
export function highwayDistance(highway: Highway, x: number, y: number): number {
  return Math.abs((highway.axis === 'horizontal' ? y : x) - highway.offset);
}

/** How much a tile "wants" a tree: high values form clusters. */
function treeScore(seed: number, x: number, y: number): number {
  const { period, detailPeriod, detailWeight, jitter } = BALANCE.map.treeNoise;
  const base = valueNoise(seed, OCTAVE.base, period, x, y);
  const detail = valueNoise(seed, OCTAVE.detail, detailPeriod, x, y);
  return (1 - detailWeight) * base + detailWeight * detail + jitter * latticeValue(seed, OCTAVE.jitter, x, y);
}

/** Tree variant 1..N: species form patches with a share of other species mixed in. */
function treeVariant(seed: number, x: number, y: number): number {
  const { speciesPatch, speciesMix } = BALANCE.map.treeNoise;
  const variants: number = BALANCE.map.treeVariants;
  if (variants <= 1) return 1;
  const pick = hash32(seed, OCTAVE.speciesPick, x, y);
  // Ragged patch borders: the patch lookup is shifted by up to ±2 tiles per tile.
  const px = Math.floor((x + ((pick >>> 8) % 5) - 2) / speciesPatch);
  const py = Math.floor((y + ((pick >>> 16) % 5) - 2) / speciesPatch);
  const dominant = hash32(seed, OCTAVE.species, px, py) % variants;
  const mixed = (pick % 1000) / 1000 < speciesMix;
  const species = mixed ? (dominant + 1 + ((pick >>> 24) % (variants - 1))) % variants : dominant;
  return species + 1;
}

/**
 * Fills a fresh world (all layers zero) with the terrain of `preset` (`elevation`; its water level is
 * `BALANCE.terrain.waterLevel[preset]`), the highway (`road = 2`) and trees. Derived road layers are left to
 * `recomputeRoadNetwork` (`createNewGame` calls it). Advances `rng`.
 */
export function generateMap(world: World, rng: RngState, preset: MapPreset = 'flat'): Highway {
  const { width, height } = world;
  const axis = nextInt(rng, 2) === 0 ? 'horizontal' : 'vertical';
  const range = highwayOffsetRange(axis === 'horizontal' ? height : width);
  const highway: Highway = { axis, offset: range.min + nextInt(rng, range.max - range.min + 1) };
  const noiseSeed = nextU32(rng);
  const waterLevel = BALANCE.terrain.waterLevel[preset];
  if (preset !== 'flat') generateTerrain(world, preset, highway, waterLevel, rng);

  if (axis === 'horizontal') {
    for (let x = 0; x < width; x++) world.road[highway.offset * width + x] = RoadType.Highway;
  } else {
    for (let y = 0; y < height; y++) world.road[y * width + highway.offset] = RoadType.Highway;
  }

  // Trees go to the top `treeDensity` share of the land by noise score, away from the highway and off the water.
  const clearRadius = BALANCE.map.highwayTreeClearRadius;
  const scores = new Float64Array(width * height);
  const candidates: TileIndex[] = [];
  let land = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if ((world.elevation[i] ?? 0) < waterLevel) continue;
      land += 1;
      if (highwayDistance(highway, x, y) <= clearRadius) continue;
      scores[i] = treeScore(noiseSeed, x, y);
      candidates.push(i);
    }
  }
  candidates.sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || a - b);
  const count = Math.min(candidates.length, Math.round(BALANCE.map.treeDensity * land));
  for (let k = 0; k < count; k++) {
    const i = candidates[k] ?? 0;
    world.tree[i] = treeVariant(noiseSeed, i % width, Math.floor(i / width));
  }
  return highway;
}

/** A fresh permutation of `0..tileCount-1` for `seed` (Fisher–Yates on a forked RNG). */
export function createGrowthOrder(seed: number, tileCount: number): Uint32Array {
  const order = new Uint32Array(tileCount);
  for (let i = 0; i < tileCount; i++) order[i] = i;
  const rng = fork(seed, GROWTH_ORDER_SALT);
  for (let i = tileCount - 1; i > 0; i--) {
    const j = nextInt(rng, i + 1);
    const t = order[i] ?? 0;
    order[i] = order[j] ?? 0;
    order[j] = t;
  }
  return order;
}

const ORDER_CACHE_LIMIT = 4;
const orderCache = new Map<string, Uint32Array>();

/**
 * Growth traversal order of a map (GAME_DESIGN §6.3): a fixed permutation of tile indices derived
 * from the game seed and map size. Memoized and shared — callers must not mutate it. It is not
 * stored in GameState: equal seed and size always give the same order (D-29).
 */
export function growthOrder(seed: number, width: number, height: number): Uint32Array {
  const key = `${seed >>> 0}:${width}x${height}`;
  let order = orderCache.get(key);
  if (!order) {
    order = createGrowthOrder(seed >>> 0, width * height);
    if (orderCache.size >= ORDER_CACHE_LIMIT) {
      const oldest = orderCache.keys().next().value;
      if (oldest !== undefined) orderCache.delete(oldest);
    }
    orderCache.set(key, order);
  }
  return order;
}

/**
 * Tiles evaluated on day `day` of a month (0-based, e.g. `tick % daysPerMonth`): the order split into
 * `daysPerMonth` contiguous near-equal slices, so every tile is visited exactly once a month.
 */
export function growthSlice(order: Uint32Array, day: number): Uint32Array {
  const days = BALANCE.time.daysPerMonth;
  const d = ((Math.floor(day) % days) + days) % days;
  return order.subarray(Math.floor((order.length * d) / days), Math.floor((order.length * (d + 1)) / days));
}
