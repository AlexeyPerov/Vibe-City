// Ground of one chunk (D-17): grass with a deterministic hue noise, empty zoned lots (tint and frame
// in the zone colour), road and highway pieces by `roadMask`; plus the earthen skirt under the map
// edge. Pure geometry (MeshData), no Babylon here.
//
// Road pieces are cached per (road type, piece, rotation) and copied into the chunk with a shift.
// Lots with a building show plain grass: the building's own lot slab (T09) covers them.

import type { WorldChange } from '../../core/events.ts';
import { RoadMask } from '../../core/rules/roads.ts';
import type { GameState } from '../../core/state.ts';
import { RoadType, ZoneType, zoneKeyOf, type TileRect, type ZoneKey } from '../../core/types.ts';
import { hash32 } from '../../core/rng.ts';
import { chunkIdOf, type ChunkId } from '../../core/world/chunks.ts';
import type { World } from '../../core/world/world.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../../procgen/mesh-data.ts';
import { desaturate, hex, mix, shade } from '../../procgen/palette.ts';
import type { ChunkLayer } from './chunk-manager.ts';
import { buildHighwayPiece, buildRoadPiece, highwayPieceFor, roadPieceFor, type RoadPiece } from './road-pieces.ts';

export const GRASS = hex(0x7cb455);
/** Drier, yellower grass the noise blends towards. */
export const GRASS_DRY = hex(0x9dbb5a);
const SOIL = hex(0x8a6a4a);
const SOIL_DEEP = hex(0x5e4632);
const SKIRT_DEPTH = 0.7;
const SKIRT_LIP = 0.08;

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
  const dry = Math.min(1, Math.max(0, 0.3 + patch * 0.7 + warmJitter * 0.08));
  return shade(mix(GRASS, GRASS_DRY, dry), 1 + jitter * 0.035 - patch * 0.06);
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

/** Empty zoned lot: tinted grass with a thin frame line in the zone colour. */
function zonedLot(b: MeshBuilder, x: number, y: number, grass: Rgb, zone: ZoneKey): void {
  const tint = lotTint(grass, zone);
  const frame = mix(grass, mix(ZONE_COLORS[zone], WHITE, FRAME_LIGHT), ZONE_FRAME);
  const inner = FRAME_INSET + FRAME_WIDTH;
  ring(b, x, y, 0, FRAME_INSET, tint);
  ring(b, x, y, FRAME_INSET, inner, frame);
  b.rect({ o: [x + inner, 0, y + inner], u: [1 - 2 * inner, 0, 0], v: [0, 0, 1 - 2 * inner] }, tint);
}

/** Lanes of a highway tile run along X when a highway neighbour lies east or west of it. */
function highwayAlongX(world: World, x: number, y: number): boolean {
  const { width, height, road } = world;
  const i = y * width + x;
  const highway = (inside: boolean, j: number): boolean => inside && road[j] === RoadType.Highway;
  if (highway(x > 0, i - 1) || highway(x < width - 1, i + 1)) return true;
  if (highway(y > 0, i - width) || highway(y < height - 1, i + width)) return false;
  return ((world.roadMask[i] ?? 0) & (RoadMask.E | RoadMask.W)) !== 0;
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
      const grass = grassColor(state.meta.seed, x, y);
      const zone = lotZone(world, i);
      if (zone) zonedLot(b, x, y, grass, zone);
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

/** Earth cross-section under the map edge: makes the map read as a miniature diorama. */
export function buildMapSkirt(width: number, height: number): MeshData {
  const b = new MeshBuilder({ ao: null });
  const sides = [
    { o: [0, 0, 0], u: [width, 0, 0] }, // edge y = 0, faces -Z (towards the camera)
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
