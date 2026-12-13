// Buildings of one chunk (D-17, ARCHITECTURE §7): the cached procedural mesh of every building whose
// anchor (top-left footprint tile) lies in the chunk, turned to face its road and moved into place,
// merged into one mesh that casts and receives shadows. A building straddling a chunk border (up to
// 8×8 since proto-5) belongs to its anchor's chunk only. A growing building (R/C/I, P5-02) turns its front
// to `Building.facing`, the side of its lot on the road; its key is the lot in its own frame (width along
// the front, depth), so a lot facing east or west swaps its sides back (`buildingKeyOf`) and turns by an odd
// quarter. A placed building faces its nearest road: an oblong one (3×2, 1×2, 2×1) only north or south, so it
// stays w × h, a square one any side; a beach faces its water (`buildingTurns`). On terrain (P5-01) a
// building stands at the highest ground of its footprint, on a plinth down to the lowest (`plinthMesh`).
// Pure geometry here; the chunk manager owns the Babylon meshes.
//
// The layer remembers the footprint of every building it drew, so a removed building (gone from the
// state) still names its chunk, and effects can puff dust where it stood. It also keeps each chunk's
// last mesh with every building's vertex range: a rebuild copies the unchanged buildings from it
// (`TypedArray.set`, no per-vertex work) and transforms only the new or changed ones.

import { BALANCE } from '../../core/config/balance.ts';
import type { WorldChange } from '../../core/events.ts';
import type { GameState } from '../../core/state.ts';
import { isZoneKey, MAX_FOOTPRINT_SIDE, RoadType, type Facing, type TileIndex, type TileRect } from '../../core/types.ts';
import type { Building } from '../../core/world/buildings.ts';
import { chunkIdOf, type ChunkId, type DirtyChannel } from '../../core/world/chunks.ts';
import type { World } from '../../core/world/world.ts';
import { isPark, isRenderableKind, MAX_BUILDING_HEIGHT, type BuildingKey } from '../../procgen/buildings/index.ts';
import { parksNeglected } from '../../core/sim/parks.ts';
import { isFarm } from '../../core/sim/stages.ts';
import { wearStageOf } from '../../core/sim/wear.ts';
import { packMeshData, type MeshBounds, type PackedMeshData } from '../mesh-convert.ts';
import { MeshBuilder } from '../../procgen/mesh-data.ts';
import { hex, shade } from '../../procgen/palette.ts';
import { terrainOf, type TerrainSampler } from '../terrain/height-sampler.ts';
import { buildingCacheKey, BuildingMeshCache } from './building-cache.ts';
import type { ChunkLayer } from './chunk-manager.ts';
import type { QuarterTurns } from './road-pieces.ts';

/**
 * Visual key of a building (D-25): the state is part of it (construction and abandoned look different),
 * and so is a fire (P2-08: abandoned with cause `fire` is burnt out) and, for a finished park, the city's
 * parks funding below 60 % (P3-12: `neglected`, `parksNeglected`). A growing building (P5-02) is keyed by
 * its stage and its lot in the lot's own frame — width along the front, depth — so one facing east or west
 * has its world sides swapped; a farm (developer IA) is keyed as one. `null` for a kind the generator does
 * not know (none since P2-08): not drawn.
 */
