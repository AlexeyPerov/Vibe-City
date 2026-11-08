import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { describe, expect, it } from 'vitest';
import { generateBuilding, zoneKey } from '../procgen/buildings/index.ts';
import { MeshBuilder } from '../procgen/mesh-data.ts';
import { toVertexData } from './mesh-convert.ts';

/** Babylon's own flat normals for our winding must match the normals we ship. */
function expectBabylonAgrees(positions: Float32Array, indices: Uint32Array, normals: Float32Array): void {
  const computed: number[] = [];
  VertexData.ComputeNormals(positions, indices, computed);
  for (let i = 0; i < normals.length; i += 3) {
    const dot = normals[i]! * computed[i]! + normals[i + 1]! * computed[i + 1]! + normals[i + 2]! * computed[i + 2]!;
    expect(dot).toBeGreaterThan(0.99);
  }
}

describe('mesh-convert', () => {
  it('keeps the arrays as they are', () => {
    const data = generateBuilding(zoneKey('R', 1, 3));
    const vd = toVertexData(data);
    expect(vd.positions).toBe(data.positions);
    expect(vd.colors).toBe(data.colors);
    expect(vd.indices).toBe(data.indices);
  });

  it('uses the winding Babylon expects (front faces point along our normals)', () => {
    const b = new MeshBuilder({ ao: null });
    b.box(0, 0, 0, 1, 1, 1, [1, 1, 1], { bottom: true });
    b.prism(0, 0, 1, 1, 1, 0.5, [1, 0, 0], 'z');
    b.hipRoof(2, 0, 4, 1, 0, 0.5, [1, 0, 0]);
    b.cylinder(5, 5, 0.5, 0, 1, 7, [0, 1, 0], { topRadius: 0.3 });
    b.cone(7, 7, 0.5, 0, 1, 6, [0, 0, 1]);
    const m = b.build();
    expectBabylonAgrees(m.positions, m.indices, m.normals);
  });

  it('agrees on whole buildings too', () => {
    // Shared vertices would average normals, ours are per face: compare face by face.
    for (const key of [zoneKey('C', 3, 5), zoneKey('I', 'large', 1), zoneKey('R', 2, 2)]) {
      const m = generateBuilding(key);
      expectBabylonAgrees(m.positions, m.indices, m.normals);
    }
  });
});
