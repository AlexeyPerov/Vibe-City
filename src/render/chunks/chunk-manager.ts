// Chunked static geometry (D-17): one mesh per chunk (16×16) and layer. `WorldChange`s from the
// session mark chunks dirty per channel; `update()` rebuilds them within a per-frame time budget.
//
// Layers are pluggable: T02 registers the ground, T12 adds buildings with `addLayer`. Build times
// per layer feed the perf overlay (`timing`).

import type { Material } from '@babylonjs/core/Materials/material';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { WorldChange } from '../../core/events.ts';
import type { GameState } from '../../core/state.ts';
import type { TileRect } from '../../core/types.ts';
import { chunkColumns, chunkRect, chunkRows, type ChunkId, type DirtyChannel } from '../../core/world/chunks.ts';
import type { World } from '../../core/world/world.ts';
import type { GameSession } from '../../game/session.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import {
  isEmptyMeshData,
  isPackedMeshData,
  replaceGeometry,
  replacePackedGeometry,
  type MeshBounds,
  type PackedMeshData,
} from '../mesh-convert.ts';

export interface ChunkLayer {
  /** Mesh name prefix, unique per manager ('ground', 'buildings'). */
  readonly id: string;
  /** Dirty channels of `WorldChange` that make a chunk of this layer stale. */
  readonly channels: readonly DirtyChannel[];
  readonly castShadows: boolean;
  readonly receiveShadows: boolean;
  /**
   * Chunks to rebuild for a change. Default: the chunks the change marks dirty in `channels`.
   * Override to widen it (e.g. road tiles whose neighbour in the next chunk changed).
   */
  affectedChunks?(change: WorldChange, world: World, state: GameState): Iterable<ChunkId>;
  /**
   * Geometry of one chunk in world coordinates; `null` or empty hides the chunk's mesh. Big layers
   * return the compact `PackedMeshData` (buildings).
   */
  build(state: GameState, chunk: ChunkId, rect: TileRect): MeshData | PackedMeshData | null;
  /**
   * A box every vertex of the chunk's mesh stays in, if the layer knows one: the rebuild then skips
   * the bounding-box pass over the positions (packed meshes only, T19). Culling uses this box.
   */
  bounds?(rect: TileRect, state: GameState): MeshBounds;
}

export interface ShadowCasterSink {
  addShadowCaster(mesh: AbstractMesh, includeDescendants?: boolean): unknown;
  removeShadowCaster(mesh: AbstractMesh, includeDescendants?: boolean): unknown;
}

/** What the manager needs from the session: the current state and its change feed. */
export type ChunkSource = Pick<GameSession, 'state' | 'onChange'>;

export interface ChunkManagerOptions {
  material: Material;
  shadows?: ShadowCasterSink | null;
  /** Clock for the time budget (injectable for tests). */
  now?: () => number;
}

/** Rebuild times of one layer over its last `TIMING_WINDOW` chunk builds (CPU side, upload included). */
export interface LayerTiming {
  /** Chunk builds since start. */
  builds: number;
  lastMs: number;
  avgMs: number;
  maxMs: number;
}

/** Chunk builds per layer that `timing()` averages over. */
export const TIMING_WINDOW = 32;

export interface ChunkStats {
  /** Chunk meshes rebuilt since start. */
  rebuiltTotal: number;
  /** Rebuilt during the last `update`. */
  rebuiltLastUpdate: number;
  /** Still waiting for a rebuild. */
  pending: number;
}

interface LayerSlot {
  layer: ChunkLayer;
  meshes: (Mesh | null)[];
  /** Ring of the last build times, ms. */
  times: number[];
  builds: number;
}

/** Rebuild queue key: layer index × CHUNKS_PER_LAYER + chunk id (insertion-ordered set = FIFO). */
const CHUNKS_PER_LAYER = 1 << 16;

export class ChunkManager {
  readonly #scene: Scene;
  readonly #session: ChunkSource;
  readonly #material: Material;
  readonly #shadows: ShadowCasterSink | null;
  readonly #now: () => number;
  readonly #slots: LayerSlot[] = [];
  readonly #queue = new Set<number>();
  readonly #unsubscribe: () => void;
  #columns = 0;
  #rows = 0;
  #fullRebuild = false;
  #rebuiltTotal = 0;
  #rebuiltLast = 0;

  constructor(scene: Scene, session: ChunkSource, options: ChunkManagerOptions) {
    this.#scene = scene;
    this.#session = session;
    this.#material = options.material;
    this.#shadows = options.shadows ?? null;
    this.#now = options.now ?? (() => performance.now());
    this.#resize();
    this.#unsubscribe = session.onChange((change) => this.#onChange(change));
  }