export function buildingKeyOf(
  b: Pick<Building, 'kind' | 'stage' | 'w' | 'h' | 'variant' | 'state'> & Partial<Pick<Building, 'abandonCause' | 'wear' | 'facing' | 'developer'>>,
  neglectedParks = false,
): BuildingKey | null {
  if (!isRenderableKind(b.kind)) return null;
  const zone = isZoneKey(b.kind);
  const across = zone && (b.facing === 1 || b.facing === 3);
  const lot = { w: across ? b.h : b.w, h: across ? b.w : b.h };
  const key: BuildingKey = { kind: b.kind, stage: b.stage, ...lot, variant: b.variant, state: b.state, ...(zone && isFarm(b) ? { farm: true as const } : {}) };
  if (b.state === 'abandoned' && b.abandonCause === 'fire') return { ...key, burnt: true };
  // Ruins (P4-06): a plant that exploded, any building a sinkhole swallowed (P4-03, P4-05).
  if (b.state === 'abandoned' && (b.abandonCause === 'explosion' || b.abandonCause === 'sinkhole')) return { ...key, ruin: b.abandonCause };
  // Age of a plant or water building: soot and rust below 50 % condition, more below 10 % (P4-06).
  const stage = b.state === 'active' && b.wear !== undefined ? wearStageOf(b as Pick<Building, 'kind' | 'wear'>) : 0;
  if (stage > 0) return { ...key, wear: stage as 1 | 2 };
  return neglectedParks && b.state === 'active' && isPark(b.kind) ? { ...key, neglected: true } : key;
}

/**
 * Sides a front may face, in order of preference: towards the camera first (−Z, then +X, D-26), so a
 * corner lot shows its entrance. `turns` puts the generator's −Z front there (`rotateY` sense).
 */
const SIDES = [
  { dx: 0, dy: -1, turns: 0 }, // north, −Z
  { dx: 1, dy: 0, turns: 3 }, // east, +X
  { dx: 0, dy: 1, turns: 2 }, // south, +Z
  { dx: -1, dy: 0, turns: 1 }, // west, −X
] as const;

function isRoad(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height && world.road[y * world.width + x] !== RoadType.None;
}

/** The sides an oblong footprint may face: north and south keep it w × h (`assembleBuildings`). */
const LONG_SIDES = [SIDES[0], SIDES[2]] as const;

/**
 * Quarter turns that face a building towards the nearest road (highway included) straight off one
 * of its sides, up to `radius` tiles away (the road-access radius); ties go by `SIDES` order. With
 * no road in reach the front looks at the camera (0). An oblong building (w ≠ h) looks only north or
 * south, to the nearer road of those two sides; north when neither has one.
 */
export function buildingFacing(
  world: World,
  b: Pick<Building, 'x' | 'y' | 'w' | 'h'>,
  radius: number = BALANCE.roads.accessRadius,
): QuarterTurns {
  const sides = b.w === b.h ? SIDES : LONG_SIDES;
  for (let d = 1; d <= radius; d++) {
    for (const { dx, dy, turns } of sides) {
      const span = dx === 0 ? b.w : b.h;
      for (let k = 0; k < span; k++) {
        const x = dx === 0 ? b.x + k : dx > 0 ? b.x + b.w - 1 + d : b.x - d;
        const y = dy === 0 ? b.y + k : dy > 0 ? b.y + b.h - 1 + d : b.y - d;
        if (isRoad(world, x, y)) return turns;
      }
    }
  }
  return 0;
}

/** Quarter turns that put the generator's −Z front on side `facing` (0 north, 1 east, 2 south, 3 west; `SIDES`). */
export function facingTurns(facing: Facing): QuarterTurns {
  return SIDES[facing].turns;
}

/**
 * Quarter turns a building is drawn with: a growing building (R/C/I, P5-02) towards the side of its lot on the road
 * (`Building.facing`), a placed one towards its road (`buildingFacing`), but a beach towards its water
 * (`Building.facing`, P5-01): its generator draws the water side at −Z (3×2) or −X (2×3), so it stays as drawn for
 * water to the north or west and turns round for water to the south or east.
 */
export function buildingTurns(world: World, b: Pick<Building, 'kind' | 'x' | 'y' | 'w' | 'h' | 'facing'>): QuarterTurns {
  if (b.kind === 'beach') return b.facing === 2 || b.facing === 1 ? 2 : 0;
  if (isZoneKey(b.kind)) return facingTurns(b.facing);
  return buildingFacing(world, b);
}

