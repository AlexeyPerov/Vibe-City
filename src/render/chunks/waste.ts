// Waste of one chunk (P2-08, GAME_DESIGN proto-2 §5): landfill tiles — a chain-link fence on the
// site's outer sides with gates towards roads and a heap by fill stage — uncollected backlog at R/C/I
// buildings and street piles left by demolished or burnt buildings. Aggregated: one cached cluster
// per landfill tile, building or pile, picked by a level of its mass, never a mesh per unit.
//
// A chunk is rebuilt only when what it shows changes: the layer keeps a signature per chunk (stage,
// fence and gates of each landfill tile, level and placement of each cluster) and lets through only
// the chunks whose signature differs. A month close that moves a few units of backlog everywhere does
// not rebuild a chunk whose levels stayed the same; neither does a funding change (no change at all).

import { BALANCE } from '../../core/config/balance.ts';
import type { WorldChange } from '../../core/events.ts';
import type { GameState } from '../../core/state.ts';
import { isZoneKey, RoadType, ZoneType, type TileIndex, type TileRect } from '../../core/types.ts';
import type { Building } from '../../core/world/buildings.ts';
import {
  CHUNK_SIZE,
  chunkColumns,
  chunkIdOf,
  chunkRect,
  chunkRows,
  chunksInRect,
  type ChunkId,
  type DirtyChannel,
} from '../../core/world/chunks.ts';
import type { World } from '../../core/world/world.ts';
import type { LandfillCell } from '../../core/world/waste-store.ts';
import { hash32 } from '../../core/rng.ts';
import {
  FENCE,
  landfillFence,
  landfillHeap,
  landfillStage,
  litterMesh,
  pileMesh,
  WASTE_VARIANTS,
  type LandfillStage,
  type WasteLevel,
} from '../../procgen/waste/index.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData, type MeshBounds, type PackedMeshData } from '../mesh-convert.ts';
import { assembleBuildings, buildingFacing, type PlacedBuilding } from './buildings.ts';
import { terrainOf } from '../terrain/height-sampler.ts';
import type { ChunkLayer } from './chunk-manager.ts';

const FREE = BALANCE.waste.street.freePerBuilding;
const CAPACITY = BALANCE.sanitation.landfill.capacityPerTile;
/** Excess backlog (units over the free threshold) where a building's litter grows to levels 2 and 3. */
export const BACKLOG_LEVELS: readonly [number, number] = [6, 16];
/** Street pile units where it grows to levels 2 and 3. */
export const PILE_LEVELS: readonly [number, number] = [6, 21];
/** Tallest vertex of any waste mesh: a full heap (≤ 0.24) and the fence posts (0.13). */
export const MAX_WASTE_HEIGHT = 0.3;

/**
 * Litter level of a building's street backlog: nothing up to the harmless threshold
 * (`waste.street.freePerBuilding`), then 1, 2 and 3 as the excess grows; the desirability penalty
 * of the backlog is full from about level 3 on (`desirabilityMax`).
 */
export function backlogLevel(units: number): WasteLevel {
  const excess = units - FREE;
  if (excess <= 0) return 0;
  if (excess < BACKLOG_LEVELS[0]) return 1;
  return excess < BACKLOG_LEVELS[1] ? 2 : 3;
}

/** Level of a street pile: any unit shows. */
export function pileLevel(units: number): WasteLevel {
  if (units <= 0) return 0;
  if (units < PILE_LEVELS[0]) return 1;
  return units < PILE_LEVELS[1] ? 2 : 3;
}

/** Stored units of a landfill tile (cells are sorted by tile). */
export function landfillStoredAt(cells: readonly LandfillCell[], tile: TileIndex): number {
  let lo = 0;
  let hi = cells.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = cells[mid]!.tile;
    if (t === tile) return cells[mid]!.stored;
    if (t < tile) lo = mid + 1;
    else hi = mid - 1;
  }
  return 0;
}

const SIDES: readonly [number, number, number][] = [
  [FENCE.N, 0, -1],
  [FENCE.E, 1, 0],
  [FENCE.S, 0, 1],
  [FENCE.W, -1, 0],
];

/** Fenced sides of a landfill tile (neighbour not landfill, map edge included) and gates (neighbour is a road). */
export function landfillSides(world: World, x: number, y: number): { sides: number; gates: number } {
  let sides = 0;
  let gates = 0;
  for (const [bit, dx, dy] of SIDES) {
    const nx = x + dx;
    const ny = y + dy;
    const inside = nx >= 0 && ny >= 0 && nx < world.width && ny < world.height;
    const j = ny * world.width + nx;
    if (inside && world.zone[j] === ZoneType.Landfill) continue;
    sides |= bit;
    if (inside && world.road[j] !== RoadType.None) gates |= bit;
  }
  return { sides, gates };
}

