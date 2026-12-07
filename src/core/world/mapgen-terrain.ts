// Terrain presets of the map generator (GAME_DESIGN proto-5 §1, AP-44): heights in metres for Hills, Coast, River and
// Lakes from value noise of the seed, then the highway's flat corridor. SC4 maps are painted by the player in God Mode
// (research 01 §3), so the shapes are ours. Flat maps never come here (all heights stay 0).

import { BALANCE } from '../config/balance.ts';
import { hash32, nextInt, nextU32, type RngState } from '../rng.ts';
import type { MapPreset, TileIndex } from '../types.ts';
import type { World } from './world.ts';

/** A horizontal highway runs along X on row `offset`; a vertical one along Y on column `offset`. */
export interface Highway {
  axis: 'horizontal' | 'vertical';
  offset: number;
}

export function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function lattice(seed: number, octave: number, ix: number, iy: number): number {
  return hash32(seed, octave, ix, iy) / 0x1_0000_0000;
}

/** Value noise in [0, 1) on a lattice with `period`-tile cells, smoothly interpolated. */
export function valueNoise(seed: number, octave: number, period: number, x: number, y: number): number {
  const gx = x / period;
  const gy = y / period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = smoothstep(gx - x0);
  const fy = smoothstep(gy - y0);
  const a = lattice(seed, octave, x0, y0);
  const b = lattice(seed, octave, x0 + 1, y0);
  const c = lattice(seed, octave, x0, y0 + 1);
  const d = lattice(seed, octave, x0 + 1, y0 + 1);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

/** One lattice value in [0, 1) (per-tile jitter). */
export function latticeValue(seed: number, octave: number, x: number, y: number): number {
  return lattice(seed, octave, x, y);
}

/** Octave ids of the terrain lattices (distinct from the tree octaves 1–5 of mapgen.ts). */
const OCTAVE = { hills: 10, hillsMid: 11, hillsFine: 12, shore: 20, river: 30, riverWidth: 31, lake: 40, lakeFine: 41 } as const;

/**
 * Shapes of the presets, metres and tiles (AP-44). Hills span `hills.min..max` metres over the map; the coast's sea
 * takes `shore` of the side across the highway; the river is 3–5 tiles wide and runs across the highway, which
 * bridges it; lakes take the highest `lakeShare` of a lake noise that fades out near the highway. The highway and
 * one tile on each side (`corridor.half`) share a profile that climbs at most the road slope a tile, and the land
 * `corridor.blend` tiles further out eases into it.
 */
const SHAPE = {
  hills: { min: 6, max: 126, periods: [46, 19, 8], weights: [0.7, 0.22, 0.08] },
  coast: { shore: [0.14, 0.26], shorePeriod: 15, rise: 2, depth: 12, hills: 64, hillsFrom: 14 },
  river: { halfWidth: [1.6, 2.6], widthPeriod: 9, meander: 0.22, meanderPeriod: 22, bed: 3, valley: 14, hills: [26, 80] },
  lakes: { min: 22, max: 86, lakeShare: 0.12, flatten: 12, depth: 7, periods: [17, 7], weights: [0.75, 0.25], keepOff: 3, keepFade: 4 },
  corridor: { half: 1, blend: 5, smooth: 2 },
} as const;

/** Fractal value noise in [0, 1) from octaves of `periods` and `weights` (the weights sum to 1). */
function fbm(seed: number, octaves: readonly number[], periods: readonly number[], weights: readonly number[], x: number, y: number): number {
  let v = 0;
  for (let k = 0; k < periods.length; k++) v += (weights[k] ?? 0) * valueNoise(seed, octaves[k] ?? 0, periods[k] ?? 1, x, y);
  return v;
}

/** `values` rescaled from their own range onto [min, max] (a constant field goes to `min`). */
function rescale(values: Float64Array, min: number, max: number): void {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const k = hi > lo ? (max - min) / (hi - lo) : 0;
  for (let i = 0; i < values.length; i++) values[i] = min + ((values[i] ?? 0) - lo) * k;
}

/** Hills of the whole map, rescaled onto [min, max] metres. */
function hillField(seed: number, width: number, height: number, min: number, max: number): Float64Array {
  const { periods, weights } = SHAPE.hills;
  const octaves = [OCTAVE.hills, OCTAVE.hillsMid, OCTAVE.hillsFine];
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = fbm(seed, octaves, periods, weights, x, y);
  rescale(out, min, max);
  return out;
}

/** Tile index of (a along the highway, c across it). */
type At = (a: number, c: number) => TileIndex;

/**
 * Heights of `preset` into `world.elevation` (rounded metres, 0..`terrain.maxHeight`; water below `waterLevel`), the
 * highway's corridor included. Draws from `rng` (the map generator's own stream).
 */
export function generateTerrain(world: World, preset: Exclude<MapPreset, 'flat'>, highway: Highway, waterLevel: number, rng: RngState): void {
  const { width, height } = world;
  const seed = nextU32(rng);
  const horizontal = highway.axis === 'horizontal';
  const along = horizontal ? width : height;
  const across = horizontal ? height : width;
  const at: At = (a, c) => (horizontal ? c * width + a : a * width + c);
  const h = new Float64Array(width * height);

  if (preset === 'hills') h.set(hillField(seed, width, height, SHAPE.hills.min, SHAPE.hills.max));
  else if (preset === 'coast') coast(h, seed, nextInt(rng, 2) === 1, along, across, at, waterLevel, width, height);
  else if (preset === 'river') river(h, seed, along, across, at, waterLevel, width, height);
  else lakes(h, seed, highway, along, across, at, waterLevel, width, height);

  flattenCorridor(h, highway.offset, along, across, at, waterLevel, preset === 'river');
  const max = BALANCE.terrain.maxHeight;
  for (let i = 0; i < h.length; i++) {
    const raw = h[i] ?? 0;
    let v = Math.round(raw);
    // A land tile never rounds into the water and a water tile never onto land.
    if (raw >= waterLevel && v < waterLevel) v = waterLevel;
    if (raw < waterLevel && v >= waterLevel) v = waterLevel - 1;
    world.elevation[i] = Math.max(0, Math.min(max, v));
  }
}

/** The sea along one side across the highway (`farSide`: the side at c = across − 1); land rises from the shore. */
function coast(h: Float64Array, seed: number, farSide: boolean, along: number, across: number, at: At, waterLevel: number, width: number, height: number): void {
  const s = SHAPE.coast;
  const hills = hillField(seed, width, height, 0, s.hills);
  for (let a = 0; a < along; a++) {
    const shore = across * (s.shore[0] + (s.shore[1] - s.shore[0]) * valueNoise(seed, OCTAVE.shore, s.shorePeriod, a, 0));
    for (let c = 0; c < across; c++) {
      const t = (farSide ? across - 1 - c : c) + 0.5 - shore;
      const i = at(a, c);
      h[i] = t < 0
        ? waterLevel - 2 - Math.min(s.depth, -t * 2)
        : waterLevel + 1 + Math.min(t, 6) * s.rise + (hills[i] ?? 0) * smoothstep(clamp01(t / s.hillsFrom));
    }
  }
}

/** A meandering river across the highway, in a valley between hills. */
function river(h: Float64Array, seed: number, along: number, across: number, at: At, waterLevel: number, width: number, height: number): void {
  const s = SHAPE.river;
  const hills = hillField(seed, width, height, s.hills[0], s.hills[1]);
  for (let c = 0; c < across; c++) {
    const centre = along / 2 + along * s.meander * (2 * valueNoise(seed, OCTAVE.river, s.meanderPeriod, c, 0) - 1);
    const half = s.halfWidth[0] + (s.halfWidth[1] - s.halfWidth[0]) * valueNoise(seed, OCTAVE.riverWidth, s.widthPeriod, c, 0);
    for (let a = 0; a < along; a++) {
      const d = Math.abs(a + 0.5 - centre);
      const i = at(a, c);
      if (d <= half) {
        h[i] = waterLevel - 1 - s.bed * (1 - d / half);
      } else {
        const t = d - half;
        const bank = waterLevel + 1 + Math.min(t, 3) * 1.5;
        h[i] = Math.max(waterLevel + 1, bank + ((hills[i] ?? 0) - bank) * smoothstep(clamp01(t / s.valley)));
      }
    }
  }
}

/**
 * Hills with lakes where a lake noise is highest, kept off the highway (the noise fades to nothing within `keepOff`
 * tiles of it); the hills flatten towards every lake over `flatten` tiles, so shores are gentle.
 */
function lakes(h: Float64Array, seed: number, highway: Highway, along: number, across: number, at: At, waterLevel: number, width: number, height: number): void {
  const s = SHAPE.lakes;
  const hills = hillField(seed, width, height, s.min, s.max);
  const lake = new Float64Array(width * height);
  const values: number[] = [];
  let top = 0;
  for (let a = 0; a < along; a++) {
    for (let c = 0; c < across; c++) {
      const fade = smoothstep(clamp01((Math.abs(c - highway.offset) - s.keepOff) / s.keepFade));
      const g = fade * fbm(seed, [OCTAVE.lake, OCTAVE.lakeFine], s.periods, s.weights, a, c);
      lake[at(a, c)] = g;
      top = Math.max(top, g);
      values.push(g);
    }
  }
  values.sort((x, y) => y - x);
  const threshold = values[Math.floor(values.length * s.lakeShare)] ?? 1;
  const wet = new Uint8Array(width * height);
  for (let i = 0; i < lake.length; i++) if ((lake[i] ?? 0) >= threshold && threshold > 0) wet[i] = 1;
  const dist = gridDistance(wet, width, height, s.flatten);
  for (let i = 0; i < h.length; i++) {
    if (wet[i]) {
      h[i] = waterLevel - 1 - s.depth * clamp01(((lake[i] ?? 0) - threshold) / Math.max(1e-9, top - threshold));
    } else {
      const k = smoothstep(clamp01(((dist[i] ?? 0) - 1) / s.flatten));
      h[i] = waterLevel + 1 + ((hills[i] ?? 0) - waterLevel - 1) * k;
    }
  }
}

/** 4-neighbour step distance from every tile to the nearest `source` tile, capped at `cap`. */
function gridDistance(source: Uint8Array, width: number, height: number, cap: number): Uint8Array {
  const out = new Uint8Array(width * height).fill(cap);
  const queue = new Int32Array(width * height);
  let tail = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i]) {
      out[i] = 0;
      queue[tail++] = i;
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head] ?? 0;
    const d = (out[i] ?? 0) + 1;
    if (d >= cap) continue;
    const x = i % width;
    const visit = (j: number): void => {
      if ((out[j] ?? 0) > d) {
        out[j] = d;
        queue[tail++] = j;
      }
    };
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < width * height) visit(i + width);
  }
  return out;
}