/** How far a plinth reaches below the lowest ground under its footprint. */
const PLINTH_SINK = 0.02;
const PLINTH_SIDE = hex(0x8c7d66);
const PLINTH_TOP = shade(hex(0x7da355), 0.9);

/**
 * The plinth a building on sloping ground stands on (P5-01; final art is P5-07): a block over its footprint from just
 * below the lowest ground up to its base (the highest), so nothing floats or sinks. `null` on level ground.
 */
export function plinthMesh(terrain: TerrainSampler, rect: TileRect): PackedMeshData | null {
  const { min } = terrain.footprintRange(rect);
  const top = terrain.footprintTop(rect);
  if (top - min < 0.004) return null;
  const b = new MeshBuilder({ ao: null });
  // The top lies a hair under the base: the building's own lot covers it without z-fighting.
  b.box(rect.x, min - PLINTH_SINK, rect.y, rect.x + rect.w, top - 0.002, rect.y + rect.h, PLINTH_SIDE, { top: PLINTH_TOP });
  return packMeshData(b.build());
}

/** A building mesh in its local frame ([0, w] × [0, h] in XZ, front −Z) and where it goes. */
export interface PlacedBuilding {
  mesh: PackedMeshData;
  /** World position of the footprint's (0, 0) corner. */
  x: number;
  z: number;
  /** Footprint in tiles along world X and Z. */
  w: number;
  h: number;
  /** Height the mesh stands at (its lot on the terrain, P5-01); 0 when omitted. */
  y?: number;
  /**
   * Quarter turns about the footprint centre (`MeshBuilder.rotateY` sense). The mesh is drawn on its local
   * frame: w × h for an even turn, h × w for an odd one (a 1×3 lot facing east covers 3 × 1 world tiles).
   */
  turns: number;
  /**
   * The same building, already placed, in an earlier assembled mesh (first vertex `v`, first index
   * `i`): copied as is, indices shifted to the new position.
   */
  reuse?: { data: PackedMeshData; v: number; i: number };
}

/** Rotation of (dx, dz) by k quarter turns: x' = a·dx + b·dz, z' = c·dx + d·dz (`rotateY` sense). */
const TURNS: readonly (readonly [number, number, number, number])[] = [
  [1, 0, 0, 1],
  [0, 1, -1, 0],
  [-1, 0, 0, -1],
  [0, -1, 1, 0],
];

/**
 * World (x, z) of a point (lx, lz) of a building's local frame, the world w × h footprint's (0, 0) corner
 * at (x, z) and turned like `assembleBuildings` turns it (smoke of the waste-to-energy stack, P2-08): the
 * local frame is w × h for an even turn and h × w for an odd one, turned about its centre onto the footprint's.
 */
export function placedPoint(x: number, z: number, w: number, h: number, turns: number, lx: number, lz: number): [number, number] {
  const k = ((Math.round(turns) % 4) + 4) % 4;
  const [a, b, c, d] = TURNS[k]!;
  const odd = k % 2 === 1;
  const dx = lx - (odd ? h : w) / 2;
  const dz = lz - (odd ? w : h) / 2;
  return [x + w / 2 + a * dx + b * dz, z + h / 2 + c * dx + d * dz];
}

/**
 * Merges placed buildings into one packed mesh in world coordinates: one allocation per array,
 * positions and normals turned by whole quarter turns (exact), colours copied as they are; a
 * building with `reuse` is copied from an earlier mesh with plain `TypedArray.set`.
 */
