// States section renderer of the gallery (P3-12): lots under the buildings, the buildings merged into one
// mesh, a billboard per marker pin or dark badge (the shapes of the game's markers, at a fixed world size)
// and the smoke of the working plants in the plumes of the game (vfx.ts), animated every frame.

import { Constants } from '@babylonjs/core/Engines/constants';
import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { generateBuilding } from '../procgen/buildings/index.ts';
import { MeshBuilder, meshBounds, triangleCount } from '../procgen/mesh-data.ts';
import { hex } from '../procgen/palette.ts';
import { DiscBatch } from '../render/discs.ts';
import { BADGE_HEIGHT, darkBadgeMesh, MARKER_HEIGHT, markerMesh } from '../render/marker-shapes.ts';
import { toMesh } from '../render/mesh-convert.ts';
import { stackDiscs, STACK_PUFFS } from '../render/vfx.ts';
import type { StatesLayout } from './states-layout.ts';

const GRASS = hex(0x86b85f);
const LOT = hex(0xb8b6ae);
/** World height of a marker pin and of the dark badge in the gallery (the game keeps them a pixel size). */
const PIN = 0.62;
const BADGE = 0.34;
const GAP = 0.12;

export interface StatesScene {
  meshes: Mesh[];
  buildings: number;
  triangles: number;
  height: number;
  /** Moves the smoke on (call every frame). */
  update(now: number): void;
  dispose(): void;
}

function signMaterial(scene: Scene): StandardMaterial {
  const m = new StandardMaterial('states-signs', scene);
  m.disableLighting = true;
  m.emissiveColor = Color3.White();
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.backFaceCulling = false;
  m.transparencyMode = Material.MATERIAL_ALPHABLEND;
  m.disableDepthWrite = true;
  m.depthFunction = Constants.ALWAYS;
  return m;
}

/** Builds the section: buildings cast shadows, lots and buildings receive them; signs and smoke draw over. */
export function buildStatesScene(layout: StatesLayout, scene: Scene, material: Material, shadows: ShadowGenerator): StatesScene {
  const ground = new MeshBuilder({ ao: null });
  const city = new MeshBuilder({ ao: null });
  const heights: number[] = [];
  for (const { key, x, z } of layout.buildings) {
    const data = generateBuilding(key);
    heights.push(meshBounds(data).max[1]);
    ground.rect({ o: [x - 0.15, 0.001, z - 0.15], u: [key.w + 0.3, 0, 0], v: [0, 0, key.h + 0.3] }, GRASS);
    ground.rect({ o: [x, 0.002, z], u: [key.w, 0, 0], v: [0, 0, key.h] }, LOT);
    city.group(() => {
      city.translate(x, 0, z);
      city.merge(data);
    });
  }
  const groundMesh = toMesh('states-ground', ground.build(), scene);
  groundMesh.material = material;
  groundMesh.receiveShadows = true;
  groundMesh.freezeWorldMatrix();
  const data = city.build();
  const buildings = toMesh('states-buildings', data, scene);
  buildings.material = material;
  buildings.receiveShadows = true;
  buildings.freezeWorldMatrix();
  shadows.addShadowCaster(buildings, false);

  const signs = signMaterial(scene);
  const meshes: Mesh[] = [groundMesh, buildings];
  for (const { sign, building } of layout.signs) {
    const b = layout.buildings[building]!;
    const dark = sign === 'dark';
    const mesh = toMesh(`states-${sign}-${building}`, dark ? darkBadgeMesh() : markerMesh(sign), scene);
    const size = dark ? BADGE / BADGE_HEIGHT : PIN / MARKER_HEIGHT;
    mesh.scaling.setAll(size);
    // Over the building's body like in the game (markers stand on at most 1.5 of a tower).
    mesh.position.set(b.x + b.key.w / 2, Math.min(heights[building]!, 1.5) + GAP, b.z + b.key.h / 2);
    mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
    mesh.material = signs;
    mesh.isPickable = false;
    mesh.alphaIndex = 10;
    meshes.push(mesh);
  }

  const smoke = new DiscBatch(scene, 'states-smoke', Math.max(1, layout.stacks.length * STACK_PUFFS));
  return {
    meshes,
    buildings: layout.buildings.length,
    triangles: triangleCount(data),
    height: Math.max(0, ...heights),
    update(now: number) {
      let n = 0;
      for (const s of layout.stacks) {
        for (const d of stackDiscs({ id: s.id, x: s.x, y: s.y, z: s.z, kind: s.kind }, now)) smoke.write(n++, d.x, d.y, d.z, d.radius, d.r, d.g, d.b, d.a);
      }
      smoke.commit(n);
    },
    dispose() {
      smoke.dispose();
      signs.dispose();
    },
  };
}
