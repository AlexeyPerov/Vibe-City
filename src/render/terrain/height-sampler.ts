// The terrain as the renderer draws it (P5-01, ARCHITECTURE §7): one height field shared by the ground, the roads, the
// buildings, decor, helpers, picking and the camera, so everything that stands on the ground meets it.
//
// Every tile is drawn as a fan of four triangles ("facets") around its centre: the centre lies at the tile's own height
// (`world.elevation`, metres / `METRES_PER_TILE` = world units), the corners at the average of the tiles around them.
// A tile's height is therefore exactly where the simulation puts it, and a lone water tile still dips to its bed.
//
// Shores: a corner touching land and water lies at the water level; a corner touching only land averages only land,
// one touching only water averages the beds. Land tiles thus never dip below the water (their centres and corners are
// at or above it) and water tiles are below it everywhere but on their shore edges. The water itself is a plane at
// `waterY` over the water tiles only (chunks/ground.ts).
//
// Heights never change after a city is founded (no terraforming), so a sampler is built once per world
// (`terrainOf`) and lives as long as it.

import { METRES_PER_TILE } from '../../core/world/terrain.ts';
import type { TileRect } from '../../core/types.ts';
import type { World } from '../../core/world/world.ts';

/** What the sampler reads: the world's `elevation` layer and the map's water level (metres). */
export interface TerrainSource {
  readonly world: World;
  readonly map: { readonly waterLevel: number };
}

/** Heights equal within this (world units) count as level. */
const EPS = 1e-6;

/** A facet: which two corners of the tile it spans, in local (s, t) with s along the edge, t in from it. */
export type Facet = 0 | 1 | 2 | 3;

export class TerrainSampler {
  readonly width: number;
  readonly height: number;
  /** Water level in metres and in world units (0 on a map without water). */
  readonly waterLevel: number;
  readonly waterY: number;
  /** Any water tile on the map. */
  readonly hasWater: boolean;
  /** Every height 0 and no water: the ground is the plane y = 0 (a flat map draws exactly as before proto-5). */
  readonly flat: boolean;
  /** Ground height of the tile corners, `(width + 1) × (height + 1)`, row by row (world units). */
  readonly corners: Float32Array;
  /** Ground height of the tile centres (the tile's own height), row by row (world units). */
  readonly centres: Float32Array;
  /** 1 on water tiles. */
  readonly water: Uint8Array;
  /** 1 on tiles whose five heights lie in one plane (fast paths: no facet clipping). */
  readonly planar: Uint8Array;
  /** Lowest and highest point of the ground and the water (world units). */
  readonly minY: number;
  readonly maxY: number;
  /** The world it was built for. */
  readonly world: World;