/** One cluster the layer draws. */
interface WasteItem {
  key: string;
  make: () => MeshData;
  x: number;
  z: number;
  size: number;
  turns: number;
  /** Litter of a building: it lies on the building's lot, at its base; everything else lies on the ground (P5-01). */
  onLot?: boolean;
}

function variantOf(...parts: number[]): number {
  return hash32(0x7a57e, ...parts) % WASTE_VARIANTS;
}

/** Everything the chunk shows, in a fixed order (tiles row by row, then buildings in id order). */
export function wasteItems(state: GameState, rect: TileRect): WasteItem[] {
  const { world, waste } = state;
  const items: WasteItem[] = [];
  const x1 = rect.x + rect.w;
  const y1 = rect.y + rect.h;
  for (let y = rect.y; y < y1; y++) {
    for (let x = rect.x; x < x1; x++) {
      const i = y * world.width + x;
      if (world.zone[i] !== ZoneType.Landfill) continue;
      const { sides, gates } = landfillSides(world, x, y);
      if (sides !== 0) items.push({ key: `fence:${sides}:${gates}`, make: () => landfillFence(sides, gates), x, z: y, size: 1, turns: 0 });
      const stage: LandfillStage = landfillStage(landfillStoredAt(waste.landfill, i), CAPACITY);
      if (stage === 0) continue;
      const v = variantOf(1, i);
      items.push({ key: `heap:${stage}:${v}`, make: () => landfillHeap(stage, v), x, z: y, size: 1, turns: hash32(i, 0x7a) % 4 });
    }
  }
  for (const pile of waste.street) {
    const x = pile.tile % world.width;
    const y = (pile.tile - x) / world.width;
    if (x < rect.x || y < rect.y || x >= x1 || y >= y1) continue;
    const level = pileLevel(pile.amount);
    if (level === 0) continue;
    const v = variantOf(2, pile.tile);
    // On free land the pile lies in the middle of the tile; on a lot or a road it keeps to a corner.
    const taken = world.building[pile.tile] !== 0 || world.road[pile.tile] !== RoadType.None;
    if (taken) items.push({ key: `litter:${level}:${v}:1`, make: () => litterMesh(level, v, 1), x, z: y, size: 1, turns: 1 });
    else items.push({ key: `pile:${level}:${v}`, make: () => pileMesh(level, v), x, z: y, size: 1, turns: 0 });
  }
  for (const b of buildingsAnchoredIn(state, rect)) {
    const level = backlogLevel(b.waste);
    if (level === 0) continue;
    const v = variantOf(3, b.id);
    // Only R/C/I carry street waste: square, 1×1 or a merged 2×2.
    const size: 1 | 2 = b.w === 2 ? 2 : 1;
    items.push({ key: `litter:${level}:${v}:${size}`, make: () => litterMesh(level, v, size), x: b.x, z: b.y, size, turns: buildingFacing(world, b), onLot: true });
  }
  return items;
}

/** R/C/I buildings whose anchor lies in `rect`, in id order. */
function buildingsAnchoredIn(state: GameState, rect: TileRect): Building[] {
  const { world } = state;
  const out: Building[] = [];
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const id = world.building[y * world.width + x] ?? 0;
      if (id === 0) continue;
      const b = state.buildingIndex.get(id);
      if (b && b.x === x && b.y === y && isZoneKey(b.kind) && b.waste > FREE) out.push(b);
    }
  }
  return out.sort((a, b) => a.id - b.id);
}

/** What a chunk shows, as one string: equal signatures draw the same mesh. */
export function wasteSignature(items: readonly WasteItem[]): string {
  return items.map((it) => `${it.key}@${it.x},${it.z},${it.turns}`).join('|');
}

export interface WasteLayerStats {
  /** Clusters in the built chunk meshes. */
  items: number;
  triangles: number;
  /** Chunks rebuilt and chunks a change named but whose signature had not changed (skipped). */
  built: number;
  skipped: number;
}

/** Chunk layer of landfills and street waste (register with `ChunkManager.addLayer`). */
export class WasteLayer implements ChunkLayer {
  readonly id = 'waste';
  readonly channels: readonly DirtyChannel[] = ['waste', 'ground', 'roads', 'buildings'];
  readonly castShadows = true;
  readonly receiveShadows = true;
  readonly #meshes = new Map<string, PackedMeshData>();
  readonly #drawn = new Map<ChunkId, { signature: string; items: number; triangles: number }>();
  #state: GameState | null = null;
  #built = 0;
  #skipped = 0;

