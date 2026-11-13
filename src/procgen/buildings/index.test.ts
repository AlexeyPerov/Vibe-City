import { describe, expect, it } from 'vitest';
import { meshBounds, triangleCount, type MeshData } from '../mesh-data.ts';
import { luma } from '../palette.ts';
import {
  archetypeCount,
  archetypeOf,
  BUILDING_STATES,
  buildingSeed,
  CIVIC_KINDS,
  civicKey,
  describeBuilding,
  FOOTPRINT_MARGIN,
  generateBuilding,
  heightLimit,
  incineratorStackTop,
  isRenderableKind,
  MAX_BUILDING_HEIGHT,
  triangleBudget,
  utilityKey,
  ZONE_TIERS,
  zoneKey,
  type BuildingKey,
  type ZoneKind,
} from './index.ts';
import { BUILDING_KINDS as CORE_KINDS } from '../../core/types.ts';

const ZONES: readonly ZoneKind[] = ['R', 'C', 'I'];

/** A spread of variants: small ones (gallery) and large uint32 ones (simulation RNG). */
const VARIANTS = [...Array.from({ length: 12 }, (_, i) => i), 0x7fffffff, 0xffffffff, 2654435769, 123456789, 99991];

function allKeys(): BuildingKey[] {
  const keys: BuildingKey[] = [];
  for (const state of BUILDING_STATES) {
    for (const v of VARIANTS) {
      for (const zone of ZONES) for (const tier of ZONE_TIERS) keys.push(zoneKey(zone, tier, v, state));
      keys.push(utilityKey('power_plant', v, state), utilityKey('water_pump', v, state));
      for (const kind of CIVIC_KINDS) keys.push(civicKey(kind, v, state));
    }
  }
  // Burnt-out zone buildings (P2-08).
  for (const zone of ZONES) for (const tier of ZONE_TIERS) keys.push({ ...zoneKey(zone, tier, 9, 'abandoned'), burnt: true });
  return keys;
}

const KEYS = allKeys();
const MESHES = new Map<BuildingKey, MeshData>(KEYS.map((k) => [k, generateBuilding(k)]));

