import { describe, expect, it } from 'vitest';
import { farmKey, generateBuilding, utilityKey, zoneKey, type BuildingKey } from '../../procgen/buildings/index.ts';
import { MeshBuilder, type MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData } from '../mesh-convert.ts';
import { BUILDING_CACHE_LIMIT, buildingCacheKey, BuildingMeshCache } from './building-cache.ts';

function counting(): { generate: (key: BuildingKey) => MeshData; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    generate(key) {
      calls.push(buildingCacheKey(key));
      return new MeshBuilder({ ao: null }).box(0, 0, 0, 1, key.stage, 1, [1, 1, 1]).build();
    },
  };
}

describe('BuildingMeshCache', () => {
  it('generates lazily, once per visual key; the state is part of the key', () => {
    const src = counting();
    const cache = new BuildingMeshCache({ generate: src.generate });
    expect(cache.stats.size).toBe(0);
    const a = cache.get(zoneKey('R', 2, 5));
    expect(cache.get(zoneKey('R', 2, 5))).toBe(a);
    const abandoned = cache.get(zoneKey('R', 2, 5, 'abandoned'));
    expect(abandoned).not.toBe(a);
    cache.get(zoneKey('R', 2, 6));
    expect(src.calls).toEqual(['R:2:1x1:5:active', 'R:2:1x1:5:abandoned', 'R:2:1x1:6:active']);
    expect(cache.stats).toMatchObject({ size: 3, hits: 1, misses: 3, evictions: 0 });
  });

  it('drops the least recently used entry over the limit', () => {
    const src = counting();
    const cache = new BuildingMeshCache({ generate: src.generate, limit: 2 });
    const k1 = zoneKey('C', 1, 1);
    const k2 = zoneKey('C', 1, 2);
    const k3 = zoneKey('C', 1, 3);
    cache.get(k1);
    cache.get(k2);
    cache.get(k1); // k2 is now the oldest
    cache.get(k3);
    expect(cache.has(k1)).toBe(true);
    expect(cache.has(k2)).toBe(false);
    expect(cache.has(k3)).toBe(true);
    expect(cache.stats).toMatchObject({ size: 2, evictions: 1 });
    cache.get(k2);
    expect(src.calls.filter((c) => c === buildingCacheKey(k2))).toHaveLength(2);
  });

  it('keeps every finished zone look of the lot tables at once, and keys stage, lot, farms and full uint32 variants', () => {
    // 44 lot sizes over the stages of R, C, I and farms (BALANCE.zoneStages.lots) × 16 variants (D-36), plus room for
    // sites, abandoned buildings and placed kinds.
    expect(BUILDING_CACHE_LIMIT).toBeGreaterThanOrEqual(44 * 16 + 256);
    expect(buildingCacheKey(utilityKey('coal_plant', 0xfedcba98))).toBe('coal_plant:1:4x4:4275878552:active');
    expect(buildingCacheKey(utilityKey('wind_turbine', 7))).toBe('wind_turbine:1:2x1:7:active');
    expect(buildingCacheKey(zoneKey('C', 8, 3, 'active', [3, 4]))).toBe('C:8:3x4:3:active');
    expect(buildingCacheKey(farmKey(3, 'abandoned', [6, 6]))).toBe('I:farm:1:6x6:3:abandoned');
    // A farm and a factory of the same lot are different looks.
    expect(buildingCacheKey(farmKey(3, 'active', [4, 4]))).not.toBe(buildingCacheKey(zoneKey('I', 1, 3, 'active', [4, 4])));
  });

  it('defaults to the procedural generator', () => {
    const cache = new BuildingMeshCache();
    const key = zoneKey('I', 3, 3, 'construction', [4, 6]);
    const mesh = generateBuilding(key);
    expect(cache.get(key)).toEqual(packMeshData(mesh));
    expect(cache.stats.generateMs).toBeGreaterThanOrEqual(0);
  });
});