  get stats(): WasteLayerStats {
    let items = 0;
    let triangles = 0;
    for (const d of this.#drawn.values()) {
      items += d.items;
      triangles += d.triangles;
    }
    return { items, triangles, built: this.#built, skipped: this.#skipped };
  }

  /** Cached cluster meshes (tests). */
  get cachedMeshes(): number {
    return this.#meshes.size;
  }

  /**
   * Chunks a change may have changed — dirty `waste`, `ground`, `buildings` chunks, chunks next to a
   * zone or road edit on a chunk edge (fences and gates look at neighbours), chunks within the access
   * radius of a road edit (litter turns with its building) — kept only if their signature differs.
   */
  affectedChunks(change: WorldChange, world: World, state: GameState): Set<ChunkId> {
    this.#sync(state);
    const candidates = new Set<ChunkId>();
    for (const channel of ['waste', 'ground', 'buildings'] as const) for (const id of change.dirty.chunks[channel]) candidates.add(id);
    const near = (i: TileIndex, r: number): void => {
      const x = i % world.width;
      const y = (i - x) / world.width;
      for (const id of chunksInRect(world, { x: x - r, y: y - r, w: 2 * r + 1, h: 2 * r + 1 })) candidates.add(id);
    };
    for (const i of change.dirty.tiles.ground) {
      const x = i % world.width;
      const y = (i - x) / world.width;
      const cx = x % CHUNK_SIZE;
      const cy = y % CHUNK_SIZE;
      if (cx === 0 || cy === 0 || cx === CHUNK_SIZE - 1 || cy === CHUNK_SIZE - 1) near(i, 1);
    }
    for (const i of change.dirty.tiles.roads) near(i, BALANCE.roads.accessRadius);
    for (const id of change.buildingsAdded) {
      const b = state.buildingIndex.get(id);
      if (b) candidates.add(chunkIdOf(world, b.x, b.y));
    }
    const out = new Set<ChunkId>();
    for (const chunk of candidates) {
      const rect = chunkRectOf(world, chunk);
      if (!rect) continue;
      const signature = wasteSignature(wasteItems(state, rect));
      if (signature !== (this.#drawn.get(chunk)?.signature ?? '')) out.add(chunk);
      else this.#skipped++;
    }
    return out;
  }

  /** Clusters stay inside their tiles or footprints (a 2×2 on the chunk's last row reaches one tile on). */
  bounds(rect: TileRect, state?: GameState): MeshBounds {
    const terrain = state ? terrainOf(state) : null;
    const area = { x: rect.x, y: rect.y, w: rect.w + 1, h: rect.h + 1 };
    const { min, max } = terrain && !terrain.flat ? terrain.footprintRange(area) : { min: 0, max: 0 };
    const top = terrain?.hasWater ? Math.max(max, terrain.waterY) : max;
    return { min: [rect.x, Math.min(0, min), rect.y], max: [rect.x + rect.w + 1, top + MAX_WASTE_HEIGHT, rect.y + rect.h + 1] };
  }

  build(state: GameState, chunk: ChunkId, rect: TileRect): PackedMeshData | null {
    this.#sync(state);
    const items = wasteItems(state, rect);
    this.#built++;
    if (items.length === 0) {
      this.#drawn.delete(chunk);
      return null;
    }
    const terrain = terrainOf(state);
    const parts: PlacedBuilding[] = items.map((it) => ({
      mesh: this.#mesh(it),
      x: it.x,
      z: it.z,
      w: it.size,
      h: it.size,
      turns: it.turns,
      ...(it.onLot && !terrain.flat ? { y: terrain.footprintTop({ x: it.x, y: it.z, w: it.size, h: it.size }) } : {}),
    }));
    const data = assembleBuildings(parts);
    if (!terrain.flat) {
      // Fences, heaps and piles follow the ground under each vertex (P5-01).
      let v = 0;
      items.forEach((it, k) => {
        const count = parts[k]!.mesh.positions.length / 3;
        if (!it.onLot) {
          const p = data.positions;
          for (let j = v; j < v + count; j++) p[j * 3 + 1] = p[j * 3 + 1]! + terrain.groundY(p[j * 3]!, p[j * 3 + 2]!);
        }
        v += count;
      });
    }
    this.#drawn.set(chunk, { signature: wasteSignature(items), items: items.length, triangles: data.indices.length / 3 });
    return data;
  }

  #mesh(item: WasteItem): PackedMeshData {
    let mesh = this.#meshes.get(item.key);
    if (!mesh) {
      mesh = packMeshData(item.make());
      this.#meshes.set(item.key, mesh);
    }
    return mesh;
  }

  /** New game or load: nothing drawn so far belongs to this world. */
  #sync(state: GameState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#drawn.clear();
  }
}

function chunkRectOf(world: World, chunk: ChunkId): TileRect | null {
  return chunk >= 0 && chunk < chunkColumns(world) * chunkRows(world) ? chunkRect(world, chunk) : null;
}
