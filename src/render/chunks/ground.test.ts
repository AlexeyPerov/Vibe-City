import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../core/state.ts';
import { meshBounds } from '../../procgen/mesh-data.ts';
import { buildGroundChunk, buildMapSkirt, grassColor } from './ground.ts';

describe('ground', () => {
  const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });

  it('builds one upward quad per tile of the chunk', () => {
    const mesh = buildGroundChunk(state, { x: 16, y: 32, w: 16, h: 16 });
    expect(mesh.positions.length / 3).toBe(256 * 4);
    expect(mesh.indices.length / 3).toBe(256 * 2);
    expect(meshBounds(mesh)).toEqual({ min: [16, 0, 32], max: [32, 0, 48] });
    for (let i = 0; i < mesh.normals.length; i += 3) {
      expect(mesh.normals[i + 1]).toBe(1);
    }
  });

  it('colours tiles deterministically with a light noise around the grass colour', () => {
    const a = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    const b = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    expect(a.colors).toEqual(b.colors);
    const seen = new Set<string>();
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const [r, g, bl] = grassColor(42, x, y);
        expect(g).toBeGreaterThan(r);
        expect(g).toBeGreaterThan(bl);
        for (const c of [r, g, bl]) expect(c).toBeGreaterThanOrEqual(0);
        seen.add([r, g, bl].map((c) => c.toFixed(3)).join());
      }
    }
    expect(seen.size).toBeGreaterThan(1000);
    expect(grassColor(42, 3, 4)).not.toEqual(grassColor(43, 3, 4));
  });

  it('wraps the map edge in an outward-facing skirt', () => {
    const skirt = buildMapSkirt(64, 32);
    const { min, max } = meshBounds(skirt);
    expect(min[0]).toBe(0);
    expect(max[0]).toBe(64);
    expect(min[2]).toBe(0);
    expect(max[2]).toBe(32);
    expect(max[1]).toBeCloseTo(0, 9);
    expect(min[1]).toBeLessThan(-0.5);
    // Every face points away from the map centre.
    for (let i = 0; i < skirt.positions.length; i += 3) {
      const out = (skirt.positions[i]! - 32) * skirt.normals[i]! + (skirt.positions[i + 2]! - 16) * skirt.normals[i + 2]!;
      expect(out).toBeGreaterThan(0);
    }
  });
});
