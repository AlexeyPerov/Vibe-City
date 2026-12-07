// Ground of one chunk (D-17): grass with a deterministic hue noise, empty zoned lots (tint and frame
// in the zone colour, one frame line per density level — P2-08), landfill dirt, road and highway
// pieces by `roadMask`. Pure geometry (MeshData), no Babylon here. The land around the map is
// `render/backdrop.ts` (T18). A map with terrain (P5-01) is drawn by ground-terrain.ts from the same
// tiles, laid on the heights, with water and bridges; a flat map takes the plain path here.
//
// Road pieces are cached per (road type, piece, rotation) and copied into the chunk with a shift.
// Lots with a building show plain grass: the building's own lot slab (T09) covers them.

import type { WorldChange } from '../../core/events.ts';
import { RoadMask } from '../../core/rules/roads.ts';
import type { GameState } from '../../core/state.ts';
import { DensityCode, RoadType, ZoneType, zoneKeyOf, type TileRect, type ZoneKey } from '../../core/types.ts';
import { hash32 } from '../../core/rng.ts';
import { CHUNK_SIZE, chunkIdOf, chunksInRect, type ChunkId } from '../../core/world/chunks.ts';
import type { World } from '../../core/world/world.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../../procgen/mesh-data.ts';
import { desaturate, hex, mix, shade } from '../../procgen/palette.ts';
import { LANDFILL_GROUND } from '../../procgen/waste/index.ts';
import type { ChunkLayer } from './chunk-manager.ts';
import { buildHighwayPiece, buildRoadPiece, highwayPieceFor, roadPieceFor, type RoadPiece } from './road-pieces.ts';
import { highwayAlongX } from '../terrain/bridges.ts';
import { terrainOf } from '../terrain/height-sampler.ts';
import { buildTerrainGroundChunk } from './ground-terrain.ts';

/** Meadow green: soft and a little warm, not acid under the full sun (T18). */
export const GRASS = hex(0x7da355);
/** Drier, yellower grass the noise blends towards. */
export const GRASS_DRY = hex(0x9cad60);
/** Lusher, darker grass in the low spots of the meadow noise. */
export const GRASS_LUSH = hex(0x699550);

/** Patch size of the low-frequency meadow noise, in tiles. */
const PATCH = 6;

/** Zone colours (GAME_DESIGN §13): R green, C blue, I amber. */
export const ZONE_COLORS: Readonly<Record<ZoneKey, Rgb>> = {
  R: hex(0x2fd08a),
  C: hex(0x3a8ef0),
  I: hex(0xf2a42a),
};
/**
 * Share of the zone colour in the lot tint and in the lot frame (the rest is the tile's grass, its
 * green toned down under the tint so blue and amber do not turn teal and olive).
 */
const ZONE_TINT = 0.34;
const TINT_DESATURATE = 0.45;
const ZONE_FRAME = 0.85;
/** The frame line is a lighter zone colour, so it reads as a plot outline on any grass. */
const FRAME_LIGHT = 0.3;
const WHITE = hex(0xffffff);
/** Lot frame: a line `FRAME_WIDTH` wide, `FRAME_INSET` in from the tile edge. */
const FRAME_INSET = 0.04;
const FRAME_WIDTH = 0.035;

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
  // Patches run from lush (low) over the plain meadow to dry (high).
  const t = patch * 1.4 + warmJitter * 0.1;
  const base = t < 0 ? mix(GRASS, GRASS_LUSH, Math.min(1, -t * 1.2)) : mix(GRASS, GRASS_DRY, Math.min(0.8, t * 1.2));
  return shade(base, 1 + jitter * 0.035);
}

/** Zone shown on a tile's ground: zoned and without a building (roads are never zoned). */
export function lotZone(world: World, i: number): ZoneKey | null {
  return world.building[i] === 0 ? zoneKeyOf(world.zone[i] ?? ZoneType.None) : null;
}

/** Main colour of a non-road tile: grass, tinted on an empty zoned lot. */
export function groundTileColor(state: GameState, x: number, y: number): Rgb {
  const grass = grassColor(state.meta.seed, x, y);
  const zone = lotZone(state.world, y * state.world.width + x);
  return zone ? lotTint(grass, zone) : grass;
}

function lotTint(grass: Rgb, zone: ZoneKey): Rgb {
  return mix(desaturate(grass, TINT_DESATURATE), ZONE_COLORS[zone], ZONE_TINT);
}

/** Square ring [a, 1 − a] minus [b, 1 − b] of the tile at (x, y), as four quads. */
function ring(b: MeshBuilder, x: number, y: number, a: number, inner: number, color: Rgb): void {
  const quad = (u0: number, v0: number, u1: number, v1: number): void => {
    b.rect({ o: [x + u0, 0, y + v0], u: [u1 - u0, 0, 0], v: [0, 0, v1 - v0] }, color);
  };
  quad(a, a, 1 - a, inner);
  quad(a, 1 - inner, 1 - a, 1 - a);
  quad(a, inner, inner, 1 - inner);
  quad(1 - inner, inner, 1 - a, 1 - inner);
}

