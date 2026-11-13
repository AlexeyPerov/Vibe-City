// Camera-facing soft discs drawn as thin instances of one host mesh with a per-instance colour: the
// puffs of growth effects (T12), fire and smoke (P2-08). The camera never turns (D-26), so a disc in
// the plane of screen right / screen up always faces it; buffers are made once for `capacity` discs.

import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { MeshData } from '../procgen/mesh-data.ts';
import { ISO_BETA } from './camera.ts';
import { toMesh } from './mesh-convert.ts';

/** World directions of screen right, screen up and towards the camera (unit vectors). */
export const SCREEN_RIGHT = [Math.SQRT1_2, 0, Math.SQRT1_2] as const;
export const SCREEN_UP = [-Math.cos(ISO_BETA) * Math.SQRT1_2, Math.sin(ISO_BETA), Math.cos(ISO_BETA) * Math.SQRT1_2] as const;
export const TOWARDS_CAMERA = [Math.sin(ISO_BETA) * Math.SQRT1_2, Math.cos(ISO_BETA), -Math.sin(ISO_BETA) * Math.SQRT1_2] as const;

/** A soft hexagonal disc of radius 1 in the XY plane: light centre, darker rim. */
function discMesh(): MeshData {
  const sides = 6;
  const positions = [0, 0, 0];
  const colors = [1, 1, 1, 1];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    positions.push(Math.cos(a), Math.sin(a), 0);
    colors.push(0.78, 0.78, 0.78, 1);
  }
  const indices: number[] = [];
  for (let k = 0; k < sides; k++) indices.push(0, 1 + ((k + 1) % sides), 1 + k);
  const normals = positions.map((_, i) => (i % 3 === 2 ? -1 : 0));
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
  };
}

/** Writes a billboard matrix (screen axes scaled by `sx`, `sy`) translated to (x, y, z) into m[o..o+15]. */
export function billboardMatrix(m: Float32Array, o: number, x: number, y: number, z: number, sx: number, sy = sx): void {
  m[o] = SCREEN_RIGHT[0] * sx;
  m[o + 1] = SCREEN_RIGHT[1] * sx;
  m[o + 2] = SCREEN_RIGHT[2] * sx;
  m[o + 3] = 0;
  m[o + 4] = SCREEN_UP[0] * sy;
  m[o + 5] = SCREEN_UP[1] * sy;
  m[o + 6] = SCREEN_UP[2] * sy;
  m[o + 7] = 0;
  m[o + 8] = TOWARDS_CAMERA[0] * sx;
  m[o + 9] = TOWARDS_CAMERA[1] * sx;
  m[o + 10] = TOWARDS_CAMERA[2] * sx;
  m[o + 11] = 0;
  m[o + 12] = x;
  m[o + 13] = y;
  m[o + 14] = z;
  m[o + 15] = 1;
}

export class DiscBatch {
  readonly host: Mesh;
  readonly capacity: number;
  readonly #matrices: Float32Array;
  readonly #colors: Float32Array;

  constructor(scene: Scene, name: string, capacity: number) {
    this.capacity = capacity;
    this.#matrices = new Float32Array(capacity * 16);
    this.#colors = new Float32Array(capacity * 4);
    const material = new StandardMaterial(name, scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.diffuseColor = Color3.Black();
    material.specularColor = Color3.Black();
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.transparencyMode = Material.MATERIAL_ALPHABLEND;
    const host = toMesh(name, discMesh(), scene);
    host.material = material;
    host.isPickable = false;
    host.alwaysSelectAsActiveMesh = true;
    host.doNotSyncBoundingInfo = true;
    host.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    host.thinInstanceSetBuffer('color', this.#colors, 4, false);
    // One (degenerate) instance while the host is off, so the shader is compiled now, with the
    // thin-instance defines it is drawn with, and not in the frame of the first puff (~4 ms, T19).
    host.thinInstanceCount = 1;
    host.freezeWorldMatrix();
    host.setEnabled(false);
    material.forceCompilation(host, undefined, { useInstances: true });
    this.host = host;
  }

  /** Disc `slot` at (x, y, z) with `radius` and straight RGBA. */
  write(slot: number, x: number, y: number, z: number, radius: number, r: number, g: number, b: number, a: number): void {
    billboardMatrix(this.#matrices, slot * 16, x, y, z, radius);
    const c = this.#colors;
    const o = slot * 4;
    c[o] = r;
    c[o + 1] = g;
    c[o + 2] = b;
    c[o + 3] = a;
  }

  /** Shows the first `count` discs written (none hides the host). */
  commit(count: number): void {
    if (count <= 0) {
      if (this.host.isEnabled()) this.host.setEnabled(false);
      return;
    }
    this.host.thinInstanceCount = Math.min(count, this.capacity);
    this.host.thinInstanceBufferUpdated('matrix');
    this.host.thinInstanceBufferUpdated('color');
    if (!this.host.isEnabled()) this.host.setEnabled(true);
  }

  dispose(): void {
    this.host.material?.dispose();
    this.host.dispose(false, false);
  }
}
