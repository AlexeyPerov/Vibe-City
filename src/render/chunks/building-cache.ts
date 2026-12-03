// Cache of procedural building meshes (ARCHITECTURE §7, D-25): the mesh of every visual key
// (kind, level, w, h, variant, state), generated lazily on first use, packed for chunk meshes
// (`PackedMeshData`: byte normals and colours) and kept in LRU order.
//
// Zone buildings have 16 variants (D-36): 3 zones × 4 tiers × 16 × 3 states = 576 keys at most, plus
// burnt-out ones (192 more, only after fires). Placed buildings (utilities and civic, 25 kinds since
// proto-3) draw a full uint32 variant, so each one has its own key, finished and under construction:
// the default limit leaves room for a few hundred of them before the least used are regenerated.

import { generateBuilding, type BuildingKey } from '../../procgen/buildings/index.ts';
import type { MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData, type PackedMeshData } from '../mesh-convert.ts';

/** Entries kept before the least recently used ones are dropped (~25 KB each on average). */
export const BUILDING_CACHE_LIMIT = 1152;

export function buildingCacheKey(key: BuildingKey): string {
  return `${key.kind}:${key.level}:${key.w}x${key.h}:${key.variant >>> 0}:${key.state}${key.burnt ? ':burnt' : ''}${key.neglected ? ':neglected' : ''}${key.wear ? `:wear${key.wear}` : ''}${key.ruin ? `:${key.ruin}` : ''}`;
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
