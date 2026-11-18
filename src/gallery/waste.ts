// Waste section renderer of the gallery (P2-08): landfill dirt, lots and a road strip on the ground,
// the waste clusters and the buildings each merged into one mesh, turned like the game turns them.

import type { Material } from '@babylonjs/core/Materials/material';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { RoadType } from '../core/types.ts';
import { generateBuilding } from '../procgen/buildings/index.ts';
import { MeshBuilder, meshBounds, triangleCount, type MeshData, type Rgb } from '../procgen/mesh-data.ts';
import { hex, mix } from '../procgen/palette.ts';
import { LANDFILL_GROUND } from '../procgen/waste/index.ts';
import { grassColor, roadPieceMesh } from '../render/chunks/ground.ts';
import { roadPieceFor } from '../render/chunks/road-pieces.ts';
import { RoadMask } from '../core/rules/roads.ts';
import { toMesh } from '../render/mesh-convert.ts';
import type { WasteLayout } from './waste-layout.ts';

const LOT = hex(0x9fd27a);
const GROUND_SEED = 7;

export interface WasteScene {
  meshes: Mesh[];
  clusters: number;
  buildings: number;
  triangles: number;
  height: number;
}

function flat(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, y: number, color: Rgb): void {
  b.rect({ o: [x0, y, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, color);
}

function groundMesh(layout: WasteLayout, scene: Scene, material: Material): Mesh {
  const b = new MeshBuilder({ ao: null });
  for (const t of layout.tiles) {
    const grass = grassColor(GROUND_SEED, Math.round(t.x), Math.round(t.z));
    if (t.kind === 'landfill') {
      flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, LANDFILL_GROUND.berm);
      flat(b, t.x + 0.08, t.z + 0.08, t.x + 0.92, t.z + 0.92, 0.003, LANDFILL_GROUND.pit);
    } else if (t.kind === 'road') {
      const piece = roadPieceMesh(RoadType.Road, roadPieceFor(RoadMask.E | RoadMask.W));
      b.group(() => b.translate(t.x, 0, t.z).merge(piece));
    } else if (t.kind === 'lot') flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, mix(grass, LOT, 0.45));
    else flat(b, t.x, t.z, t.x + 1, t.z + 1, 0.002, grass);
  }
  const mesh = toMesh('waste-ground', b.build(), scene);
  mesh.material = material;
  mesh.receiveShadows = true;
  mesh.freezeWorldMatrix();
  return mesh;
}

function placed(name: string, items: readonly { mesh: MeshData; x: number; z: number; w: number; h: number; turns: number }[], scene: Scene, material: Material): { mesh: Mesh; data: MeshData } {
  const b = new MeshBuilder({ ao: null });
  for (const { mesh, x, z, w, h, turns } of items) {
    b.group(() => {
      b.translate(x + w / 2, 0, z + h / 2).rotateY(turns).translate(-w / 2, 0, -h / 2);
      b.merge(mesh);
    });
  }
  const data = b.build();
  const mesh = toMesh(name, data, scene);
  mesh.material = material;
  mesh.receiveShadows = true;
  mesh.freezeWorldMatrix();
  return { mesh, data };
}

/** Builds the section: clusters and buildings cast shadows, everything receives them. */
export function buildWasteScene(layout: WasteLayout, scene: Scene, material: Material, shadows: ShadowGenerator): WasteScene {
  const clusters = placed('waste-parts', layout.parts.map((p) => ({ ...p, w: p.size, h: p.size })), scene, material);
  const buildings = placed(
    'waste-buildings',
    layout.buildings.map(({ key, x, z }) => ({ mesh: generateBuilding(key), x, z, w: key.w, h: key.h, turns: 0 })),
    scene,
    material,
  );
  shadows.addShadowCaster(clusters.mesh, false);
  shadows.addShadowCaster(buildings.mesh, false);
  return {
    meshes: [groundMesh(layout, scene, material), clusters.mesh, buildings.mesh],
    clusters: layout.parts.length,
    buildings: layout.buildings.length,
    triangles: triangleCount(clusters.data) + triangleCount(buildings.data),
    height: Math.max(meshBounds(clusters.data).max[1], meshBounds(buildings.data).max[1]),
  };
}
