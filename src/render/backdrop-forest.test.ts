import { describe, expect, it } from 'vitest';
import { createNewGame } from '../core/state.ts';
import { meshBounds, type MeshData } from '../procgen/mesh-data.ts';
import { luma } from '../procgen/palette.ts';
import { distanceOutside, hazeDistance, LAND_Y, landColor } from './backdrop.ts';
import { buildOutsideForest, outsideTrees } from './backdrop-forest.ts';

/** Seed 42 on 64×64: the highway runs along X on row 39 (see ground.test.ts). */
const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });
const { world } = state;
const HIGHWAY_ROW = 39;

function triangles(mesh: MeshData): { a: number; b: number; c: number }[] {
  const out = [];
  for (let k = 0; k < mesh.indices.length; k += 3) out.push({ a: mesh.indices[k]!, b: mesh.indices[k + 1]!, c: mesh.indices[k + 2]! });
  return out;
}

const vertex = (mesh: MeshData, i: number): [number, number, number] => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
const colorOf = (mesh: MeshData, i: number): [number, number, number] => [mesh.colors[i * 4]!, mesh.colors[i * 4 + 1]!, mesh.colors[i * 4 + 2]!];

/** y component of the MeshData triangle normal cross(c − a, b − a) (D-25). */
function normalY(mesh: MeshData, t: { a: number; b: number; c: number }): number {
  const a = vertex(mesh, t.a);
  const b = vertex(mesh, t.b);
  const c = vertex(mesh, t.c);
  return (c[2] - a[2]) * (b[0] - a[0]) - (c[0] - a[0]) * (b[2] - a[2]);
}

describe('outsideTrees', () => {
  const groups = outsideTrees(world, state.meta.seed);
  const trees = groups.flat();

  it('plants clumps of spruces and poplars in a band outside the map, off the highway', () => {
    expect(groups.length).toBeGreaterThan(50);
    for (const t of trees) {
      expect(['tree-spruce', 'tree-poplar']).toContain(t.template);
      expect(t.x < 0 || t.x > 64 || t.z < 0 || t.z > 64, `tree at ${t.x}, ${t.z}`).toBe(true);
      const d = distanceOutside(64, 64, t.x, t.z);
      expect(d).toBeGreaterThan(1);
      expect(d).toBeLessThan(12);
      if (t.x < 0 || t.x > 64) expect(Math.abs(t.z - (HIGHWAY_ROW + 0.5))).toBeGreaterThan(2);
    }
  });

  it('bakes the trees into a static mesh outside the map, each with a soft shadow blob away from the sun', () => {
    const { trees: sides, shadows } = buildOutsideForest(world, state.meta.seed);
    // One mesh per side, each wholly on its side of the map (west, east, north, south).
    sides.forEach((m, side) => {
      const { min, max } = meshBounds(m);
      if (side === 0) expect(max[0]).toBeLessThan(0);
      if (side === 1) expect(min[0]).toBeGreaterThan(64);
      if (side === 2) expect(max[2]).toBeLessThan(0);
      if (side === 3) expect(min[2]).toBeGreaterThan(64);
    });
    for (const m of [...sides, shadows]) {
      for (let i = 0; i < m.positions.length / 3; i++) {
        const [x, y, z] = vertex(m, i);
        expect(x < 0 || x > 64 || z < 0 || z > 64, `vertex at ${x}, ${z}`).toBe(true);
        expect(y).toBeGreaterThan(LAND_Y);
      }
    }
    // Blobs lie flat just above the land and below the map ground, face up and are darker than the land around.
    const blobs = triangles(shadows);
    expect(blobs.length).toBe(trees.length * 18);
    const fade = hazeDistance(64, 64);
    for (const t of blobs) {
      expect(normalY(shadows, t)).toBeGreaterThan(0);
      const [x, y, z] = vertex(shadows, t.a);
      expect(y).toBeLessThan(0);
      expect(luma(colorOf(shadows, t.a))).toBeLessThan(luma(landColor(42, x, z, distanceOutside(64, 64, x, z), fade)) + 1e-9);
    }
  });

  it('is deterministic per seed', () => {
    expect(outsideTrees(world, state.meta.seed)).toEqual(groups);
    expect(outsideTrees(world, state.meta.seed + 1)).not.toEqual(groups);
  });
});