export function assembleBuildings(parts: readonly PlacedBuilding[]): PackedMeshData {
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.mesh.positions.length / 3;
    indexCount += p.mesh.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Int8Array(vertexCount * 4);
  const colors = new Uint8Array(vertexCount * 4);
  const indices = new Uint32Array(indexCount);
  let v = 0;
  let n = 0;
  for (const { mesh, x, z, w, h, turns, reuse, y: lift = 0 } of parts) {
    const src = mesh.positions;
    const nrm = mesh.normals;
    const count = src.length / 3;
    const o = v * 3;
    const k = ((Math.round(turns) % 4) + 4) % 4;
    if (reuse) {
      const { data, v: rv, i: ri } = reuse;
      positions.set(data.positions.subarray(rv * 3, (rv + count) * 3), o);
      normals.set(data.normals.subarray(rv * 4, (rv + count) * 4), v * 4);
      colors.set(data.colors.subarray(rv * 4, (rv + count) * 4), v * 4);
      const from = data.indices.subarray(ri, ri + mesh.indices.length);
      const shift = v - rv;
      if (shift === 0) indices.set(from, n);
      else for (let j = 0; j < from.length; j++) indices[n + j] = from[j]! + shift;
      v += count;
      n += from.length;
      continue;
    }
    if (k === 0) {
      for (let j = 0; j < src.length; j += 3) {
        positions[o + j] = src[j]! + x;
        positions[o + j + 1] = src[j + 1]! + lift;
        positions[o + j + 2] = src[j + 2]! + z;
      }
      normals.set(nrm, v * 4);
    } else {
      const [a, b, c, d] = TURNS[k]!;
      // The local frame is h × w for an odd turn: its centre goes onto the world footprint's.
      const lw = k % 2 === 1 ? h : w;
      const lh = k % 2 === 1 ? w : h;
      const cx = x + w / 2;
      const cz = z + h / 2;
      for (let j = 0; j < src.length; j += 3) {
        const dx = src[j]! - lw / 2;
        const dz = src[j + 2]! - lh / 2;
        positions[o + j] = cx + a * dx + b * dz;
        positions[o + j + 1] = src[j + 1]! + lift;
        positions[o + j + 2] = cz + c * dx + d * dz;
      }
      const no = v * 4;
      for (let j = 0; j < nrm.length; j += 4) {
        const nx = nrm[j]!;
        const nz = nrm[j + 2]!;
        normals[no + j] = a * nx + b * nz;
        normals[no + j + 1] = nrm[j + 1]!;
        normals[no + j + 2] = c * nx + d * nz;
      }
    }
    colors.set(mesh.colors, v * 4);
    const idx = mesh.indices;
    for (let j = 0; j < idx.length; j++) indices[n + j] = idx[j]! + v;
    v += src.length / 3;
    n += idx.length;
  }
  return { positions, normals, colors, indices };
}

/** A building as the layer last drew it. */
interface DrawnBuilding {
  chunk: ChunkId;
  rect: TileRect;
}

/** Where a building sits in its chunk's last mesh, and what it looked like. */
interface DrawnPart {
  id: number;
  /** Cache key of the look drawn (a park's changes in place with parks funding, `restyleParks`). */
  key: string;
  turns: number;
  /** First vertex and first index in the chunk mesh. */
  v: number;
  i: number;
}

interface DrawnChunk {
  data: PackedMeshData;
  parts: DrawnPart[];
}

export interface BuildingLayerStats {
  /** Buildings in the built chunk meshes. */
  buildings: number;
  /** Triangles in the built chunk meshes. */
  triangles: number;
}

/** Chunk layer of buildings (register with `ChunkManager.addLayer`). */
export class BuildingLayer implements ChunkLayer {
  readonly id = 'buildings';
  readonly channels: readonly DirtyChannel[] = ['buildings', 'roads'];
  readonly castShadows = true;
  readonly receiveShadows = true;
  readonly cache: BuildingMeshCache;
  #state: GameState | null = null;
  readonly #drawn = new Map<number, DrawnBuilding>();
  readonly #byChunk = new Map<ChunkId, DrawnChunk>();
  readonly #heights = new Map<string, number>();
  #reused = 0;
  #placed = 0;
  /** Parks drawn run-down (parks funding below 60 %) as of the last `restyleParks`. */
  #neglected = false;

  constructor(cache: BuildingMeshCache = new BuildingMeshCache()) {
    this.cache = cache;
  }

