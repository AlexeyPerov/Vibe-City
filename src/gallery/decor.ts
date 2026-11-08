// Decor section renderer of the gallery: ground tiles, the game's road pieces (T11), the street's
// buildings merged into one mesh, and one thin-instanced host mesh per decor template — the way the
// game will draw decor (D-17), so matrices and shadows get checked here.

import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Material } from '@babylonjs/core/Materials/material';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import type { Scene } from '@babylonjs/core/scene';
import { RoadType } from '../core/types.ts';
import { generateBuilding } from '../procgen/buildings/index.ts';
import { DECOR_TEMPLATES, decorMatrix, type DecorId, type DecorInstance } from '../procgen/decor/index.ts';
import { MeshBuilder, meshBounds, triangleCount, type Rgb } from '../procgen/mesh-data.ts';
import { hex, mix } from '../procgen/palette.ts';
import { grassColor, roadPieceMesh } from '../render/chunks/ground.ts';
import { roadPieceFor } from '../render/chunks/road-pieces.ts';
import { toMesh } from '../render/mesh-convert.ts';
import type { DecorLayout, DecorTile } from './decor-layout.ts';

const SIDEWALK = hex(0xc9c6bf);
const LAWN = hex(0x86b85f);
const TINT: Record<string, Rgb> = { R: hex(0x9fd27a), C: hex(0x8fc3dc), I: hex(0xd9bd78) };
const GROUND_SEED = 7;

export interface DecorScene {
  meshes: Mesh[];
  buildings: number;
  instances: number;
  triangles: number;
  /** Tallest point of the section (camera fit). */
  height: number;
}

function flat(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, y: number, color: Rgb): void {
  b.rect({ o: [x0, y, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, color);
}

/** Road tile: the piece the game draws for its mask (lamps stand on its sidewalks). */
function road(b: MeshBuilder, t: DecorTile): void {
  const piece = roadPieceMesh(RoadType.Road, roadPieceFor(t.mask));
  b.group(() => b.translate(t.x, 0, t.z).merge(piece));
}

function groundMesh(layout: DecorLayout, scene: Scene, material: Material): Mesh {
  const b = new MeshBuilder({ ao: null });
  for (const t of layout.tiles) {
    const grass = grassColor(GROUND_SEED, Math.round(t.x), Math.round(t.z));
    if (t.kind === 'road') road(b, t);
    else if (t.kind === 'showcase') {
      flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, SIDEWALK);
      flat(b, t.x + 0.05, t.z + 0.05, t.x + 0.95, t.z + 0.95, 0.004, LAWN);
    } else if (t.kind === 'lot') {
      flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, mix(grass, TINT[t.zone ?? 'R']!, 0.55));
    } else flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, grass);
  }
  const mesh = toMesh('decor-ground', b.build(), scene);
  mesh.material = material;
  mesh.receiveShadows = true;
  mesh.freezeWorldMatrix();
  return mesh;
}

/** The street's buildings turned to their roads and merged, like a chunk mesh in the game. */
function buildingsMesh(layout: DecorLayout, scene: Scene, material: Material): { mesh: Mesh; triangles: number; height: number } {
  const b = new MeshBuilder({ ao: null });
  for (const { key, x, z, turns } of layout.buildings) {
    b.group(() => {
      b.translate(x + key.w / 2, 0, z + key.h / 2).rotateY(turns).translate(-key.w / 2, 0, -key.h / 2);
      b.merge(generateBuilding(key));
    });
  }
  const data = b.build();
  const mesh = toMesh('decor-buildings', data, scene);
  mesh.material = material;
  mesh.receiveShadows = true;
  mesh.freezeWorldMatrix();
  return { mesh, triangles: triangleCount(data), height: meshBounds(data).max[1] };
}

/** Builds the section: buildings and decor cast shadows, everything receives them. */
export function buildDecorScene(layout: DecorLayout, scene: Scene, material: Material, shadows: ShadowGenerator): DecorScene {
  const meshes: Mesh[] = [groundMesh(layout, scene, material)];
  const street = buildingsMesh(layout, scene, material);
  meshes.push(street.mesh);
  shadows.addShadowCaster(street.mesh, false);
  let triangles = street.triangles;
  let height = street.height;

  const byTemplate = new Map<DecorId, DecorInstance[]>();
  for (const inst of layout.instances) {
    const list = byTemplate.get(inst.template) ?? [];
    list.push(inst);
    byTemplate.set(inst.template, list);
  }
  for (const t of DECOR_TEMPLATES) {
    const list = byTemplate.get(t.id);
    if (!list) continue;
    const host = toMesh(`decor-${t.id}`, t.meshData, scene);
    host.material = material;
    host.receiveShadows = true;
    host.isPickable = false;
    const matrices = new Float32Array(16 * list.length);
    list.forEach((inst, i) => decorMatrix(inst, matrices, i * 16));
    // Static buffer; the bounding box is synced to all instances, so culling stays correct.
    host.thinInstanceSetBuffer('matrix', matrices, 16, true);
    host.freezeWorldMatrix();
    shadows.addShadowCaster(host, false);
    meshes.push(host);
    triangles += triangleCount(t.meshData) * list.length;
    for (const inst of list) height = Math.max(height, t.height * inst.scaleY);
  }
  return { meshes, buildings: layout.buildings.length, instances: layout.instances.length, triangles, height };
}