  get stats(): ChunkStats {
    return { rebuiltTotal: this.#rebuiltTotal, rebuiltLastUpdate: this.#rebuiltLast, pending: this.#queue.size };
  }

  get chunkCount(): number {
    return this.#columns * this.#rows;
  }

  /** Registers a layer; all its chunks are queued for building. */
  addLayer(layer: ChunkLayer): void {
    if (this.#slots.some((s) => s.layer.id === layer.id)) throw new Error(`Chunk layer "${layer.id}" already exists`);
    this.#slots.push({ layer, meshes: new Array<Mesh | null>(this.chunkCount).fill(null), times: [], builds: 0 });
    this.#markAll(this.#slots.length - 1);
  }

  /** The mesh of a layer's chunk, if built (tests, debugging). */
  getMesh(layerId: string, chunk: ChunkId): Mesh | null {
    return this.#slots.find((s) => s.layer.id === layerId)?.meshes[chunk] ?? null;
  }

  /** Rebuild times of a layer's chunks (perf overlay); zeros before the first build. */
  timing(layerId: string): LayerTiming {
    const slot = this.#slots.find((s) => s.layer.id === layerId);
    const times = slot?.times ?? [];
    let sum = 0;
    let max = 0;
    for (const t of times) {
      sum += t;
      max = Math.max(max, t);
    }
    const last = slot && slot.builds > 0 ? (times[(slot.builds - 1) % TIMING_WINDOW] ?? 0) : 0;
    return { builds: slot?.builds ?? 0, lastMs: last, avgMs: times.length > 0 ? sum / times.length : 0, maxMs: max };
  }

  /** Queues a chunk of every layer (or of one layer) for rebuilding. */
  markDirty(chunk: ChunkId, layerId?: string): void {
    this.#slots.forEach((slot, i) => {
      if (!layerId || slot.layer.id === layerId) this.#queue.add(i * CHUNKS_PER_LAYER + chunk);
    });
  }

  /** Rebuilds everything right now (new game or load). */
  rebuildAll(): void {
    this.#resize();
    this.#slots.forEach((_, i) => this.#markAll(i));
    this.#fullRebuild = false;
    this.#drain(Infinity);
  }

  /** Rebuilds queued chunks until `budgetMs` is spent (at least one per call). Returns how many. */
  update(budgetMs: number): number {
    if (this.#fullRebuild) {
      this.rebuildAll();
      return this.#rebuiltLast;
    }
    return this.#drain(budgetMs);
  }

  dispose(): void {
    this.#unsubscribe();
    for (const slot of this.#slots) for (const mesh of slot.meshes) if (mesh) this.#disposeMesh(slot, mesh);
    this.#slots.length = 0;
    this.#queue.clear();
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      // Built on the next update so the whole new world appears in one frame.
      this.#fullRebuild = true;
      return;
    }
    const world = this.#session.state.world;
    this.#slots.forEach((slot, i) => {
      const chunks = slot.layer.affectedChunks?.(change, world, this.#session.state) ?? defaultChunks(change, slot.layer.channels);
      for (const chunk of chunks) {
        if (chunk >= 0 && chunk < this.chunkCount) this.#queue.add(i * CHUNKS_PER_LAYER + chunk);
      }
    });
  }

  #drain(budgetMs: number): number {
    const start = this.#now();
    const state = this.#session.state;
    let built = 0;
    for (const key of this.#queue) {
      if (built > 0 && this.#now() - start >= budgetMs) break;
      this.#queue.delete(key);
      const slot = this.#slots[Math.floor(key / CHUNKS_PER_LAYER)];
      if (!slot) continue;
      this.#build(slot, state, key % CHUNKS_PER_LAYER);
      built++;
    }
    this.#rebuiltLast = built;
    this.#rebuiltTotal += built;
    return built;
  }

  #build(slot: LayerSlot, state: GameState, chunk: ChunkId): void {
    const start = this.#now();
    this.#buildMesh(slot, state, chunk);
    slot.times[slot.builds % TIMING_WINDOW] = this.#now() - start;
    slot.builds++;
  }

  #buildMesh(slot: LayerSlot, state: GameState, chunk: ChunkId): void {
    const rect = chunkRect(state.world, chunk);
    const data = slot.layer.build(state, chunk, rect);
    let mesh = slot.meshes[chunk] ?? null;
    if (!data || isEmptyMeshData(data)) {
      mesh?.setEnabled(false);
      return;
    }
    if (!mesh) {
      mesh = new Mesh(`${slot.layer.id}-${chunk}`, this.#scene);
      mesh.material = this.#material;
      mesh.isPickable = false;
      mesh.receiveShadows = slot.layer.receiveShadows;
      setGeometry(mesh, data, slot.layer.bounds?.(rect, state));
      mesh.freezeWorldMatrix();
      if (slot.layer.castShadows) this.#shadows?.addShadowCaster(mesh, false);
      slot.meshes[chunk] = mesh;
    } else {
      setGeometry(mesh, data, slot.layer.bounds?.(rect, state));
    }
    mesh.setEnabled(true);
  }

  /** Matches the chunk grid to the current world; drops meshes if the size changed. */
  #resize(): void {
    const world = this.#session.state.world;
    const columns = chunkColumns(world);
    const rows = chunkRows(world);
    if (columns === this.#columns && rows === this.#rows) return;
    this.#columns = columns;
    this.#rows = rows;
    this.#queue.clear();
    for (const slot of this.#slots) {
      for (const mesh of slot.meshes) if (mesh) this.#disposeMesh(slot, mesh);
      slot.meshes = new Array<Mesh | null>(this.chunkCount).fill(null);
    }
  }

  #markAll(slotIndex: number): void {
    for (let chunk = 0; chunk < this.chunkCount; chunk++) this.#queue.add(slotIndex * CHUNKS_PER_LAYER + chunk);
  }

  #disposeMesh(slot: LayerSlot, mesh: Mesh): void {
    if (slot.layer.castShadows) this.#shadows?.removeShadowCaster(mesh, false);
    mesh.dispose(false, false);
  }
}

function setGeometry(mesh: Mesh, data: MeshData | PackedMeshData, bounds: MeshBounds | undefined): void {
  if (isPackedMeshData(data)) replacePackedGeometry(mesh, data, bounds);
  else replaceGeometry(mesh, data);
}

function defaultChunks(change: WorldChange, channels: readonly DirtyChannel[]): Set<ChunkId> {
  const out = new Set<ChunkId>();
  for (const channel of channels) for (const chunk of change.dirty.chunks[channel]) out.add(chunk);
  return out;
}
