// Ground of one chunk: a quad per tile with vertex colours (grass with a deterministic hue noise),
// plus the earthen "skirt" under the map edge. Pure geometry (MeshData), no Babylon here.
//
// Extension points for T11 (zones and roads):
// - `groundTileColor` decides the colour of a tile's base quad — blend the zone tint in there;
// - `buildGroundChunk` has a marked place to merge road pieces and zone frames (MeshData) on top.

import type { GameState } from '../../core/state.ts';
import type { TileRect } from '../../core/types.ts';
import { hash32 } from '../../core/rng.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../../procgen/mesh-data.ts';
import { hex, mix, shade } from '../../procgen/palette.ts';
import type { ChunkLayer } from './chunk-manager.ts';

export const GRASS = hex(0x7cb455);
/** Drier, yellower grass the noise blends towards. */
export const GRASS_DRY = hex(0x9dbb5a);
const SOIL = hex(0x8a6a4a);
const SOIL_DEEP = hex(0x5e4632);
const SKIRT_DEPTH = 0.7;
const SKIRT_LIP = 0.08;

/** Patch size of the low-frequency meadow noise, in tiles. */
const PATCH = 6;

/** Value noise in [0, 1] on a `PATCH`-tile lattice, smoothly interpolated. */
function meadowNoise(seed: number, x: number, y: number): number {
  const gx = x / PATCH;
  const gy = y / PATCH;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = smooth(gx - x0);
  const fy = smooth(gy - y0);
  const at = (ix: number, iy: number): number => hash32(seed, ix, iy, 0x6e) / 0xffffffff;
  const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
  const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
  return top + (bottom - top) * fy;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Grass colour of a tile: meadow patches plus a light per-tile jitter. Deterministic per seed. */
export function grassColor(seed: number, x: number, y: number): Rgb {
  const h = hash32(seed, x, y);
  const jitter = (h & 0xffff) / 0xffff - 0.5;
  const warmJitter = (h >>> 16) / 0xffff - 0.5;
  const patch = meadowNoise(seed, x, y) - 0.5;
  const dry = Math.min(1, Math.max(0, 0.3 + patch * 0.7 + warmJitter * 0.08));
  return shade(mix(GRASS, GRASS_DRY, dry), 1 + jitter * 0.035 - patch * 0.06);
}

/** Base colour of a tile's ground quad. T11: tint zoned tiles here (`world.zone`). */
export function groundTileColor(state: GameState, x: number, y: number): Rgb {
  return grassColor(state.meta.seed, x, y);
}

/** Ground mesh of the tiles in `rect`, in world coordinates (tile (x, y) → [x, x+1] × [y, y+1]). */
export function buildGroundChunk(state: GameState, rect: TileRect): MeshData {
  const b = new MeshBuilder({ ao: null });
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      b.rect({ o: [x, 0, y], u: [1, 0, 0], v: [0, 0, 1] }, groundTileColor(state, x, y));
    }
  }
  // T11: merge road pieces (by `world.roadMask`) and zone frames for the tiles in `rect` here.
  return b.build();
}

/** Ground layer of the chunk manager: rebuilt when ground or roads change. */
export const groundLayer: ChunkLayer = {
  id: 'ground',
  channels: ['ground', 'roads'],
  castShadows: false,
  receiveShadows: true,
  build: (state, _chunk, rect) => buildGroundChunk(state, rect),
};

/** Earth cross-section under the map edge: makes the map read as a miniature diorama. */
export function buildMapSkirt(width: number, height: number): MeshData {
  const b = new MeshBuilder({ ao: null });
  const sides = [
    { o: [0, 0, 0], u: [width, 0, 0] }, // south edge, faces -Z (towards the camera)
    { o: [width, 0, 0], u: [0, 0, height] }, // east edge, faces +X (towards the camera)
    { o: [width, 0, height], u: [-width, 0, 0] },
    { o: [0, 0, height], u: [0, 0, -height] },
  ] as const;
  for (const { o, u } of sides) {
    b.rect({ o: [o[0], -SKIRT_LIP, o[2]], u, v: [0, SKIRT_LIP, 0] }, shade(GRASS, 0.8));
    b.rect({ o: [o[0], -SKIRT_DEPTH * 0.55, o[2]], u, v: [0, SKIRT_DEPTH * 0.55 - SKIRT_LIP, 0] }, SOIL);
    b.rect({ o: [o[0], -SKIRT_DEPTH, o[2]], u, v: [0, SKIRT_DEPTH * 0.45, 0] }, SOIL_DEEP);
  }
  return b.build();
}
