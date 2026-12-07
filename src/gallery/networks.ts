// Networks section renderer of the gallery (P4-06): the ground of the two small worlds (grass, road, zone tiles; a dark
// slab under the pipes, as the Underground view dims the surface), the power lines from the chunk layer's own builder,
// the pipes from the Underground view's, and the buildings of the wear, ruin and treatment bands.

import type { Material } from '@babylonjs/core/Materials/material';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { GameState } from '../core/state.ts';
import { RoadType, ZoneType } from '../core/types.ts';
import { generateBuilding } from '../procgen/buildings/index.ts';
import { MeshBuilder, meshBounds, triangleCount, type MeshData, type Rgb } from '../procgen/mesh-data.ts';
import { hex } from '../procgen/palette.ts';
import { buildNetworksChunk } from '../render/chunks/networks.ts';
import { toMesh } from '../render/mesh-convert.ts';
import { buildUnderground } from '../render/underground.ts';
import { NETWORK_WORLD, type NetworksLayout } from './networks-layout.ts';

const GRASS = hex(0x86b85f);
const ROAD = hex(0x5a5d62);
const ZONE = hex(0x9fd27a);
const UNDERGROUND = hex(0x2b3440);
const SIDEWALK = hex(0xc9c6bf);

export interface NetworksScene {
  meshes: Mesh[];
  buildings: number;
  triangles: number;
  height: number;
}

function flat(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, y: number, color: Rgb): void {
  b.rect({ o: [x0, y, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, color);
}

function mesh(name: string, data: MeshData, scene: Scene, material: Material, z: number): Mesh {
  const m = toMesh(name, data, scene);
  m.material = material;
  m.receiveShadows = true;
  m.position.set(0, 0, z);
  m.freezeWorldMatrix();
  return m;
}

/** Builds the section: lines and buildings cast shadows, everything receives them. */
export function buildNetworksScene(layout: NetworksLayout, scene: Scene, material: Material, shadows: ShadowGenerator): NetworksScene {
  const { w, h } = NETWORK_WORLD;
  const ground = new MeshBuilder({ ao: null });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const color = layout.lines.road[i] !== RoadType.None ? ROAD : layout.lines.zone[i] === ZoneType.R ? ZONE : GRASS;
      flat(ground, x, layout.linesZ + y, x + 1, layout.linesZ + y + 1, 0.002, color);
    }
  }
  flat(ground, 0, layout.pipesZ, w, layout.pipesZ + h, 0.002, UNDERGROUND);
  for (const b of layout.buildings) flat(ground, b.x, b.z, b.x + b.key.w, b.z + b.key.h, 0.002, SIDEWALK);
  const groundMesh = mesh('networks-ground', ground.build(), scene, material, 0);

  const lineState = { world: layout.lines, buildings: [], map: { preset: 'flat', waterLevel: 0 } } as unknown as GameState;
  const lineData = buildNetworksChunk(lineState, { x: 0, y: 0, w, h });
  const pipeState = { world: layout.pipes, buildings: layout.pipeBuildings, map: { preset: 'flat', waterLevel: 0 } } as unknown as GameState;
  const pipeData = buildUnderground(pipeState);

  const placed = new MeshBuilder({ ao: null });
  for (const { key, x, z } of layout.buildings) placed.group(() => placed.translate(x, 0, z).merge(generateBuilding(key)));
  // The pump that stands on the pipe world.
  for (const p of layout.pipeBuildings) {
    placed.group(() => placed.translate(p.x, 0, layout.pipesZ + p.y).merge(generateBuilding({ kind: p.kind as 'water_pump', level: 1, w: p.w, h: p.h, variant: 1, state: 'active' })));
  }
  const buildingData = placed.build();

  const meshes: Mesh[] = [groundMesh];
  let triangles = 0;
  let height = 0;
  for (const [name, data, z] of [
    ['networks-lines', lineData, layout.linesZ],
    ['networks-pipes', pipeData, layout.pipesZ],
    ['networks-buildings', buildingData, 0],
  ] as const) {
    if (!data || data.indices.length === 0) continue;
    const m = mesh(name, data, scene, material, z);
    if (name !== 'networks-pipes') shadows.addShadowCaster(m, false);
    meshes.push(m);
    triangles += triangleCount(data);
    height = Math.max(height, meshBounds(data).max[1]);
  }
  return { meshes, buildings: layout.buildings.length + layout.pipeBuildings.length, triangles, height };
}
