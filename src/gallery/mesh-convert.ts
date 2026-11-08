// MeshData → Babylon mesh. LOCAL COPY until T02 adds src/render/mesh-convert.ts.

import type { Scene } from '@babylonjs/core/scene';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { MeshData } from '../procgen/mesh-data.ts';

export function toVertexData(data: MeshData): VertexData {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.colors = data.colors;
  vd.indices = data.indices;
  return vd;
}

export function toMesh(name: string, data: MeshData, scene: Scene): Mesh {
  const mesh = new Mesh(name, scene);
  toVertexData(data).applyToMesh(mesh, false);
  return mesh;
}
