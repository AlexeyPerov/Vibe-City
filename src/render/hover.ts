// Tile highlight under the cursor: one reusable outline mesh. Moving it or resizing the frame only
// rewrites 16 vertex positions; nothing is recreated.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { TileRect } from '../core/types.ts';
import { overlayMaterial } from './materials.ts';
import { piecesOver, sceneTerrainOf } from './terrain/helper-quads.ts';

/** Just above the ground; the material's depth offset does the rest. */
const HOVER_Y = 0.02;
/** Frame width in screen pixels, clamped to a sane share of a tile. */
const FRAME_PX = 3;
const MIN_FRAME = 0.035;
const MAX_FRAME = 0.14;

export class HoverHighlight {
  readonly mesh: Mesh;
  readonly #scene: Scene;
  #positions: Float32Array<ArrayBuffer> = new Float32Array(16 * 3);
  #rect: TileRect | null = null;
  #frame = 0.06;

  constructor(scene: Scene) {
    this.#scene = scene;
    const mesh = new Mesh('hover', scene);
    const vd = new VertexData();
    vd.positions = this.#positions;
    vd.normals = new Float32Array(16 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0));
    // Four quads (a, b, c, d) wound like D-25: front face up.
    vd.indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15]);
    vd.applyToMesh(mesh, true);
    mesh.material = overlayMaterial(scene, 'hover', new Color3(1, 0.97, 0.86), 0.92);
    mesh.isPickable = false;
    mesh.setEnabled(false);
    this.mesh = mesh;
  }

  get rect(): TileRect | null {
    return this.#rect;
  }

  /** Outlines a tile or a footprint (`w × h` tiles from `x, y`). */
  show(rect: TileRect): void {
    const same = this.#rect && this.#rect.x === rect.x && this.#rect.y === rect.y && this.#rect.w === rect.w && this.#rect.h === rect.h;
    this.#rect = { ...rect };
    if (!same) this.#update();
    this.mesh.setEnabled(true);
  }

  hide(): void {
    this.#rect = null;
    this.mesh.setEnabled(false);
  }

  /** Keeps the frame about `FRAME_PX` wide on screen; call when the zoom changes. */
  setWorldPerPixel(worldPerPixel: number): void {
    const frame = Math.min(MAX_FRAME, Math.max(MIN_FRAME, worldPerPixel * FRAME_PX));
    if (Math.abs(frame - this.#frame) < 1e-4) return;
    this.#frame = frame;
    if (this.#rect) this.#update();
  }

  dispose(): void {
    this.mesh.dispose();
  }

  #update(): void {
    const r = this.#rect;
    if (!r) return;
    const t = Math.min(this.#frame, r.w / 4, r.h / 4);
    const x0 = r.x;
    const z0 = r.y;
    const x1 = r.x + r.w;
    const z1 = r.y + r.h;
    const quads: [number, number, number, number][] = [
      [x0, z0, x1, z0 + t], // near edge
      [x0, z1 - t, x1, z1], // far edge
      [x0, z0 + t, x0 + t, z1 - t], // left edge
      [x1 - t, z0 + t, x1, z1 - t], // right edge
    ];
    const terrain = sceneTerrainOf(this.#scene);
    if (terrain) {
      // On terrain (P5-01): each edge cut at the tile borders, every piece over the ground under it.
      const corners: number[] = [];
      for (const [ax, az, bx, bz] of quads) {
        for (const { x0, z0, x1, z1, h } of piecesOver(terrain, ax, az, bx, bz)) {
          corners.push(x0, h[0] + HOVER_Y, z0, x1, h[1] + HOVER_Y, z0, x1, h[2] + HOVER_Y, z1, x0, h[3] + HOVER_Y, z1);
        }
      }
      this.#setQuads(new Float32Array(corners));
      return;
    }
    if (this.#positions.length !== 16 * 3) this.#setQuads(new Float32Array(16 * 3));
    const p = this.#positions;
    quads.forEach(([ax, az, bx, bz], q) => {
      const corners = [ax, az, bx, az, bx, bz, ax, bz];
      for (let k = 0; k < 4; k++) {
        const o = (q * 4 + k) * 3;
        p[o] = corners[k * 2]!;
        p[o + 1] = HOVER_Y;
        p[o + 2] = corners[k * 2 + 1]!;
      }
    });
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, p, false, false);
    this.mesh.refreshBoundingInfo();
  }

  /** Replaces the geometry with the quads of `positions` (4 corners each, upward winding). */
  #setQuads(positions: Float32Array<ArrayBuffer>): void {
    const n = positions.length / 12;
    if (positions.length === this.#positions.length) {
      this.#positions = positions;
      this.mesh.updateVerticesData(VertexBuffer.PositionKind, positions, false, false);
      this.mesh.refreshBoundingInfo();
      return;
    }
    this.#positions = positions;
    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = new Float32Array(positions.length).map((_, i) => (i % 3 === 1 ? 1 : 0));
    const indices = new Uint32Array(n * 6);
    for (let q = 0; q < n; q++) indices.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
    vd.indices = indices;
    vd.applyToMesh(this.mesh, true);
    this.mesh.refreshBoundingInfo();
  }
}