  constructor(world: World, waterLevel: number) {
    this.world = world;
    const { width, height, elevation } = world;
    this.width = width;
    this.height = height;
    this.waterLevel = waterLevel;
    this.waterY = waterLevel / METRES_PER_TILE;
    const size = width * height;
    this.water = new Uint8Array(size);
    this.centres = new Float32Array(size);
    let anyWater = false;
    let anyHeight = false;
    for (let i = 0; i < size; i++) {
      const h = elevation[i] ?? 0;
      if (h !== 0) anyHeight = true;
      if (h < waterLevel) {
        this.water[i] = 1;
        anyWater = true;
      }
      this.centres[i] = h / METRES_PER_TILE;
    }
    this.hasWater = anyWater;
    this.flat = !anyHeight && !anyWater;
    const cw = width + 1;
    this.corners = new Float32Array(cw * (height + 1));
    let minY = anyWater ? this.waterY : Infinity;
    let maxY = anyWater ? this.waterY : -Infinity;
    for (let cz = 0; cz <= height; cz++) {
      for (let cx = 0; cx <= width; cx++) {
        let land = 0;
        let landSum = 0;
        let wet = 0;
        let wetSum = 0;
        for (let dz = -1; dz <= 0; dz++) {
          for (let dx = -1; dx <= 0; dx++) {
            const tx = cx + dx;
            const tz = cz + dz;
            if (tx < 0 || tz < 0 || tx >= width || tz >= height) continue;
            const i = tz * width + tx;
            if (this.water[i]) {
              wet++;
              wetSum += this.centres[i]!;
            } else {
              land++;
              landSum += this.centres[i]!;
            }
          }
        }
        const y = land > 0 && wet > 0 ? this.waterY : land > 0 ? landSum / land : wet > 0 ? wetSum / wet : 0;
        this.corners[cz * cw + cx] = y;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    for (let i = 0; i < size; i++) {
      const y = this.centres[i]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.minY = minY === Infinity ? 0 : minY;
    this.maxY = maxY === -Infinity ? 0 : maxY;
    this.planar = new Uint8Array(size);
    for (let tz = 0; tz < height; tz++) {
      for (let tx = 0; tx < width; tx++) {
        const a = this.corners[tz * cw + tx]!;
        const b = this.corners[tz * cw + tx + 1]!;
        const p = this.corners[(tz + 1) * cw + tx]!;
        const q = this.corners[(tz + 1) * cw + tx + 1]!;
        const c = this.centres[tz * width + tx]!;
        if (Math.abs(a + q - b - p) < EPS && Math.abs(c - (a + q) / 2) < EPS) this.planar[tz * width + tx] = 1;
      }
    }
  }

  /** Ground height of corner (cx, cz), 0 ≤ cx ≤ width (clamped). */
  corner(cx: number, cz: number): number {
    const x = cx < 0 ? 0 : cx > this.width ? this.width : cx;
    const z = cz < 0 ? 0 : cz > this.height ? this.height : cz;
    return this.corners[z * (this.width + 1) + x]!;
  }

  /** Ground height at the centre of tile (tx, tz) (clamped to the map). */
  centre(tx: number, tz: number): number {
    return this.centres[this.#tile(tx, tz)]!;
  }

  /** Whether tile (tx, tz) (clamped to the map) is water. */
  isWater(tx: number, tz: number): boolean {
    return this.water[this.#tile(tx, tz)] === 1;
  }

  /** Whether all five heights of the tile are equal (nothing to drape: a constant lift). */
  isLevel(tx: number, tz: number): boolean {
    const i = this.#tile(tx, tz);
    if (!this.planar[i]) return false;
    const x = i % this.width;
    const z = (i - x) / this.width;
    const a = this.corner(x, z);
    return Math.abs(a - this.corner(x + 1, z)) < EPS && Math.abs(a - this.corner(x, z + 1)) < EPS;
  }

  /** What the eye sees at the tile's centre: its ground, or the water over a water tile. */
  tileSurface(tx: number, tz: number): number {
    const i = this.#tile(tx, tz);
    return this.water[i] ? Math.max(this.centres[i]!, this.waterY) : this.centres[i]!;
  }

  /** Ground height at world (x, z) on the facets; points off the map take the nearest edge point. */
  groundY(x: number, z: number): number {
    const { tx, tz, u, v } = this.#locate(x, z);
    return this.#facetHeight(tx, tz, u, v);
  }

  /** Top of the ground or the water at world (x, z): where overlays and helpers lie. */
  surfaceY(x: number, z: number): number {
    const g = this.groundY(x, z);
    return this.hasWater && g < this.waterY ? this.waterY : g;
  }

  /**
   * Smooth ground normal at (x, z): the normals at the facet's two corners and the centre, interpolated across it.
   * Written into `out` (x, y, z), unit length.
   */
  normalAt(x: number, z: number, out: [number, number, number] = [0, 1, 0]): [number, number, number] {
    const { tx, tz, u, v } = this.#locate(x, z);
    const facet = facetOf(u, v);
    const [s, t] = facetLocal(facet, u, v);
    const [c1x, c1z, c2x, c2z] = FACET_CORNERS[facet]!;
    const w1 = 1 - s - t;
    const w2 = s - t;
    const wc = 2 * t;
    const n1 = this.#cornerGradient(tx + c1x, tz + c1z);
    const n2 = this.#cornerGradient(tx + c2x, tz + c2z);
    const nc = this.#centreGradient(tx, tz);
    const gx = w1 * n1[0] + w2 * n2[0] + wc * nc[0];
    const gz = w1 * n1[1] + w2 * n2[1] + wc * nc[1];
    const len = Math.hypot(gx, 1, gz);
    out[0] = -gx / len;
    out[1] = 1 / len;
    out[2] = -gz / len;
    return out;
  }

  /** Lowest and highest ground (corners and centres) under `rect` (clipped to the map). */
  footprintRange(rect: TileRect): { min: number; max: number } {
    const x0 = Math.max(0, rect.x);
    const z0 = Math.max(0, rect.y);
    const x1 = Math.min(this.width, rect.x + rect.w);
    const z1 = Math.min(this.height, rect.y + rect.h);
    let min = Infinity;
    let max = -Infinity;
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const y = this.corner(cx, cz);
        if (y < min) min = y;
        if (y > max) max = y;
      }
    }
    for (let tz = z0; tz < z1; tz++) {
      for (let tx = x0; tx < x1; tx++) {
        const y = this.centres[tz * this.width + tx]!;
        if (y < min) min = y;
        if (y > max) max = y;
      }
    }
    return min === Infinity ? { min: 0, max: 0 } : { min, max };
  }

  /** Where a building on `rect` stands: the highest ground under it, never below the water. */
  footprintTop(rect: TileRect): number {
    const top = this.footprintRange(rect).max;
    return this.hasWater ? Math.max(top, this.waterY) : top;
  }

  /** Tile index of (tx, tz) clamped to the map. */
  #tile(tx: number, tz: number): number {
    const x = tx < 0 ? 0 : tx >= this.width ? this.width - 1 : tx;
    const z = tz < 0 ? 0 : tz >= this.height ? this.height - 1 : tz;
    return z * this.width + x;
  }

  #locate(x: number, z: number): { tx: number; tz: number; u: number; v: number } {
    const cx = x < 0 ? 0 : x > this.width ? this.width : x;
    const cz = z < 0 ? 0 : z > this.height ? this.height : z;
    const tx = Math.min(this.width - 1, Math.floor(cx));
    const tz = Math.min(this.height - 1, Math.floor(cz));
    return { tx, tz, u: cx - tx, v: cz - tz };
  }

  #facetHeight(tx: number, tz: number, u: number, v: number): number {
    const i = tz * this.width + tx;
    const cw = this.width + 1;
    const a = this.corners[tz * cw + tx]!;
    const b = this.corners[tz * cw + tx + 1]!;
    const p = this.corners[(tz + 1) * cw + tx]!;
    if (this.planar[i]) return a + (b - a) * u + (p - a) * v;
    const q = this.corners[(tz + 1) * cw + tx + 1]!;
    const c = this.centres[i]!;
    const facet = facetOf(u, v);
    const [s, t] = facetLocal(facet, u, v);
    const [h1, h2] = facet === 0 ? [a, b] : facet === 1 ? [b, q] : facet === 2 ? [q, p] : [p, a];
    return (1 - s - t) * h1 + (s - t) * h2 + 2 * t * c;
  }

