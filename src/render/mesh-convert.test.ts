import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { generateBuilding, zoneKey } from '../procgen/buildings/index.ts';
import { MeshBuilder } from '../procgen/mesh-data.ts';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { isPackedMeshData, packMeshData, replaceGeometry, replacePackedGeometry, toMesh, toVertexData } from './mesh-convert.ts';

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
    for (const key of [zoneKey('C', 3, 5), zoneKey('I', 3, 1, 'active', [4, 4]), zoneKey('R', 2, 2)]) {
      const m = generateBuilding(key);
      expectBabylonAgrees(m.positions, m.indices, m.normals);
    }
  });

  it('replaces the geometry of a frozen mesh in place, bounds included', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const small = new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 1, 1, [1, 1, 1]).build();
    const big = new MeshBuilder({ ao: null }).box(2, 0, 3, 6, 4, 9, [1, 1, 1]).box(0, 0, 0, 1, 1, 1, [1, 0, 0]).build();
    const mesh = toMesh('chunk', small, scene);
    mesh.freezeWorldMatrix();
    replaceGeometry(mesh, big);
    expect(mesh.getTotalVertices()).toBe(big.positions.length / 3);
    expect(mesh.getTotalIndices()).toBe(big.indices.length);
    const box = mesh.getBoundingInfo().boundingBox;
    expect(box.maximumWorld.asArray()).toEqual([6, 4, 9]);
    expect(mesh.isWorldMatrixFrozen).toBe(true);
    replaceGeometry(mesh, small);
    expect(mesh.getBoundingInfo().boundingBox.maximumWorld.asArray()).toEqual([1, 1, 1]);
    engine.dispose();
  });

  it('takes preset bounds instead of scanning the positions, on a new mesh and on a rebuild (T19)', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const data = packMeshData(new MeshBuilder({ ao: null }).box(2, 0, 3, 6, 4, 9, [1, 1, 1]).build());
    const mesh = new Mesh('chunk', scene);
    replacePackedGeometry(mesh, data, { min: [0, 0, 0], max: [16, 6, 16] });
    mesh.freezeWorldMatrix();
    const box = (): number[][] => {
      const b = mesh.getBoundingInfo().boundingBox;
      return [b.minimumWorld.asArray(), b.maximumWorld.asArray()];
    };
    expect(box()).toEqual([[0, 0, 0], [16, 6, 16]]);
    expect(mesh.getTotalVertices()).toBe(data.positions.length / 3);
    replacePackedGeometry(mesh, data, { min: [16, 0, 0], max: [33, 6, 17] });
    expect(box()).toEqual([[16, 0, 0], [33, 6, 17]]);
    expect(mesh.subMeshes[0]!.getBoundingInfo().boundingBox.maximumWorld.asArray()).toEqual([33, 6, 17]);
    // Without bounds the positions decide, as before.
    const plain = new Mesh('plain', scene);
    replacePackedGeometry(plain, data);
    expect(plain.getBoundingInfo().boundingBox.maximumWorld.asArray()).toEqual([6, 4, 9]);
    engine.dispose();
  });

  it('packs normals and colours into bytes and uploads them as normalized attributes (T12)', () => {
    const data = new MeshBuilder({ ao: null }).box(2, 0, 3, 6, 4, 9, [1, 0.5, 0]).build();
    const packed = packMeshData(data);
    expect(isPackedMeshData(packed)).toBe(true);
    expect(isPackedMeshData(data)).toBe(false);
    expect(packed.positions).toBe(data.positions);
    expect(packed.indices).toBe(data.indices);
    const count = data.positions.length / 3;
    expect(packed.normals).toHaveLength(count * 4);
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 3; k++) expect(packed.normals[v * 4 + k]).toBe(Math.round(data.normals[v * 3 + k]! * 127) || 0);
      expect(packed.normals[v * 4 + 3]).toBe(0);
    }
    expect([...packed.colors.slice(0, 4)]).toEqual([255, 128, 0, 255]);

    const engine = new NullEngine();
    const scene = new Scene(engine);
    const mesh = new Mesh('chunk', scene);
    replacePackedGeometry(mesh, packed);
    mesh.freezeWorldMatrix();
    expect(mesh.getTotalVertices()).toBe(count);
    expect(mesh.getTotalIndices()).toBe(data.indices.length);
    const normal = mesh.getVertexBuffer(VertexBuffer.NormalKind)!;
    const color = mesh.getVertexBuffer(VertexBuffer.ColorKind)!;
    expect([normal.type, normal.getSize(), normal.normalized]).toEqual([VertexBuffer.BYTE, 4, true]);
    expect([color.type, color.getSize(), color.normalized]).toEqual([VertexBuffer.UNSIGNED_BYTE, 4, true]);
    expect(mesh.getBoundingInfo().boundingBox.maximumWorld.asArray()).toEqual([6, 4, 9]);
    const small = packMeshData(new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 1, 1, [1, 1, 1]).build());
    replacePackedGeometry(mesh, small);
    expect(mesh.getTotalVertices()).toBe(small.positions.length / 3);
    expect(mesh.getBoundingInfo().boundingBox.maximumWorld.asArray()).toEqual([1, 1, 1]);
    expect(mesh.isWorldMatrixFrozen).toBe(true);
    engine.dispose();
  });
});