  /**
   * Parks look run-down below 60 % of parks funding (P3-12), which changes no tile: call once a frame. When the
   * look flips, the parks of every drawn chunk get the other colours in place — a run-down park has the same
   * vertices (procgen `neglected`) — and the chunks whose colours changed are returned with their new colour
   * array, for the renderer to swap on their meshes: no chunk is rebuilt (funding never rebuilds the city, P2-08).
   * A chunk still queued for a rebuild draws the current look when it is built. O(drawn buildings) only on a flip.
   */
  restyleParks(state: GameState): { chunk: ChunkId; colors: Uint8Array }[] {
    const neglected = parksNeglected(state);
    if (neglected === this.#neglected) return [];
    this.#neglected = neglected;
    if (state !== this.#state) return [];
    const out: { chunk: ChunkId; colors: Uint8Array }[] = [];
    for (const [chunk, drawn] of this.#byChunk) {
      let changed = false;
      for (const part of drawn.parts) {
        const b = state.buildingIndex.get(part.id);
        if (!b || b.state !== 'active' || !isPark(b.kind)) continue;
        const visual = buildingKeyOf(b, neglected);
        if (!visual) continue;
        const key = buildingCacheKey(visual);
        if (key === part.key) continue;
        const colors = this.cache.get(visual).colors;
        // A park drawn from another record (it changed since) waits for its own rebuild.
        if (part.v * 4 + colors.length > drawn.data.colors.length) continue;
        drawn.data.colors.set(colors, part.v * 4);
        part.key = key;
        changed = true;
      }
      if (changed) out.push({ chunk, colors: drawn.data.colors });
    }
    return out;
  }

  /** Height of a building's mesh (its tallest vertex), for markers and fires above it (P2-08). */
  heightOf(b: Building): number {
    const visual = buildingKeyOf(b);
    if (!visual) return 0;
    const key = buildingCacheKey(visual);
    let h = this.#heights.get(key);
    if (h === undefined) {
      const p = this.cache.get(visual).positions;
      h = 0;
      for (let i = 1; i < p.length; i += 3) h = Math.max(h, p[i]!);
      this.#heights.set(key, h);
    }
    return h;
  }

  get stats(): BuildingLayerStats {
    let triangles = 0;
    for (const c of this.#byChunk.values()) triangles += c.data.indices.length / 3;
    return { buildings: this.#drawn.size, triangles };
  }

  /** Buildings copied from a chunk's previous mesh vs. transformed afresh, since start (tests, perf). */
  get assembly(): { reused: number; placed: number } {
    return { reused: this.#reused, placed: this.#placed };
  }

  /** Footprint of a building as last drawn (also after it left the state), if it was drawn. */
  footprintOf(id: number): TileRect | undefined {
    const drawn = this.#drawn.get(id);
    return drawn ? { ...drawn.rect } : undefined;
  }

  /**
   * Chunks of the buildings a change touches: added and changed ones (by their anchor now), removed
   * ones (where they were drawn), any building on a dirty `buildings` tile, and buildings whose road
   * side may have changed — those within the access radius straight off a dirty road tile.
   */
  affectedChunks(change: WorldChange, world: World, state: GameState): Set<ChunkId> {
    const out = new Set<ChunkId>();
    const anchorOf = (id: number): void => {
      const b = state.buildingIndex.get(id);
      if (b) out.add(chunkIdOf(world, b.x, b.y));
    };
    for (const id of change.buildingsAdded) anchorOf(id);
    for (const id of change.buildingsChanged) anchorOf(id);
    for (const id of change.buildingsRemoved) {
      const drawn = this.#drawn.get(id);
      if (drawn) out.add(drawn.chunk);
    }
    const onTile = (i: TileIndex): void => {
      const id = world.building[i] ?? 0;
      if (id !== 0) anchorOf(id);
    };
    for (const i of change.dirty.tiles.buildings) onTile(i);
    const radius = BALANCE.roads.accessRadius;
    for (const i of change.dirty.tiles.roads) {
      const x = i % world.width;
      const y = (i - x) / world.width;
      for (const { dx, dy } of SIDES) {
        for (let d = 1; d <= radius; d++) {
          const tx = x + dx * d;
          const ty = y + dy * d;
          if (tx < 0 || ty < 0 || tx >= world.width || ty >= world.height) break;
          onTile(ty * world.width + tx);
        }
      }
    }
    return out;
  }

  /**
   * Every building stays inside its footprint (procgen `FOOTPRINT_MARGIN`) and below
   * `MAX_BUILDING_HEIGHT` over its base (the highest ground under it, P5-01); one anchored on the last
   * row or column reaches up to `MAX_FOOTPRINT_SIDE − 1` tiles past the chunk; plinths reach down to the
   * lowest ground under the footprints.
   */
  bounds(rect: TileRect, state?: GameState): MeshBounds {
    const over = MAX_FOOTPRINT_SIDE - 1;
    const area = { x: rect.x, y: rect.y, w: rect.w + over, h: rect.h + over };
    const terrain = state ? terrainOf(state) : null;
    const { min, max } = terrain && !terrain.flat ? terrain.footprintRange(area) : { min: 0, max: 0 };
    const base = terrain?.hasWater ? Math.max(max, terrain.waterY) : max;
    return { min: [rect.x, Math.min(0, min - PLINTH_SINK), rect.y], max: [rect.x + rect.w + over, base + MAX_BUILDING_HEIGHT, rect.y + rect.h + over] };
  }

  build(state: GameState, chunk: ChunkId, rect: TileRect): PackedMeshData | null {
    if (state !== this.#state) {
      // New game or load: nothing drawn so far belongs to this world.
      this.#state = state;
      this.#drawn.clear();
      this.#byChunk.clear();
    }
    const previous = this.#byChunk.get(chunk);
    const before = new Map<number, DrawnPart>();
    for (const part of previous?.parts ?? []) {
      before.set(part.id, part);
      if (this.#drawn.get(part.id)?.chunk === chunk) this.#drawn.delete(part.id);
    }
    const { world } = state;
    const terrain = terrainOf(state);
    const neglected = parksNeglected(state);
    const parts: PlacedBuilding[] = [];
    const drawn: DrawnPart[] = [];
    let v = 0;
    let i = 0;
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const id = world.building[y * world.width + x] ?? 0;
        if (id === 0) continue;
        const b = state.buildingIndex.get(id);
        if (!b || b.x !== x || b.y !== y) continue;
        const visual = buildingKeyOf(b, neglected);
        if (!visual) continue;
        const key = buildingCacheKey(visual);
        const turns = buildingTurns(world, b);
        const mesh = this.cache.get(visual);
        const old = before.get(id);
        const same = previous && old && old.key === key && old.turns === turns;
        const foot = { x, y, w: b.w, h: b.h };
        const base = terrain.flat ? 0 : terrain.footprintTop(foot);
        parts.push({ mesh, x, z: y, w: b.w, h: b.h, y: base, turns, ...(same ? { reuse: { data: previous.data, v: old.v, i: old.i } } : {}) });
        if (same) this.#reused++;
        else this.#placed++;
        drawn.push({ id, key, turns, v, i });
        v += mesh.positions.length / 3;
        i += mesh.indices.length;
        const plinth = terrain.flat ? null : plinthMesh(terrain, foot);
        if (plinth) {
          parts.push({ mesh: plinth, x: 0, z: 0, w: 1, h: 1, turns: 0 });
          v += plinth.positions.length / 3;
          i += plinth.indices.length;
        }
        this.#drawn.set(id, { chunk, rect: { x, y, w: b.w, h: b.h } });
      }
    }
    if (parts.length === 0) {
      this.#byChunk.delete(chunk);
      return null;
    }
    const data = assembleBuildings(parts);
    this.#byChunk.set(chunk, { data, parts: drawn });
    return data;
  }
}
