// MeshData (src/procgen, engine-agnostic) → Babylon geometry. The arrays already follow Babylon's
// conventions (winding, RGBA colours, D-25), so they are handed over without copying.
//
// `PackedMeshData` is the compact form for big chunk meshes (buildings, T12): normals as normalized
// int8 (x, y, z, 0) and colours as normalized uint8 RGBA, 20 bytes a vertex instead of 40. The shader
// sees the same floats (WebGL normalizes the attributes), a rebuild copies and uploads half the bytes.

import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Geometry } from '@babylonjs/core/Meshes/geometry';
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
 * Replaces the geometry of an existing mesh (chunk rebuilds). The vertex count may change. Setting
 * the positions already rebuilds the bounds (Babylon's `Geometry.setVerticesBuffer`), so no second
 * pass over them (`refreshBoundingInfo` cost ~1 ms on a dense building chunk, T12). Static meshes
 * keep a frozen identity world matrix.
 */
export function replaceGeometry(mesh: Mesh, data: MeshData): void {
  toVertexData(data).applyToMesh(mesh, false);
  if (mesh.isWorldMatrixFrozen) mesh.freezeWorldMatrix();
}

export function isEmptyMeshData(data: MeshData | PackedMeshData | null | undefined): boolean {
  return !data || data.indices.length === 0;
}

/** Compact geometry: 4 bytes of normal and 4 of colour per vertex (see the file header). */
export interface PackedMeshData {
  positions: Float32Array;
  /** x, y, z, 0 per vertex, ×127. */
  normals: Int8Array;
  /** RGBA per vertex, ×255. */
  colors: Uint8Array;
  indices: Uint32Array;
}

export function isPackedMeshData(data: MeshData | PackedMeshData): data is PackedMeshData {
  return data.colors instanceof Uint8Array;
}

/** Packs normals and colours; positions and indices are shared with `data`, not copied. */
export function packMeshData(data: MeshData): PackedMeshData {
  const count = data.positions.length / 3;
  const normals = new Int8Array(count * 4);
  const colors = new Uint8Array(count * 4);
  const n = data.normals;
  const c = data.colors;
  for (let v = 0; v < count; v++) {
    normals[v * 4] = Math.round(n[v * 3]! * 127);
    normals[v * 4 + 1] = Math.round(n[v * 3 + 1]! * 127);
    normals[v * 4 + 2] = Math.round(n[v * 3 + 2]! * 127);
  }
  for (let k = 0; k < c.length; k++) colors[k] = Math.round(Math.min(1, Math.max(0, c[k]!)) * 255);
  return { positions: data.positions, normals, colors, indices: data.indices };
}

/** Axis-aligned box that holds every vertex a mesh will ever get (world units). */
export interface MeshBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

/**
 * Gives the mesh's geometry fixed bounds, so setting positions does not scan them for the min and max
 * (Babylon's `useBoundingInfoFromGeometry`): ~1 ms per rebuild of a dense building chunk (T19).
 */
function presetBounds(mesh: Mesh, bounds: MeshBounds): void {
  const geometry = mesh.geometry ?? new Geometry(Geometry.RandomId(), mesh.getScene(), undefined, false, mesh);
  geometry.useBoundingInfoFromGeometry = true;
  const min = Vector3.FromArray(bounds.min);
  const max = Vector3.FromArray(bounds.max);
  if (geometry._boundingInfo) geometry._boundingInfo.reConstruct(min, max);
  else geometry._boundingInfo = new BoundingInfo(min, max);
}

/**
 * Swaps the colours of a packed mesh in place (one byte buffer; positions, normals and indices stay): a look
 * that changes no vertex, such as a run-down park (P3-12).
 */
export function replacePackedColors(mesh: Mesh, colors: Uint8Array): void {
  mesh.setVerticesBuffer(
    new VertexBuffer(mesh.getEngine(), colors, VertexBuffer.ColorKind, { size: 4, stride: 4, type: VertexBuffer.UNSIGNED_BYTE, normalized: true }),
  );
}

/**
 * Packed counterpart of `replaceGeometry` (also builds a fresh mesh's geometry): positions first
 * (they set the vertex count and the bounds), then the byte attributes, then the indices. With
 * `bounds` the positions are not scanned for the bounding box.
 */
export function replacePackedGeometry(mesh: Mesh, data: PackedMeshData, bounds?: MeshBounds): void {
  if (bounds) presetBounds(mesh, bounds);
  const engine = mesh.getEngine();
  mesh.setVerticesData(VertexBuffer.PositionKind, data.positions, false);
  mesh.setVerticesBuffer(
    new VertexBuffer(engine, data.normals, VertexBuffer.NormalKind, { size: 4, stride: 4, type: VertexBuffer.BYTE, normalized: true }),
  );
  mesh.setVerticesBuffer(
    new VertexBuffer(engine, data.colors, VertexBuffer.ColorKind, { size: 4, stride: 4, type: VertexBuffer.UNSIGNED_BYTE, normalized: true }),
  );
  mesh.setIndices(data.indices, data.positions.length / 3, false);
  if (mesh.isWorldMatrixFrozen) mesh.freezeWorldMatrix();
}
