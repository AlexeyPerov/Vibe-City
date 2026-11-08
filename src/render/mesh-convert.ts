// MeshData (src/procgen, engine-agnostic) → Babylon geometry. The arrays already follow Babylon's
// conventions (winding, RGBA colours, D-25), so they are handed over without copying.

import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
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

/**
 * Replaces the geometry of an existing mesh (chunk rebuilds) and re-syncs its bounds.
 * The vertex count may change. Static meshes keep a frozen identity world matrix.
 */
export function replaceGeometry(mesh: Mesh, data: MeshData): void {
  toVertexData(data).applyToMesh(mesh, false);
  mesh.refreshBoundingInfo();
  if (mesh.isWorldMatrixFrozen) mesh.freezeWorldMatrix();
}

export function isEmptyMeshData(data: MeshData | null | undefined): boolean {
  return !data || data.indices.length === 0;
}