  /** Height gradient (d/dx, d/dz) at a corner, by central differences over the corner grid. */
  #cornerGradient(cx: number, cz: number): [number, number] {
    const l = Math.max(0, cx - 1);
    const r = Math.min(this.width, cx + 1);
    const t = Math.max(0, cz - 1);
    const d = Math.min(this.height, cz + 1);
    const gx = r > l ? (this.corner(r, cz) - this.corner(l, cz)) / (r - l) : 0;
    const gz = d > t ? (this.corner(cx, d) - this.corner(cx, t)) / (d - t) : 0;
    return [gx, gz];
  }

  /** Height gradient at a tile's centre: that of the bilinear patch over its corners. */
  #centreGradient(tx: number, tz: number): [number, number] {
    const a = this.corner(tx, tz);
    const b = this.corner(tx + 1, tz);
    const p = this.corner(tx, tz + 1);
    const q = this.corner(tx + 1, tz + 1);
    return [(b + q - a - p) / 2, (p + q - a - b) / 2];
  }
}

/** Corner offsets (first, second) of each facet: north (0,0)→(1,0), east (1,0)→(1,1), south (1,1)→(0,1), west (0,1)→(0,0). */
export const FACET_CORNERS: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 1, 0],
  [1, 0, 1, 1],
  [1, 1, 0, 1],
  [0, 1, 0, 0],
];

/** The facet of a tile-local point (u, v) ∈ [0, 1]²: the triangle between the centre and the nearest edge. */
export function facetOf(u: number, v: number): Facet {
  if (v <= u && v <= 1 - u) return 0;
  if (u >= v && u >= 1 - v) return 1;
  if (v >= u && v >= 1 - u) return 2;
  return 3;
}

/** (s, t) of a point in its facet: s along the edge from the facet's first corner, t in from the edge (0..½). */
export function facetLocal(facet: Facet, u: number, v: number): [number, number] {
  switch (facet) {
    case 0:
      return [u, v];
    case 1:
      return [v, 1 - u];
    case 2:
      return [1 - u, 1 - v];
    default:
      return [1 - v, u];
  }
}

const cache = new WeakMap<World, TerrainSampler>();

/**
 * The sampler of a state's terrain, built once per world (heights never change after founding): a new game or a load
 * brings a new world and so a new sampler.
 */
export function terrainOf(t: TerrainSource): TerrainSampler {
  let sampler = cache.get(t.world);
  if (!sampler || sampler.waterLevel !== t.map.waterLevel) {
    sampler = new TerrainSampler(t.world, t.map.waterLevel);
    cache.set(t.world, sampler);
  }
  return sampler;
}

/** Where a building on `rect` stands (its lot's base): 0 on a flat map, else the highest ground under it. */
export function footprintBase(t: TerrainSource, rect: TileRect): number {
  const terrain = terrainOf(t);
  return terrain.flat ? 0 : terrain.footprintTop(rect);
}
