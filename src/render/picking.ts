// Screen ⇄ map picking by ray/plane math (D-19): no `scene.pick`, no meshes involved.
// Pure functions over a view-projection matrix, so they are unit-testable without WebGL.
//
// Coordinates: "map" points are continuous tile coordinates — x east, y south — which are world
// X and Z (1 tile = 1 world unit, ARCHITECTURE §3.1). Screen points are CSS pixels from the
// canvas' top-left corner.

import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TileCoord } from '../core/types.ts';

export interface MapPoint {
  x: number;
  y: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Everything picking needs about the current view. */
export interface ViewTransform {
  /** view × projection (Babylon row-vector order). */
  readonly viewProj: Matrix;
  readonly invViewProj: Matrix;
  /** Viewport size in CSS pixels. */
  readonly width: number;
  readonly height: number;
}

export function createViewTransform(view: Matrix, projection: Matrix, width: number, height: number): ViewTransform {
  const viewProj = view.multiply(projection);
  return { viewProj, invViewProj: Matrix.Invert(viewProj), width: Math.max(1, width), height: Math.max(1, height) };
}

const near = new Vector3();
const far = new Vector3();
const ndc = new Vector3();

/** Map point of the horizontal plane y = `planeY` under a screen position; `null` if the ray is parallel to it. */
export function screenToGround(t: ViewTransform, px: number, py: number, planeY = 0): MapPoint | null {
  const nx = (2 * px) / t.width - 1;
  const ny = 1 - (2 * py) / t.height;
  // Any two depths give the same line; for the ortho camera both points are exact.
  Vector3.TransformCoordinatesFromFloatsToRef(nx, ny, 0, t.invViewProj, near);
  Vector3.TransformCoordinatesFromFloatsToRef(nx, ny, 1, t.invViewProj, far);
  const dy = far.y - near.y;
  if (Math.abs(dy) < 1e-9) return null;
  const k = (planeY - near.y) / dy;
  return { x: near.x + (far.x - near.x) * k, y: near.z + (far.z - near.z) * k };
}

/** Screen position of a map point lifted to height `h` (world Y). */
export function groundToScreen(t: ViewTransform, x: number, y: number, h = 0): ScreenPoint {
  Vector3.TransformCoordinatesFromFloatsToRef(x, h, y, t.viewProj, ndc);
  return { x: ((ndc.x + 1) / 2) * t.width, y: ((1 - ndc.y) / 2) * t.height };
}

/** Tile under a screen position, or `null` outside a `width × height` map. */
export function screenToTile(t: ViewTransform, px: number, py: number, width: number, height: number): TileCoord | null {
  const p = screenToGround(t, px, py);
  if (!p) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  return x >= 0 && y >= 0 && x < width && y < height ? { x, y } : null;
}

/** Screen position of a tile's centre (CSS pixels; used by e2e tests to aim the mouse). */
export function tileToScreen(t: ViewTransform, x: number, y: number): ScreenPoint {
  return groundToScreen(t, x + 0.5, y + 0.5);
}
