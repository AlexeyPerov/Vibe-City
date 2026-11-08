import { describe, expect, it } from 'vitest';
import { meshBounds, triangleCount, type MeshData, type Vec3 } from '../mesh-data.ts';
import { luma } from '../palette.ts';
import {
  buildDecorMesh,
  DECOR_BUDGET,
  DECOR_IDS,
  DECOR_TEMPLATES,
  decorBudget,
  decorTemplate,
  LAMP_ARM_REACH,
  TREE_SPECIES,
  treeSpecies,
  type DecorKind,
} from './index.ts';

function bytes(m: MeshData): Uint8Array[] {
  return [m.positions, m.normals, m.colors, m.indices].map((a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
}

function vertex(m: MeshData, i: number): Vec3 {
  return [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
}

function kinds(kind: DecorKind) {
  return DECOR_TEMPLATES.filter((t) => t.kind === kind);
}

describe('decor templates', () => {
  it('registers four trees, two bushes and a lamp', () => {
    expect(DECOR_TEMPLATES.map((t) => t.id)).toEqual(DECOR_IDS);
    expect(new Set(DECOR_IDS).size).toBe(DECOR_IDS.length);
    expect(kinds('tree').map((t) => t.id)).toEqual(TREE_SPECIES);
    expect(kinds('bush')).toHaveLength(2);
    expect(kinds('lamp').map((t) => t.id)).toEqual(['street-lamp']);
    expect(decorTemplate('tree-poplar').name).toBe('Poplar');
  });

  it('is deterministic: rebuilding a template gives byte-identical arrays', () => {
    for (const t of DECOR_TEMPLATES) {
      expect(bytes(buildDecorMesh(t.id)), t.id).toEqual(bytes(t.meshData));
    }
  });

  it('keeps to the triangle budgets (tree 250, bush 80, lamp 120)', () => {
    expect(DECOR_BUDGET).toEqual({ tree: 250, bush: 80, lamp: 120 });
    for (const t of DECOR_TEMPLATES) {
      const tris = triangleCount(t.meshData);
      expect(tris, t.id).toBeLessThanOrEqual(decorBudget(t.id));
      expect(tris, t.id).toBeGreaterThanOrEqual(40);
    }
  });

  it('has the sizes of the design: trees 0.4-0.9 tall, low bushes, a lamp about a floor and a half', () => {
    for (const t of DECOR_TEMPLATES) {
      const { min, max } = meshBounds(t.meshData);
      expect(min[1], `${t.id} dips below the ground`).toBeGreaterThanOrEqual(-1e-6);
      expect(t.height, t.id).toBeCloseTo(max[1], 6);
      let radius = 0;
      for (let i = 0; i < t.meshData.positions.length / 3; i++) {
        const [x, , z] = vertex(t.meshData, i);
        radius = Math.max(radius, Math.hypot(x, z));
      }
      expect(t.footprintRadius, t.id).toBeCloseTo(radius, 6);
    }
    for (const t of kinds('tree')) {
      expect(t.height, t.id).toBeGreaterThanOrEqual(0.4);
      expect(t.height, t.id).toBeLessThanOrEqual(0.9);
      // Up to three trees at +15 % scale must fit a tile.
      expect(t.footprintRadius * 1.15, t.id).toBeLessThan(0.3);
      expect(t.footprintRadius, t.id).toBeGreaterThan(0.1);
    }
    for (const t of kinds('bush')) {
      expect(t.height, t.id).toBeLessThan(0.25);
      expect(t.footprintRadius, t.id).toBeLessThan(0.2);
    }
    const lamp = decorTemplate('street-lamp');
    expect(lamp.height).toBeGreaterThan(0.25);
    expect(lamp.height).toBeLessThan(0.45);
    // The arm reaches towards -Z (the road), nothing sticks out the other way.
    const { min, max } = meshBounds(lamp.meshData);
    expect(min[2]).toBeLessThan(-LAMP_ARM_REACH);
    expect(max[2]).toBeLessThan(0.03);
    expect(Math.max(-min[0], max[0])).toBeLessThan(0.04);
  });

  it('produces well-formed meshes: valid indices, unit normals matching the winding, colours in [0, 1]', () => {
    for (const t of DECOR_TEMPLATES) {
      const m = t.meshData;
      const vertices = m.positions.length / 3;
      expect(m.normals.length, t.id).toBe(m.positions.length);
      expect(m.colors.length, t.id).toBe(vertices * 4);
      expect(m.indices.every((i) => i < vertices), t.id).toBe(true);
      expect(m.positions.every(Number.isFinite), t.id).toBe(true);
      expect(m.colors.every((c) => c >= 0 && c <= 1), t.id).toBe(true);
      for (let k = 0; k < m.indices.length; k += 3) {
        const [a, b, c] = [vertex(m, m.indices[k]!), vertex(m, m.indices[k + 1]!), vertex(m, m.indices[k + 2]!)];
        // Front normal = cross(c - a, b - a) (D-25).
        const u: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const len = Math.hypot(...n);
        const i = m.indices[k]! * 3;
        const stored: Vec3 = [m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!];
        expect(Math.abs(Math.hypot(...stored) - 1), `${t.id}: normal length`).toBeLessThan(1e-5);
        expect((n[0] * stored[0] + n[1] * stored[1] + n[2] * stored[2]) / len, `${t.id}: triangle ${k / 3}`).toBeGreaterThan(0.999);
      }
    }
  });

  it('faces outwards: the signed volume of every template is positive', () => {
    for (const t of DECOR_TEMPLATES) {
      const m = t.meshData;
      // Divergence theorem with our winding (front = cross(c - a, b - a)): outward faces give
      // a positive sum of dot(a, cross(c, b)) / 6; an inside-out crown would make it negative.
      let volume = 0;
      for (let k = 0; k < m.indices.length; k += 3) {
        const [a, b, c] = [vertex(m, m.indices[k]!), vertex(m, m.indices[k + 1]!), vertex(m, m.indices[k + 2]!)];
        const cb: Vec3 = [c[1] * b[2] - c[2] * b[1], c[2] * b[0] - c[0] * b[2], c[0] * b[1] - c[1] * b[0]];
        volume += (a[0] * cb[0] + a[1] * cb[1] + a[2] * cb[2]) / 6;
      }
      const box = meshBounds(m);
      const boxVolume = (box.max[0] - box.min[0]) * (box.max[1] - box.min[1]) * (box.max[2] - box.min[2]);
      expect(volume / boxVolume, t.id).toBeGreaterThan(t.kind === 'lamp' ? 0.005 : 0.15);
    }
  });

  it('bakes two or three greens into every tree', () => {
    for (const t of kinds('tree')) {
      const greens: number[] = [];
      const c = t.meshData.colors;
      for (let i = 0; i < c.length; i += 4) {
        if (c[i + 1]! > c[i]! && c[i + 1]! > c[i + 2]!) greens.push(luma([c[i]!, c[i + 1]!, c[i + 2]!]));
      }
      expect(greens.length, t.id).toBeGreaterThan(t.meshData.colors.length / 4 / 2);
      expect(Math.max(...greens) / Math.min(...greens), t.id).toBeGreaterThan(1.2);
    }
  });

  it('maps tree layer values to species', () => {
    expect(treeSpecies(0)).toBeNull();
    expect(treeSpecies(-1)).toBeNull();
    expect(treeSpecies(1.5)).toBeNull();
    expect([1, 2, 3, 4].map(treeSpecies)).toEqual(TREE_SPECIES);
    expect(treeSpecies(5)).toBe('tree-deciduous');
  });
});
