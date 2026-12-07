import { describe, expect, it } from 'vitest';
import { createWorld, type World } from '../../core/world/world.ts';
import { facetOf, footprintBase, TerrainSampler, terrainOf } from './height-sampler.ts';

/** A world with heights (metres) from `h(x, y)`. */
function worldOf(size: number, h: (x: number, y: number) => number): World {
  const world = createWorld(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) world.elevation[y * size + x] = h(x, y);
  return world;
}

describe('TerrainSampler', () => {
  it('is the plane y = 0 on a flat map', () => {
    const t = new TerrainSampler(createWorld(8, 8), 0);
    expect(t.flat).toBe(true);
    expect(t.hasWater).toBe(false);
    expect(t.minY).toBe(0);
    expect(t.maxY).toBe(0);
    for (const [x, z] of [[0, 0], [3.3, 4.7], [8, 8], [-5, 20]] as const) expect(t.groundY(x, z)).toBe(0);
    expect(t.isLevel(3, 3)).toBe(true);
    expect(t.footprintTop({ x: 1, y: 1, w: 3, h: 2 })).toBe(0);
  });

  it('puts tile centres at their own height and corners at the mean of the tiles around them', () => {
    const t = new TerrainSampler(worldOf(4, (x, y) => (x === 1 && y === 1 ? 32 : 16)), 0);
    expect(t.flat).toBe(false);
    expect(t.groundY(1.5, 1.5)).toBeCloseTo(2, 6); // 32 m / 16
    expect(t.groundY(0.5, 0.5)).toBeCloseTo(1, 6);
    expect(t.corner(1, 1)).toBeCloseTo((32 + 16 * 3) / 4 / 16, 6);
    expect(t.corner(0, 0)).toBeCloseTo(1, 6);
    expect(t.maxY).toBeCloseTo(2, 6);
  });

  it('is continuous across facets and tile borders', () => {
    const t = new TerrainSampler(worldOf(6, (x, y) => (x * 7 + y * 13 + ((x * y) % 5) * 9) % 60), 0);
    for (let i = 0; i < 400; i++) {
      const x = 0.2 + (i % 20) * 0.27;
      const z = 0.3 + Math.floor(i / 20) * 0.26;
      const e = 1e-5;
      expect(Math.abs(t.groundY(x + e, z) - t.groundY(x - e, z))).toBeLessThan(1e-3);
      expect(Math.abs(t.groundY(x, z + e) - t.groundY(x, z - e))).toBeLessThan(1e-3);
    }
  });

  it('keeps land at or over the water and dips water tiles under it; shore corners lie at the level', () => {
    // A lake of one tile in the middle (bed 5 m) under a water level of 20 m, land at 24 m.
    const t = new TerrainSampler(worldOf(5, (x, y) => (x === 2 && y === 2 ? 5 : 24)), 20);
    expect(t.hasWater).toBe(true);
    expect(t.waterY).toBeCloseTo(20 / 16, 6);
    expect(t.isWater(2, 2)).toBe(true);
    expect(t.corner(2, 2)).toBeCloseTo(t.waterY, 6);
    expect(t.groundY(2.5, 2.5)).toBeCloseTo(5 / 16, 6);
    expect(t.surfaceY(2.5, 2.5)).toBeCloseTo(t.waterY, 6);
    for (let i = 0; i <= 50; i++) {
      for (let j = 0; j <= 50; j++) {
        const x = i / 10;
        const z = j / 10;
        if (Math.floor(x) === 2 && Math.floor(z) === 2) continue;
        if (x >= 2 && x <= 3 && z >= 2 && z <= 3) continue;
        expect(t.groundY(x, z)).toBeGreaterThanOrEqual(t.waterY - 1e-6);
      }
    }
  });

  it('gives a footprint its highest ground (never below the water) and its lowest', () => {
    const t = new TerrainSampler(worldOf(6, (x) => x * 16), 0);
    const r = t.footprintRange({ x: 1, y: 1, w: 2, h: 2 });
    expect(r.min).toBeCloseTo(t.corner(1, 1), 6);
    expect(r.max).toBeCloseTo(t.corner(3, 1), 6);
    expect(t.footprintTop({ x: 1, y: 1, w: 2, h: 2 })).toBeCloseTo(r.max, 6);
    expect(footprintBase({ world: createWorld(4, 4), map: { waterLevel: 0 } }, { x: 0, y: 0, w: 2, h: 2 })).toBe(0);
  });

  it('tilts its normals with the slope', () => {
    const t = new TerrainSampler(worldOf(8, (x) => x * 16), 0);
    const n = t.normalAt(4.5, 4.5);
    expect(n[0]).toBeLessThan(-0.5); // rises to +X: the normal leans to −X
    expect(Math.abs(n[2])).toBeLessThan(1e-6);
    expect(Math.hypot(...n)).toBeCloseTo(1, 6);
  });

  it('builds once per world and picks the facet nearest an edge', () => {
    const view = { world: worldOf(4, () => 10), map: { waterLevel: 0 } };
    expect(terrainOf(view)).toBe(terrainOf(view));
    expect(facetOf(0.5, 0.1)).toBe(0);
    expect(facetOf(0.9, 0.5)).toBe(1);
    expect(facetOf(0.5, 0.9)).toBe(2);
    expect(facetOf(0.1, 0.5)).toBe(3);
  });
});