function name(k: BuildingKey): string {
  return `${k.kind} L${k.level} ${k.w}x${k.h} v${k.variant} ${k.state}${k.burnt ? ' burnt' : ''}`;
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

  it('gives different meshes for different variants of every zone tier', () => {
    for (const zone of ZONES) {
      for (const tier of ZONE_TIERS) {
        const meshes = VARIANTS.map((v) => generateBuilding(zoneKey(zone, tier, v)));
        for (let i = 0; i < meshes.length; i++) {
          for (let j = i + 1; j < meshes.length; j++) {
            expect(sameGeometry(meshes[i]!, meshes[j]!), `${zone} ${tier} variants ${VARIANTS[i]} / ${VARIANTS[j]}`).toBe(false);
          }
        }
      }
    }
  });

  it('has no clones among six neighbouring variants and enough distinct archetypes', () => {
    for (const zone of ZONES) {
      for (const tier of ZONE_TIERS) {
        expect(archetypeCount(zone, tier), `${zone} ${tier}`).toBeGreaterThanOrEqual(3);
        for (const offset of [0, 6, 300, 1000, 0xfffffff0]) {
          const keys = Array.from({ length: 6 }, (_, i) => zoneKey(zone, tier, offset + i));
          expect(new Set(keys.map((k) => archetypeOf(k).name)).size, `${zone} ${tier} @${offset}`).toBeGreaterThanOrEqual(3);
          // A repeated archetype must still differ in shape, not just in colour.
          const shapes = new Set(keys.map((k) => shapeSignature(generateBuilding(k), k.w)));
          expect(shapes.size, `${zone} ${tier} @${offset}`).toBe(6);
        }
      }
    }
  });

  it('stays inside the footprint with a sidewalk margin and under the height limit', () => {
    for (const key of KEYS) {
      const { min, max } = meshBounds(MESHES.get(key)!);
      const lo = FOOTPRINT_MARGIN - 1e-6;
      const hi = key.w - FOOTPRINT_MARGIN + 1e-6;
      expect(min[0], name(key)).toBeGreaterThanOrEqual(lo);
      expect(min[2], name(key)).toBeGreaterThanOrEqual(lo);
      expect(max[0], name(key)).toBeLessThanOrEqual(hi);
      expect(max[2], name(key)).toBeLessThanOrEqual(hi);
      expect(min[1], name(key)).toBeGreaterThanOrEqual(-1e-6);
      expect(max[1], name(key)).toBeLessThanOrEqual(heightLimit(key));
    }
  });

  it('keeps to the triangle budget of each tier', () => {
    const budgets = KEYS.map((k) => [k, triangleCount(MESHES.get(k)!), triangleBudget(k)] as const);
    for (const [key, tris, budget] of budgets) expect(tris, name(key)).toBeLessThanOrEqual(budget);
    expect(triangleBudget(zoneKey('R', 1, 0))).toBe(500);
    expect(triangleBudget(zoneKey('C', 2, 0))).toBe(1000);
    expect(triangleBudget(zoneKey('I', 3, 0))).toBe(1800);
    expect(triangleBudget(zoneKey('R', 'large', 0))).toBe(3500);
    expect(triangleBudget(utilityKey('power_plant', 0))).toBe(3000);
  });

  it('makes taller buildings at higher stages', () => {
    for (const zone of ZONES) {
      const avg = ZONE_TIERS.map((tier) => {
        const hs = VARIANTS.map((v) => meshBounds(MESHES.get(KEYS.find((k) => k.kind === zone && k.variant === v && k.state === 'active' && (tier === 'large' ? k.w === 2 : k.w === 1 && k.level === tier))!)!).max[1]);
        return hs.reduce((a, b) => a + b, 0) / hs.length;
      });
      for (let i = 1; i < avg.length; i++) expect(avg[i]!, `${zone} tier ${ZONE_TIERS[i]}`).toBeGreaterThan(avg[i - 1]!);
    }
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
      for (const tier of ZONE_TIERS) {
        const active = MESHES.get(KEYS.find((k) => k.kind === zone && k.state === 'active' && k.variant === 3 && (tier === 'large' ? k.w === 2 : k.w === 1 && k.level === tier))!)!;
        const abandoned = generateBuilding({ ...zoneKey(zone, tier, 3), state: 'abandoned' });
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

  it('builds construction sites that differ from the finished building', () => {
    const done = generateBuilding(zoneKey('R', 3, 5));
    const site = generateBuilding(zoneKey('R', 3, 5, 'construction'));
    expect(sameGeometry(done, site)).toBe(false);
  });

  it('seeds from the key without the state', () => {
    const k = zoneKey('C', 2, 77);
    expect(buildingSeed(k)).toBe(buildingSeed({ ...k, state: 'abandoned' }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, variant: 78 }));
    expect(buildingSeed(k)).not.toBe(buildingSeed({ ...k, kind: 'R' }));
  });

  it('draws every core building kind, civic ones (P2-08) included, below the chunk height bound', () => {
    for (const kind of CORE_KINDS) expect(isRenderableKind(kind), kind).toBe(true);
    for (const key of KEYS) expect(heightLimit(key)).toBeLessThanOrEqual(MAX_BUILDING_HEIGHT);
  });

  it('gives civic kinds their budgets, sizes and distinct looks', () => {
    expect(triangleBudget(civicKey('park', 0))).toBe(1200);
    for (const kind of CIVIC_KINDS) {
      const key = civicKey(kind, 0);
      expect(key.w, kind).toBe(kind === 'park' ? 1 : 2);
      if (kind !== 'park') expect(triangleBudget(key), kind).toBe(3500);
      expect(archetypeOf(key).name.length).toBeGreaterThan(3);
      // Neighbouring variants differ (mirrored layouts, styles, jitter), and the site differs from the building.
      const meshes = [0, 1, 2, 3].map((v) => generateBuilding(civicKey(kind, v)));
      for (let i = 1; i < meshes.length; i++) expect(sameGeometry(meshes[i - 1]!, meshes[i]!), `${kind} v${i}`).toBe(false);
      expect(sameGeometry(meshes[0]!, generateBuilding(civicKey(kind, 0, 'construction'))), kind).toBe(false);
    }
    // Silhouettes tell the kinds apart at game zoom: heights differ between the services.
    const height = (kind: (typeof CIVIC_KINDS)[number]): number => meshBounds(generateBuilding(civicKey(kind, 0))).max[1];
    expect(height('incinerator')).toBeGreaterThan(3);
    expect(height('hospital')).toBeGreaterThan(height('school'));
    expect(height('fire_station')).toBeGreaterThan(height('police_station'));
    expect(height('park')).toBeLessThan(0.8);
    expect(describeBuilding(civicKey('plaza', 1, 'construction'))).toBe('construction site');
  });

  it('puts the incinerator smoke at the top of its stack', () => {
    for (const v of [0, 1, 7, 0xffffffff]) {
      const top = incineratorStackTop(v);
      const m = generateBuilding(civicKey('incinerator', v));
      expect(top[1]).toBeCloseTo(meshBounds(m).max[1], 2);
      let near = false;
      for (let i = 0; i < m.positions.length; i += 3) {
        if (Math.abs(m.positions[i + 1]! - top[1]) < 1e-3 && Math.hypot(m.positions[i]! - top[0], m.positions[i + 2]! - top[2]) < 0.12) near = true;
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
    for (const tier of ZONE_TIERS) {
      const abandoned = generateBuilding(zoneKey('C', tier, 9, 'abandoned'));
      const burnt = generateBuilding({ ...zoneKey('C', tier, 9, 'abandoned'), burnt: true });
      expect(sameGeometry(abandoned, burnt)).toBe(true);
      expect(meanLuma(burnt)).toBeLessThan(meanLuma(abandoned) * 0.8);
    }
    expect(describeBuilding({ ...zoneKey('R', 2, 1, 'abandoned'), burnt: true })).toMatch(/burnt out/);
  });

  it('rejects impossible keys', () => {
    expect(() => generateBuilding({ ...civicKey('school', 1), w: 1, h: 1 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('park', 1), w: 2, h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...civicKey('hospital', 1), level: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), burnt: true })).toThrow(RangeError);
    expect(() => generateBuilding({ ...utilityKey('power_plant', 1), w: 1, h: 1 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...utilityKey('water_pump', 1), w: 2, h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), h: 2 })).toThrow(RangeError);
    expect(() => generateBuilding({ ...zoneKey('R', 1, 1), variant: 1.5 })).toThrow(RangeError);
  });
});