/**
 * The highway's flat corridor (AP-44): the highway and `half` tiles on each side share a profile along the highway
 * that changes at most `slope.road` metres a tile, and the land up to `blend` tiles further out eases into it. Where
 * the river crosses (`bridge`), the water stays and the highway bridges it at the same grade.
 */
function flattenCorridor(h: Float64Array, offset: number, along: number, across: number, at: At, waterLevel: number, bridge: boolean): void {
  const { half, blend, smooth } = SHAPE.corridor;
  const step = BALANCE.terrain.slope.road;
  const wet = (a: number): boolean => bridge && (h[at(a, offset)] ?? 0) < waterLevel;
  const raw = new Float64Array(along);
  for (let a = 0; a < along; a++) {
    let sum = 0;
    let n = 0;
    for (let c = offset - half; c <= offset + half; c++) {
      if (c < 0 || c >= across) continue;
      sum += Math.max(waterLevel + 1, h[at(a, c)] ?? 0);
      n += 1;
    }
    raw[a] = n > 0 ? sum / n : waterLevel + 1;
  }
  // A moving average along the highway, over land only.
  const profile = new Float64Array(along);
  for (let a = 0; a < along; a++) {
    let sum = 0;
    let n = 0;
    for (let k = a - smooth; k <= a + smooth; k++) {
      if (k < 0 || k >= along || wet(k)) continue;
      sum += raw[k] ?? 0;
      n += 1;
    }
    profile[a] = n > 0 ? sum / n : (raw[a] ?? 0);
  }
  // Whole metres, then the climb a tile limited forward and backward (a bridge spans its water at the same grade).
  for (let a = 0; a < along; a++) profile[a] = Math.max(waterLevel + 1, Math.round(profile[a] ?? 0));
  for (const dir of [1, -1] as const) {
    let last = -1;
    for (let k = 0; k < along; k++) {
      const a = dir === 1 ? k : along - 1 - k;
      if (wet(a)) continue;
      if (last >= 0) {
        const room = step * Math.abs(a - last);
        const prev = profile[last] ?? 0;
        profile[a] = Math.min(prev + room, Math.max(prev - room, profile[a] ?? 0));
      }
      last = a;
    }
  }
  for (let a = 0; a < along; a++) {
    if (wet(a)) continue;
    const p = profile[a] ?? 0;
    for (let d = -half - blend; d <= half + blend; d++) {
      const c = offset + d;
      if (c < 0 || c >= across) continue;
      const i = at(a, c);
      const out = Math.abs(d) - half;
      if (out <= 0) {
        h[i] = p;
        continue;
      }
      const cur = h[i] ?? 0;
      if (cur < waterLevel) continue;
      const k = smoothstep(clamp01(out / (blend + 1)));
      h[i] = Math.max(waterLevel, p + (cur - p) * k);
    }
  }
}
