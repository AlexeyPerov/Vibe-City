// Cache of procedural building meshes (ARCHITECTURE §7, D-25): the mesh of every visual key
// (kind, stage, lot, variant, state), generated lazily on first use, packed for chunk meshes
// (`PackedMeshData`: byte normals and colours) and kept in LRU order.
//
// Zone buildings have 16 variants (D-36). Since proto-5 (P5-02) a growing building's key also carries its stage (R and
// C 1–8, I 1–3) and its lot (one to three sizes a stage, 1×1 up to 4×6, a farm up to 8×8) in the lot's own frame, so a
// lot facing east shares the mesh of the same lot facing north: a few thousand keys at most, of which a city uses a
// fraction at a time. Placed buildings (utilities and civic) draw a full uint32 variant, so each one has its own key,
// finished and under construction. The least used are regenerated when the limit is reached.

import { generateBuilding, type BuildingKey } from '../../procgen/buildings/index.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData, type PackedMeshData } from '../mesh-convert.ts';

/** Entries kept before the least recently used ones are dropped (~25 KB each on average). */
export const BUILDING_CACHE_LIMIT = 1152;

export function buildingCacheKey(key: BuildingKey): string {
  return `${key.kind}${key.farm ? ':farm' : ''}:${key.stage}:${key.w}x${key.h}:${key.variant >>> 0}:${key.state}${key.burnt ? ':burnt' : ''}${key.neglected ? ':neglected' : ''}${key.wear ? `:wear${key.wear}` : ''}${key.ruin ? `:${key.ruin}` : ''}`;
}

export interface BuildingCacheStats {
  size: number;
  hits: number;
  misses: number;
  evictions: number;
  /** Time spent in the generator (and packing), ms. */
  generateMs: number;
}

export interface BuildingCacheOptions {
  limit?: number;
  /** Mesh source (tests); the procedural generator by default. */
  generate?: (key: BuildingKey) => MeshData;
  /** Clock for `generateMs` (tests). */
  now?: () => number;
}

export class BuildingMeshCache {
  readonly limit: number;
  /** Map iteration order is insertion order: the first entry is the least recently used. */
  readonly #entries = new Map<string, PackedMeshData>();
  readonly #generate: (key: BuildingKey) => MeshData;
  readonly #now: () => number;
  #hits = 0;
  #misses = 0;
  #evictions = 0;
  #generateMs = 0;

  constructor(options: BuildingCacheOptions = {}) {
    this.limit = Math.max(1, options.limit ?? BUILDING_CACHE_LIMIT);
    this.#generate = options.generate ?? generateBuilding;
    this.#now = options.now ?? (() => performance.now());
  }

  get stats(): BuildingCacheStats {
    return {
      size: this.#entries.size,
      hits: this.#hits,
      misses: this.#misses,
      evictions: this.#evictions,
      generateMs: this.#generateMs,
    };
  }

  /** The packed mesh of `key` (shared: never mutate it), generated on the first request. */
  get(key: BuildingKey): PackedMeshData {
    const id = buildingCacheKey(key);
    const hit = this.#entries.get(id);
    if (hit) {
      this.#hits++;
      this.#entries.delete(id);
      this.#entries.set(id, hit);
      return hit;
    }
    this.#misses++;
    const start = this.#now();
    const mesh = packMeshData(this.#generate(key));
    this.#generateMs += this.#now() - start;
    this.#entries.set(id, mesh);
    while (this.#entries.size > this.limit) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
      this.#evictions++;
    }
    return mesh;
  }

  has(key: BuildingKey): boolean {
    return this.#entries.has(buildingCacheKey(key));
  }

  clear(): void {
    this.#entries.clear();
  }
}