/**
 * Frame lines of an empty lot by density (P2-08): low one line, medium two, high three — concentric,
 * each `[inset, width]` from the tile edge. The zone colour stays the tint; the count tells the density.
 */
export const DENSITY_FRAMES: Readonly<Record<1 | 2 | 3, readonly (readonly [number, number])[]>> = {
  1: [[FRAME_INSET, FRAME_WIDTH]],
  2: [[FRAME_INSET, FRAME_WIDTH], [0.12, 0.026]],
  3: [[FRAME_INSET, FRAME_WIDTH], [0.12, 0.026], [0.19, 0.022]],
};

/** Frame lines drawn on a lot of `density` (DensityCode); `none` on an R/C/I lot counts as low. */
export function densityFrames(density: number): readonly (readonly [number, number])[] {
  return DENSITY_FRAMES[density === DensityCode.high ? 3 : density === DensityCode.medium ? 2 : 1];
}

/** Empty zoned lot: tinted grass with frame lines in the zone colour, one per density level. */
export function zonedLot(b: MeshBuilder, x: number, y: number, grass: Rgb, zone: ZoneKey, density: number): void {
  const tint = lotTint(grass, zone);
  const frame = mix(grass, mix(ZONE_COLORS[zone], WHITE, FRAME_LIGHT), ZONE_FRAME);
  let edge = 0;
  for (const [inset, width] of densityFrames(density)) {
    ring(b, x, y, edge, inset, tint);
    ring(b, x, y, inset, inset + width, frame);
    edge = inset + width;
  }
  b.rect({ o: [x + edge, 0, y + edge], u: [1 - 2 * edge, 0, 0], v: [0, 0, 1 - 2 * edge] }, tint);
}

/**
 * Landfill tile (P2-05/P2-08): a light dirt berm around a darker pit; the fence and the heap are the
 * waste layer's (chunks/waste.ts). The berm is narrow where the neighbour is landfill too, so a
 * landfill of many tiles reads as one site cut into cells.
 */
