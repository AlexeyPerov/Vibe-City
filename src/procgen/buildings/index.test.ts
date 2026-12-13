import { describe, expect, it } from 'vitest';
import { meshBounds, triangleCount, type MeshData } from '../mesh-data.ts';
import { luma } from '../palette.ts';
import {
  archetypeCount,
  archetypeOf,
  BUILDING_STATES,
  buildingSeed,
  farmKey,
  buildingTier,
  CIVIC_KINDS,
  civicKey,
  describeBuilding,
  FOOTPRINT_MARGIN,
  generateBuilding,
  heightLimit,
  isRenderableKind,
  MAX_BUILDING_HEIGHT,
  placedKey,
  triangleBudget,
  UTILITY_KINDS,
  utilityKey,
  powerPlantStackTops,
  wasteToEnergyStackTop,
  TOP_STAGE,
  ZONE_TIERS,
  zoneKey,
  zoneLookOf,
  type BuildingKey,
  type PlaceableKind,
  type ZoneKind,
} from './index.ts';
import { PLACEABLE_KINDS, placeableSpec } from '../../core/config/civic.ts';
import { BALANCE } from '../../core/config/balance.ts';
import { BUILDING_KINDS as CORE_KINDS, MAX_FOOTPRINT_SIDE, MAX_STAGE } from '../../core/types.ts';

const ZONES: readonly ZoneKind[] = ['R', 'C', 'I'];
const PARK_KINDS = PLACEABLE_KINDS.filter((k) => placeableSpec(k).role === 'parks');

/** A spread of variants: small ones (gallery) and large uint32 ones (simulation RNG). */
const VARIANTS = [...Array.from({ length: 12 }, (_, i) => i), 0x7fffffff, 0xffffffff, 2654435769, 123456789, 99991];
/** Fewer for the lots of growing buildings (many sizes): every archetype band still sees several variants. */
const LOT_VARIANTS = [0, 1, 2, 3, 4, 5, 15, 0xffffffff, 2654435769];

/** The proto-2 tiers as keys: stage 1–3 on 1×1, the 2×2 tower of a stage-7 lot (`plaza`). */
function tierKey(zone: ZoneKind, tier: (typeof ZONE_TIERS)[number], variant: number, state: BuildingKey['state'] = 'active'): BuildingKey {
  return tier === 'large' ? zoneKey(zone, zone === 'I' ? 3 : 7, variant, state, [2, 2]) : zoneKey(zone, tier, variant, state);
}

/** Every lot the simulation builds on (`BALANCE.zoneStages.lots`), as keys of stage and lot `[width, depth]`. */
function lotKeys(variant: number, state: BuildingKey['state']): BuildingKey[] {
  const keys: BuildingKey[] = [];
  for (const zone of ZONES) {
    BALANCE.zoneStages.lots[zone].forEach((sizes: readonly (readonly [number, number])[], i: number) => {
      for (const lot of sizes) keys.push(zoneKey(zone, i + 1, variant, state, lot));
    });
  }
  for (const lot of BALANCE.zoneStages.lots.farm) keys.push(farmKey(variant, state, lot));
  return keys;
}

function allKeys(): BuildingKey[] {
  const keys: BuildingKey[] = [];
  for (const state of BUILDING_STATES) {
    for (const v of VARIANTS) {
      for (const zone of ZONES) for (const tier of [1, 2, 3] as const) keys.push(zoneKey(zone, tier, v, state));
      for (const kind of PLACEABLE_KINDS) keys.push(placedKey(kind, v, state));
    }
    for (const v of LOT_VARIANTS) keys.push(...lotKeys(v, state));
  }
  // Burnt-out zone buildings (P2-08), farms included.
  for (const zone of ZONES) for (const tier of [1, 2, 3] as const) keys.push({ ...zoneKey(zone, tier, 9, 'abandoned'), burnt: true });
  for (const key of lotKeys(9, 'abandoned')) keys.push({ ...key, burnt: true });
  // Run-down parks (P3-12).
  for (const kind of PARK_KINDS) for (const v of [0, 1, 0xffffffff]) keys.push({ ...placedKey(kind, v), neglected: true });
  return keys;
}

