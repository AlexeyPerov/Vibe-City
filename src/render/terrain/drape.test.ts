import { describe, expect, it } from 'vitest';
import { RoadMask } from '../../core/rules/roads.ts';
import { createWorld } from '../../core/world/world.ts';
import { buildRoadPiece, roadPieceFor } from '../chunks/road-pieces.ts';
import { drapeMesh, MeshAccumulator } from './drape.ts';
import { facetOf, TerrainSampler } from './height-sampler.ts';

/** A twisted tile (1, 1): its corners and centre do not lie in one plane. */
function twisted(): TerrainSampler {
  const world = createWorld(3, 3);
  const h = [0, 40, 10, 50, 5, 70, 20, 0, 30];
  h.forEach((v, i) => (world.elevation[i] = v));
  return new TerrainSampler(world, 0);
}

describe('drapeMesh', () => {
  const piece = buildRoadPiece(roadPieceFor(RoadMask.N | RoadMask.S));
  const localHeights = new Set<string>();
  for (let k = 1; k < piece.positions.length; k += 3) localHeights.add(piece.positions[k]!.toFixed(4));

  it('lifts a level tile by its height and leaves the mesh as it is', () => {
    const world = createWorld(3, 3);
    world.elevation.fill(32);
    const t = new TerrainSampler(world, 0);
    const out = new MeshAccumulator();
    drapeMesh(out, piece, 1, 1, 1, 1, t);
    const m = out.build();
    expect(m.indices.length).toBe(piece.indices.length);
    for (let k = 0; k < m.positions.length; k += 3) expect(m.positions[k + 1]).toBeCloseTo(piece.positions[k + 1]! + 2, 5);
  });

  it('lays every vertex on a twisted tile at its own height over the ground, cut along the creases', () => {
    const t = twisted();
    expect(t.planar[4]).toBe(0);
    const out = new MeshAccumulator();
    drapeMesh(out, piece, 1, 1, 1, 1, t);
    const m = out.build();
    expect(m.indices.length).toBeGreaterThan(piece.indices.length);
    const p = m.positions;
    for (let k = 0; k < p.length; k += 3) {
      // Upward faces (walls are cut through their middles, at heights in between).
      if (m.normals[k + 1]! < 0.5) continue;
      const over = p[k + 1]! - t.groundY(p[k]!, p[k + 2]!);
      // Every vertex keeps a height of the piece over the ground (asphalt 0, paint, sidewalks…).
      expect([...localHeights].some((h) => Math.abs(Number(h) - over) < 1e-4)).toBe(true);
    }
    // No triangle spans two facets: its centroid's facet holds all of its corners (up to the crease itself).
    for (let k = 0; k < m.indices.length; k += 3) {
      const ids = [m.indices[k]!, m.indices[k + 1]!, m.indices[k + 2]!];
      const cx = ids.reduce((s, i) => s + p[i * 3]!, 0) / 3 - 1;
      const cz = ids.reduce((s, i) => s + p[i * 3 + 2]!, 0) / 3 - 1;
      const f = facetOf(cx, cz);
      for (const i of ids) {
        const u = p[i * 3]! - 1;
        const v = p[i * 3 + 2]! - 1;
        const d = u - v;
        const e = u + v - 1;
        const ok = f === 0 ? d >= -1e-5 && e <= 1e-5 : f === 1 ? d >= -1e-5 && e >= -1e-5 : f === 2 ? d <= 1e-5 && e >= -1e-5 : d <= 1e-5 && e <= 1e-5;
        expect(ok).toBe(true);
      }
    }
  });

  it('adds a ramp on top of the ground', () => {
    const t = twisted();
    const out = new MeshAccumulator();
    drapeMesh(out, piece, 1, 1, 1, 1, t, { extra: (x) => (x - 1) * 0.5 });
    const m = out.build();
    const p = m.positions;
    for (let k = 0; k < p.length; k += 3) {
      if (m.normals[k + 1]! < 0.5) continue;
      const over = p[k + 1]! - t.groundY(p[k]!, p[k + 2]!) - (p[k]! - 1) * 0.5;
      expect([...localHeights].some((h) => Math.abs(Number(h) - over) < 1e-4)).toBe(true);
    }
  });
});