export function landfillTile(b: MeshBuilder, world: World, x: number, y: number, seed: number): void {
  const h = hash32(seed, x, y, 0x1af);
  const k = 1 + ((h & 0xff) / 0xff - 0.5) * 0.06;
  const berm = shade(LANDFILL_GROUND.berm, k);
  const pit = shade(mix(LANDFILL_GROUND.pit, LANDFILL_GROUND.pitDark, ((h >>> 8) & 0xff) / 0xff), k);
  const fill = (dx: number, dy: number): boolean => isLandfill(world, x + dx, y + dy);
  const w = 0.1;
  const n = 0.05;
  const x0 = fill(-1, 0) ? n : w;
  const x1 = 1 - (fill(1, 0) ? n : w);
  const z0 = fill(0, -1) ? n : w;
  const z1 = 1 - (fill(0, 1) ? n : w);
  b.rect({ o: [x, 0, y], u: [1, 0, 0], v: [0, 0, z0] }, berm);
  b.rect({ o: [x, 0, y + z1], u: [1, 0, 0], v: [0, 0, 1 - z1] }, berm);
  b.rect({ o: [x, 0, y + z0], u: [x0, 0, 0], v: [0, 0, z1 - z0] }, berm);
  b.rect({ o: [x + x1, 0, y + z0], u: [1 - x1, 0, 0], v: [0, 0, z1 - z0] }, berm);
  b.rect({ o: [x + x0, 0, y + z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, pit);
}

export function isLandfill(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height && world.zone[y * world.width + x] === ZoneType.Landfill;
}

/** Piece shown on a road tile. */
export function roadPieceAt(world: World, x: number, y: number): { type: RoadType; piece: RoadPiece } {
  const i = y * world.width + x;
  const type = (world.road[i] ?? RoadType.None) as RoadType;
  const mask = world.roadMask[i] ?? 0;
  const piece = type === RoadType.Highway ? highwayPieceFor(mask, highwayAlongX(world, x, y)) : roadPieceFor(mask);
  return { type, piece };
}

const pieceCache = new Map<string, MeshData>();

/** Geometry of a piece in tile-local coordinates, built once per (type, piece, rotation). */
export function roadPieceMesh(type: RoadType, piece: RoadPiece): MeshData {
  const highway = type === RoadType.Highway;
  const key = `${highway ? 'highway' : 'road'}:${piece.piece}:${piece.rotation}`;
  let mesh = pieceCache.get(key);
  if (!mesh) {
    mesh = highway ? buildHighwayPiece(piece) : buildRoadPiece(piece);
    pieceCache.set(key, mesh);
  }
  return mesh;
}

interface PlacedPiece {
  mesh: MeshData;
  x: number;
  z: number;
}

/** `base` followed by every piece shifted to its tile: one allocation per array. */
function withPieces(base: MeshData, pieces: readonly PlacedPiece[]): MeshData {
  let vertices = base.positions.length / 3;
  let indexCount = base.indices.length;
  for (const p of pieces) {
    vertices += p.mesh.positions.length / 3;
    indexCount += p.mesh.indices.length;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 4);
  const indices = new Uint32Array(indexCount);
  positions.set(base.positions);
  normals.set(base.normals);
  colors.set(base.colors);
  indices.set(base.indices);
  let v = base.positions.length / 3;
  let n = base.indices.length;
  for (const { mesh, x, z } of pieces) {
    const src = mesh.positions;
    for (let k = 0; k < src.length; k += 3) {
      positions[v * 3 + k] = src[k]! + x;
      positions[v * 3 + k + 1] = src[k + 1]!;
      positions[v * 3 + k + 2] = src[k + 2]! + z;
    }
    normals.set(mesh.normals, v * 3);
    colors.set(mesh.colors, v * 4);
    for (let k = 0; k < mesh.indices.length; k++) indices[n + k] = mesh.indices[k]! + v;
    v += src.length / 3;
    n += mesh.indices.length;
  }
  return { positions, normals, colors, indices };
}

/** Ground mesh of the tiles in `rect`, in world coordinates (tile (x, y) → [x, x+1] × [y, y+1]). */
export function buildGroundChunk(state: GameState, rect: TileRect): MeshData {
  // Terrain (P5-01): draped, with water and bridges. A flat map keeps the plain path below, exactly as before.
  const terrain = terrainOf(state);
  if (!terrain.flat) return buildTerrainGroundChunk(state, rect, terrain);
  const { world } = state;
  const b = new MeshBuilder({ ao: null });
  const pieces: PlacedPiece[] = [];
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = y * world.width + x;
      if (world.road[i] !== RoadType.None) {
        const { type, piece } = roadPieceAt(world, x, y);
        pieces.push({ mesh: roadPieceMesh(type, piece), x, z: y });
        continue;
      }
      if (world.zone[i] === ZoneType.Landfill) {
        landfillTile(b, world, x, y, state.meta.seed);
        continue;
      }
      const grass = grassColor(state.meta.seed, x, y);
      const zone = lotZone(world, i);
      if (zone) zonedLot(b, x, y, grass, zone, world.density[i] ?? DensityCode.low);
      else b.rect({ o: [x, 0, y], u: [1, 0, 0], v: [0, 0, 1] }, grass);
    }
  }
  return withPieces(b.build(), pieces);
}

/**
 * Chunks whose ground a change makes stale: zones and road masks (`ground`, `roads`; a road edit
 * marks the changed masks of its neighbours, in whatever chunk they lie), plus zoned lots that got
 * or lost a building. Stage and state changes of a standing building leave the ground alone.
 */
export function groundChunksFor(change: WorldChange, world: World): Set<ChunkId> {
  const out = new Set<ChunkId>([...change.dirty.chunks.ground, ...change.dirty.chunks.roads]);
  // A landfill tile's berm follows its neighbours: a zone edit on a chunk's edge reaches the next chunk.
  for (const i of change.dirty.tiles.ground) {
    const x = i % world.width;
    const y = (i - x) / world.width;
    const cx = x % CHUNK_SIZE;
    const cy = y % CHUNK_SIZE;
    if (cx !== 0 && cy !== 0 && cx !== CHUNK_SIZE - 1 && cy !== CHUNK_SIZE - 1) continue;
    const near = isLandfill(world, x, y) || isLandfill(world, x - 1, y) || isLandfill(world, x + 1, y) || isLandfill(world, x, y - 1) || isLandfill(world, x, y + 1);
    if (near) for (const id of chunksInRect(world, { x: x - 1, y: y - 1, w: 3, h: 3 })) out.add(id);
  }
  const tiles = change.dirty.tiles.buildings;
  if (tiles.size === 0) return out;
  const added = new Set(change.buildingsAdded);
  for (const i of tiles) {
    if (world.zone[i] === ZoneType.None) continue;
    const id = world.building[i] ?? 0;
    if (id === 0 || added.has(id)) out.add(chunkIdOf(world, i % world.width, Math.floor(i / world.width)));
  }
  return out;
}

/** Ground layer of the chunk manager. */
export const groundLayer: ChunkLayer = {
  id: 'ground',
  channels: ['ground', 'roads'],
  castShadows: false,
  receiveShadows: true,
  affectedChunks: groundChunksFor,
  build: (state, _chunk, rect) => buildGroundChunk(state, rect),
};