const KEYS = allKeys();
const MESHES = new Map<BuildingKey, MeshData>(KEYS.map((k) => [k, generateBuilding(k)]));

function name(k: BuildingKey): string {
  return `${k.kind}${k.farm ? ' farm' : ''} S${k.stage} ${k.w}x${k.h} v${k.variant} ${k.state}${k.burnt ? ' burnt' : ''}${k.neglected ? ' neglected' : ''}`;
}

function bytes(m: MeshData): Uint8Array[] {
  return [m.positions, m.normals, m.colors, m.indices].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
}

/**
 * Coarse silhouette: the tallest vertex in each cell of a 6x6-per-tile grid, rounded to 0.05.
 * Two variants with the same signature would read as clones in the game view.
 */
function shapeSignature(m: MeshData, size: number): string {
  const n = 6 * size;
  const cells = new Array<number>(n * n).fill(0);
  for (let i = 0; i < m.positions.length; i += 3) {
    const cx = Math.min(n - 1, Math.floor((m.positions[i]! / size) * n));
    const cz = Math.min(n - 1, Math.floor((m.positions[i + 2]! / size) * n));
    const k = cz * n + cx;
    cells[k] = Math.max(cells[k]!, m.positions[i + 1]!);
  }
  return cells.map((h) => Math.round(h / 0.05)).join(',');
}

/** Identity of a key for lookups in `KEYS` (the same fields as the renderer's cache key). */
function buildingCacheId(k: BuildingKey): string {
  return `${k.kind}${k.farm ? 'F' : ''}:${k.stage}:${k.w}x${k.h}:${k.variant >>> 0}:${k.state}${k.burnt ? ':b' : ''}${k.neglected ? ':n' : ''}`;
}

/** Lots outside the tables (a debug spawn takes any up to 8×8): the generators must still fit them. */
function oddLots(variant: number): BuildingKey[] {
  const keys: BuildingKey[] = [];
  for (const zone of ZONES) {
    for (let stage = 1; stage <= TOP_STAGE[zone]; stage++) {
      for (const lot of [[1, 1], [1, 4], [2, 1], [5, 2], [8, 8]] as const) {
        for (const state of BUILDING_STATES) keys.push(zoneKey(zone, stage, variant, state, lot));
      }
    }
  }
  return keys;
}

function sameGeometry(a: MeshData, b: MeshData): boolean {
  if (a.positions.length !== b.positions.length) return false;
  return a.positions.every((v, i) => v === b.positions[i]);
}

describe('generateBuilding', () => {
  it('is deterministic: the same key gives byte-identical arrays', () => {
    for (const key of KEYS.filter((_, i) => i % 7 === 0)) {
      const again = generateBuilding({ ...key });
      expect(bytes(again), name(key)).toEqual(bytes(MESHES.get(key)!));
    }
  });

  it('gives different meshes for different variants of every zone tier and lot', () => {
    for (const zone of ZONES) {
      for (const tier of ZONE_TIERS) {
        const meshes = VARIANTS.map((v) => generateBuilding(tierKey(zone, tier, v)));
        for (let i = 0; i < meshes.length; i++) {
          for (let j = i + 1; j < meshes.length; j++) {
            expect(sameGeometry(meshes[i]!, meshes[j]!), `${zone} ${tier} variants ${VARIANTS[i]} / ${VARIANTS[j]}`).toBe(false);
          }
        }
      }
    }
    const lots = LOT_VARIANTS.map((v) => lotKeys(v, 'active'));
    for (let k = 0; k < lots[0]!.length; k++) {
      const meshes = lots.map((keys) => MESHES.get(KEYS.find((key) => buildingCacheId(key) === buildingCacheId(keys[k]!))!)!);
      for (let i = 0; i < meshes.length; i++) {
        for (let j = i + 1; j < meshes.length; j++) expect(sameGeometry(meshes[i]!, meshes[j]!), `${name(lots[i]![k]!)} / v${LOT_VARIANTS[j]}`).toBe(false);
      }
    }
  });

  it('has no clones among six neighbouring variants and enough distinct archetypes', () => {
    for (const zone of ZONES) {
      for (const tier of ZONE_TIERS) {
        expect(archetypeCount(zone, tier), `${zone} ${tier}`).toBeGreaterThanOrEqual(3);
        // The 2×2 complexes of I have no lot since P5-02 (until the final art, P5-07).
        if (zone === 'I' && tier === 'large') continue;
        for (const offset of [0, 6, 300, 1000, 0xfffffff0]) {
          const keys = Array.from({ length: 6 }, (_, i) => tierKey(zone, tier, offset + i));
          expect(new Set(keys.map((k) => archetypeOf(k).name)).size, `${zone} ${tier} @${offset}`).toBeGreaterThanOrEqual(3);
          // A repeated archetype must still differ in shape, not just in colour.
          const shapes = new Set(keys.map((k) => shapeSignature(generateBuilding(k), k.w)));
          expect(shapes.size, `${zone} ${tier} @${offset}`).toBe(6);
        }
      }
    }
  });

  it('stays inside the footprint with a sidewalk margin and under the height limit', () => {
    for (const key of [...KEYS, ...LOT_VARIANTS.flatMap((v) => oddLots(v))]) {
      const mesh = MESHES.get(key) ?? generateBuilding(key);
      const { min, max } = meshBounds(mesh);
      const lo = FOOTPRINT_MARGIN - 1e-6;
      expect(min[0], name(key)).toBeGreaterThanOrEqual(lo);
      expect(min[2], name(key)).toBeGreaterThanOrEqual(lo);
      expect(max[0], name(key)).toBeLessThanOrEqual(key.w - FOOTPRINT_MARGIN + 1e-6);
      expect(max[2], name(key)).toBeLessThanOrEqual(key.h - FOOTPRINT_MARGIN + 1e-6);
      expect(min[1], name(key)).toBeGreaterThanOrEqual(-1e-6);
      expect(max[1], name(key)).toBeLessThanOrEqual(heightLimit(key));
    }
  });

  it('keeps to the triangle budget of each tier and lot', () => {
    const budgets = KEYS.map((k) => [k, triangleCount(MESHES.get(k)!), triangleBudget(k)] as const);
    for (const [key, tris, budget] of budgets) expect(tris, name(key)).toBeLessThanOrEqual(budget);
    for (const key of LOT_VARIANTS.flatMap((v) => oddLots(v))) expect(triangleCount(generateBuilding(key)), name(key)).toBeLessThanOrEqual(triangleBudget(key));
    expect(triangleBudget(zoneKey('R', 1, 0))).toBe(500);
    expect(triangleBudget(zoneKey('C', 2, 0))).toBe(1000);
    expect(triangleBudget(zoneKey('I', 3, 0))).toBe(1800);
    expect(triangleBudget(zoneKey('R', 7, 0, 'active', [2, 2]))).toBe(3500);
    // A lot's budget grows with its stage and size: a stage-8 tower on 4×4 about 260 a tile, below a proto-2 stage 3.
    expect(triangleBudget(zoneKey('C', 8, 0, 'active', [4, 4]))).toBeLessThanOrEqual(16 * 1800 / 6);
    expect(triangleBudget(zoneKey('R', 5, 0, 'active', [3, 3]))).toBeGreaterThan(triangleBudget(zoneKey('R', 4, 0, 'active', [3, 3])));
    expect(triangleBudget(farmKey(0, 'active', [8, 8]))).toBeGreaterThan(triangleBudget(farmKey(0, 'active', [4, 4])));
    expect(triangleBudget(utilityKey('water_pump', 0))).toBe(3000);
    expect(triangleBudget(utilityKey('coal_plant', 0))).toBe(4500);
  });

  it('makes taller buildings at higher stages', () => {
    const height = (key: BuildingKey): number => meshBounds(MESHES.get(KEYS.find((k) => buildingCacheId(k) === buildingCacheId(key))!)!).max[1];
    const mean = (keys: BuildingKey[]): number => keys.reduce((a, k) => a + height(k), 0) / keys.length;
    for (const zone of ZONES) {
      // The proto-2 tiers on 1×1.
      const tiers = [1, 2, 3].map((tier) => mean(VARIANTS.map((v) => zoneKey(zone, tier, v))));
      for (let i = 1; i < tiers.length; i++) expect(tiers[i]!, `${zone} tier ${i + 1}`).toBeGreaterThan(tiers[i - 1]!);
      // Every stage of the lots, from 3 (I from 1) up: the mean over its lot sizes and variants.
      const stages = BALANCE.zoneStages.lots[zone].map((sizes: readonly (readonly [number, number])[], i: number) =>
        mean(sizes.flatMap((lot) => LOT_VARIANTS.map((v) => zoneKey(zone, i + 1, v, 'active', lot)))),
      );
      for (let i = zone === 'I' ? 1 : 3; i < stages.length; i++) expect(stages[i]!, `${zone} stage ${i + 1}`).toBeGreaterThan(stages[i - 1]!);
    }
    // The tallest growing buildings stand well above the old 2×2 towers' 6 units' reach; farms stay low.
    expect(height(zoneKey('C', 8, 0, 'active', [4, 4]))).toBeGreaterThan(5.5);
    expect(height(farmKey(0, 'active', [8, 8]))).toBeLessThan(1.3);
  });

  it('produces well-formed meshes: valid indices, unit normals, colours in [0, 1]', () => {
    for (const key of KEYS) {
      const m = MESHES.get(key)!;
      const vertices = m.positions.length / 3;
      expect(m.positions.length % 3, name(key)).toBe(0);
      expect(m.normals.length, name(key)).toBe(m.positions.length);
      expect(m.colors.length, name(key)).toBe(vertices * 4);
      expect(m.indices.length % 3, name(key)).toBe(0);
      expect(triangleCount(m), name(key)).toBeGreaterThan(20);
      expect(m.indices.every((i) => i < vertices), `${name(key)}: index out of range`).toBe(true);
      expect(m.positions.every(Number.isFinite), `${name(key)}: non-finite position`).toBe(true);
      expect(m.colors.every((c) => c >= 0 && c <= 1), `${name(key)}: colour out of range`).toBe(true);
      let worst = 0;
      for (let i = 0; i < m.normals.length; i += 3) {
        worst = Math.max(worst, Math.abs(Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!) - 1));
      }
      expect(worst, `${name(key)}: normal length`).toBeLessThan(1e-5);
    }
  });

  it('keeps the shape when abandoned but darkens it', () => {
    for (const zone of ZONES) {
      for (const key of [...[1, 2, 3].map((tier) => zoneKey(zone, tier, 3)), ...lotKeys(3, 'active').filter((k) => k.kind === zone)]) {
        const active = generateBuilding(key);
        const abandoned = generateBuilding({ ...key, state: 'abandoned' });
        expect(meshBounds(abandoned).max[1]).toBeCloseTo(meshBounds(active).max[1], 6);
        const meanLuma = (m: MeshData): number => {
          let sum = 0;
          for (let i = 0; i < m.colors.length; i += 4) sum += luma([m.colors[i]!, m.colors[i + 1]!, m.colors[i + 2]!]);
          return sum / (m.colors.length / 4);
        };
        expect(meanLuma(abandoned)).toBeLessThan(meanLuma(active) * 0.9);
      }
    }
  });

  it('builds construction sites that differ from the finished building, lots and farms included', () => {
    for (const key of [zoneKey('R', 3, 5), ...lotKeys(5, 'active')]) {
      const done = generateBuilding(key);
      const site = generateBuilding({ ...key, state: 'construction' });
      expect(sameGeometry(done, site), name(key)).toBe(false);
      expect(describeBuilding({ ...key, state: 'construction' })).toBe('construction site');
    }
    // A tall lot's site rises with the stage; a farm's site is its fields, not a frame.
    const siteHeight = (key: BuildingKey): number => meshBounds(generateBuilding({ ...key, state: 'construction' })).max[1];
    expect(siteHeight(zoneKey('R', 8, 1, 'active', [4, 4]))).toBeGreaterThan(siteHeight(zoneKey('R', 4, 1, 'active', [2, 2])));
    expect(siteHeight(farmKey(1, 'active', [8, 8]))).toBeLessThan(0.8);
  });

  it('seeds from the key without the state', () => {
    const k = zoneKey('C', 2, 77);
    expect(buildingSeed(k)).toBe(buildingSeed({ ...k, state: 'abandoned' }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, variant: 78 }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, kind: 'R' }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, stage: 3 }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, h: 2 }));
    expect(buildingSeed(farmKey(4, 'active', [4, 4]))).not.toBe(buildingSeed(zoneKey('I', 1, 4, 'active', [4, 4])));
  });

  it('draws a lot by its look: proto-2 houses on 1×1 and on the front of 1×N, 2×2 towers on stage-7 plazas (P5-02)', () => {
    expect(zoneLookOf(zoneKey('R', 1, 0))).toBe('tile');
    expect(zoneLookOf(zoneKey('C', 3, 0))).toBe('tile');
    expect(zoneLookOf(zoneKey('R', 2, 0, 'active', [1, 3]))).toBe('front');
    expect(zoneLookOf(zoneKey('I', 1, 0, 'active', [1, 2]))).toBe('lot');
    expect(zoneLookOf(zoneKey('R', 3, 0, 'active', [2, 3]))).toBe('lot');
    expect(zoneLookOf(zoneKey('C', 7, 0, 'active', [3, 4]))).toBe('plaza');
    expect(zoneLookOf(zoneKey('C', 8, 0, 'active', [3, 4]))).toBe('lot');
    expect(zoneLookOf(farmKey(0))).toBe('farm');
    expect(zoneLookOf(placedKey('clinic', 0))).toBeNull();
    // A house on the front of a 1×2 lot is the 1×1 house of its stage (at most stage 2's), its yard behind it.
    for (const v of [0, 1, 2, 7]) {
      const front = generateBuilding(zoneKey('R', 1, v, 'active', [1, 2]));
      expect(meshBounds(front).max[1]).toBeLessThanOrEqual(heightLimit(zoneKey('R', 1, v)));
      expect(meshBounds(front).max[2]).toBeGreaterThan(1.5);
      expect(archetypeOf(zoneKey('R', 1, v, 'active', [1, 2])).name).toBe(archetypeOf(zoneKey('R', 1, v)).name);
      expect(archetypeOf(zoneKey('R', 3, v, 'active', [1, 3])).name).toBe(archetypeOf(zoneKey('R', 2, v)).name);
    }
    // Names of the lot looks for the gallery and the inspector.
    expect(describeBuilding(zoneKey('C', 8, 1, 'active', [4, 4]))).toBe('office tower');
    expect(describeBuilding(zoneKey('I', 3, 0, 'active', [4, 6]))).toBe('works');
    expect(describeBuilding(farmKey(1, 'abandoned'))).toBe('dairy farm (abandoned)');
    expect(new Set(LOT_VARIANTS.map((v) => describeBuilding(farmKey(v)))).size).toBe(3);
  });

  it('fills the lot: no growing building is drawn into a corner of it', () => {
    for (const key of lotKeys(2, 'active')) {
      const { min, max } = meshBounds(MESHES.get(KEYS.find((k) => buildingCacheId(k) === buildingCacheId(key))!)!);
      expect(max[0] - min[0], name(key)).toBeGreaterThan(key.w - 0.25);
      expect(max[2] - min[2], name(key)).toBeGreaterThan(key.h - 0.25);
    }
  });

  it('draws every core building kind below the chunk height bound', () => {
    for (const kind of CORE_KINDS) expect(isRenderableKind(kind), kind).toBe(true);
    for (const key of KEYS) expect(heightLimit(key)).toBeLessThanOrEqual(MAX_BUILDING_HEIGHT);
    // Stage-8 towers are the tallest growing buildings; the chunk bound stays sane.
    expect(MAX_BUILDING_HEIGHT).toBeLessThanOrEqual(10);
    expect(TOP_STAGE).toEqual(BALANCE.stages.max);
    expect(Math.max(...Object.values(TOP_STAGE))).toBe(MAX_STAGE);
    expect(isRenderableKind('power_plant')).toBe(false);
    expect(isRenderableKind('incinerator')).toBe(false);
  });

  it('takes every placed footprint from the catalog, oblong ones included', () => {
    expect(new Set(PLACEABLE_KINDS)).toEqual(new Set([...UTILITY_KINDS, ...CIVIC_KINDS]));
    for (const kind of PLACEABLE_KINDS) {
      const key = placedKey(kind, 3);
      const spec = placeableSpec(kind);
      expect([key.w, key.h], kind).toEqual([spec.w, spec.h]);
      expect(Math.max(key.w, key.h), kind).toBeLessThanOrEqual(MAX_FOOTPRINT_SIDE);
      // The mesh fills its footprint: no oblong building is drawn into a square.
      const { min, max } = meshBounds(generateBuilding(key));
      expect(max[0] - min[0], kind).toBeGreaterThan(key.w - 0.25);
      expect(max[2] - min[2], kind).toBeGreaterThan(key.h - 0.25);
    }
    expect([placedKey('police_station', 0).w, placedKey('police_station', 0).h]).toEqual([3, 2]);
    expect([placedKey('fire_station', 0).w, placedKey('fire_station', 0).h]).toEqual([1, 2]);
    expect([placedKey('wind_turbine', 0).w, placedKey('wind_turbine', 0).h]).toEqual([2, 1]);
    expect(placedKey('waste_to_energy', 0).w).toBe(4);
    expect(utilityKey('gas_plant', 1)).toEqual(placedKey('gas_plant', 1));
    expect(civicKey('clinic', 1)).toEqual(placedKey('clinic', 1));
  });

  it('gives placed kinds their tiers, distinct variants and a construction site of their own', () => {
    const tier = (kind: PlaceableKind): string => String(buildingTier(placedKey(kind, 0)));
    expect(tier('park')).toBe('park');
    expect(tier('large_park')).toBe('park-large');
    expect(tier('clinic')).toBe('civic');
    expect(tier('police_station')).toBe('civic-large');
    expect(tier('wind_turbine')).toBe('utility');
    expect(tier('oil_plant')).toBe('plant');
    expect(triangleBudget(civicKey('park', 0))).toBe(1200);
    for (const kind of PLACEABLE_KINDS) {
      const key = placedKey(kind, 0);
      expect(archetypeOf(key).name.length, kind).toBeGreaterThan(3);
      // Neighbouring variants differ (mirrored layouts, styles, jitter), and the site differs from the building.
      const meshes = [0, 1, 2, 3].map((v) => generateBuilding(placedKey(kind, v)));
      for (let i = 1; i < meshes.length; i++) expect(sameGeometry(meshes[i - 1]!, meshes[i]!), `${kind} v${i}`).toBe(false);
      expect(sameGeometry(meshes[0]!, generateBuilding(placedKey(kind, 0, 'construction'))), kind).toBe(false);
    }
    expect(describeBuilding(civicKey('plaza', 1, 'construction'))).toBe('construction site');
    expect(describeBuilding(civicKey('large_park', 1, 'construction'))).toBe('construction site');
  });

  it('tells the size tiers of a service apart by silhouette', () => {
    const height = (kind: PlaceableKind): number => meshBounds(generateBuilding(placedKey(kind, 0))).max[1];
    // Police post < station < headquarters; the larger fire station and hospital are taller too.
    expect(height('police_post')).toBeLessThan(height('police_station'));
    expect(height('police_station')).toBeLessThan(height('police_headquarters') - 0.5);
    expect(height('fire_headquarters')).toBeGreaterThan(height('fire_station'));
    expect(height('medical_center')).toBeGreaterThan(height('clinic') + 0.5);
    expect(height('secondary_school')).toBeGreaterThan(height('primary_school'));
    // Stacks and towers: the coal and waste-to-energy stacks stand out, parks stay low.
    expect(height('coal_plant')).toBeGreaterThan(5);
    expect(height('waste_to_energy')).toBeGreaterThan(4);
    expect(height('wind_turbine')).toBeGreaterThan(2.5);
    expect(height('water_tower')).toBeGreaterThan(height('water_pump') + 0.5);
    for (const kind of ['lawn', 'park', 'playground', 'square'] as const) expect(height(kind), kind).toBeLessThan(0.8);
  });

  it('puts the waste-to-energy smoke at the top of its stack', () => {
    for (const v of [0, 1, 7, 0xffffffff]) {
      const top = wasteToEnergyStackTop(v);
      const m = generateBuilding(civicKey('waste_to_energy', v));
      expect(top[1]).toBeCloseTo(meshBounds(m).max[1], 2);
      let near = false;
      for (let i = 0; i < m.positions.length; i += 3) {
        if (Math.abs(m.positions[i + 1]! - top[1]) < 1e-3 && Math.hypot(m.positions[i]! - top[0], m.positions[i + 2]! - top[2]) < 0.18) near = true;
      }
      expect(near, `stack top of v${v}`).toBe(true);
    }
  });

  it('chars a burnt-out building: same shape, darker than a dusty abandoned one', () => {
    const meanLuma = (m: MeshData): number => {
      let sum = 0;
      for (let i = 0; i < m.colors.length; i += 4) sum += luma([m.colors[i]!, m.colors[i + 1]!, m.colors[i + 2]!]);
      return sum / (m.colors.length / 4);
    };
    for (const key of [...ZONE_TIERS.map((tier) => tierKey('C', tier, 9, 'abandoned')), ...lotKeys(9, 'abandoned')]) {
      const abandoned = generateBuilding(key);
      const burnt = generateBuilding({ ...key, burnt: true });
      expect(sameGeometry(abandoned, burnt), name(key)).toBe(true);
      expect(meanLuma(burnt), name(key)).toBeLessThan(meanLuma(abandoned) * 0.8);
    }
    expect(describeBuilding({ ...zoneKey('R', 2, 1, 'abandoned'), burnt: true })).toMatch(/burnt out/);
  });

  it('puts the power plants\' smoke at the tops of their stacks (P3-12)', () => {
    for (const kind of ['gas_plant', 'coal_plant', 'oil_plant'] as const) {
      for (const v of [0, 1, 7, 0xffffffff]) {
        const tops = powerPlantStackTops(kind, v);
        expect(tops).toHaveLength(kind === 'gas_plant' ? 2 : 1);
        const m = generateBuilding(utilityKey(kind, v));
        for (const top of tops) {
          let near = false;
          for (let i = 0; i < m.positions.length; i += 3) {
            if (Math.abs(m.positions[i + 1]! - top[1]) < 1e-3 && Math.hypot(m.positions[i]! - top[0], m.positions[i + 2]! - top[2]) < 0.2) near = true;
          }
          expect(near, `${kind} v${v} stack at ${top.map((c) => c.toFixed(2)).join(', ')}`).toBe(true);
        }
      }
    }
    // The coal stack is the tallest, then oil, then gas (their silhouettes, P3-00).
    expect(powerPlantStackTops('coal_plant', 3)[0]![1]).toBeGreaterThan(powerPlantStackTops('oil_plant', 3)[0]![1]);
    expect(powerPlantStackTops('oil_plant', 3)[0]![1]).toBeGreaterThan(powerPlantStackTops('gas_plant', 3)[0]![1]);
  });

  it('a run-down park (P3-12): the same park, every vertex in place, dried out; only finished parks', () => {
    // Greenness of the vertices green in the well-kept park (lawn, leaves): a sandy beach is mostly not green.
    const green = (c: ArrayLike<number>, i: number): number => c[i + 1]! - Math.max(c[i]!, c[i + 2]!);
    const greenness = (m: MeshData, of: MeshData): number => {
      let sum = 0;
      let n = 0;
      for (let i = 0; i < m.colors.length; i += 4) {
        if (green(of.colors, i) <= 0) continue;
        sum += green(m.colors, i);
        n += 1;
      }
      return sum / Math.max(1, n);
    };
    for (const kind of PARK_KINDS) {
      const fine = generateBuilding(placedKey(kind, 4));
      const worn = generateBuilding({ ...placedKey(kind, 4), neglected: true });
      // Colours only: the renderer swaps them in a drawn chunk without rebuilding it.
      expect(sameGeometry(fine, worn), kind).toBe(true);
      expect(greenness(worn, fine), kind).toBeLessThan(greenness(fine, fine));
      expect(describeBuilding({ ...placedKey(kind, 4), neglected: true })).toMatch(/run-down/);
    }
    expect(() => generateBuilding({ ...civicKey('clinic', 1), neglected: true })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('park', 1, 'construction'), neglected: true })).toThrow(RangeError);
  });

  it('rejects impossible keys', () => {
    expect(() => generateBuilding({ ...civicKey('primary_school', 1), w: 1, h: 1 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('park', 1), w: 2, h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('clinic', 1), stage: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('clinic', 1), farm: true })).toThrow(RangeError);
    expect(() => generateBuilding(zoneKey('I', 4, 1, 'active', [4, 4]))).toThrow(RangeError);
    expect(() => generateBuilding(zoneKey('R', 9, 1, 'active', [4, 4]))).toThrow(RangeError);
    expect(() => generateBuilding({ ...farmKey(1), stage: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...farmKey(1), kind: 'R' })).toThrow(RangeError);
    expect(() => generateBuilding(zoneKey('C', 2, 1, 'active', [9, 2]))).toThrow(RangeError);
    expect(() => generateBuilding(zoneKey('C', 2, 1, 'active', [0, 2]))).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), burnt: true })).toThrow(RangeError);
    expect(() => generateBuilding({ ...utilityKey('coal_plant', 1), w: 2, h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...utilityKey('water_pump', 1), w: 2, h: 2 })).toThrow(RangeError);
    // An oblong kind turned on its side is not its catalog footprint.
    expect(() => generateBuilding({ ...civicKey('police_station', 1), w: 2, h: 3 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...utilityKey('wind_turbine', 1), w: 1, h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('waste_to_energy', 1), w: 5, h: 5 })).toThrow(RangeError);
    expect(() => generateBuilding({ kind: 'incinerator', stage: 1, w: 2, h: 2, variant: 0, state: 'active' } as unknown as BuildingKey)).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), variant: 1.5 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), stage: 1.5 as 1 })).toThrow(RangeError);
  });
});
