// Screen ⇄ map picking by ray/plane math (D-19): no `scene.pick`, no meshes involved.
// Pure functions over a view-projection matrix, so they are unit-testable without WebGL.
// On a map with terrain (P5-01) a ray is marched over the height field instead (`screenToSurface`):
// the first point where it dips under the ground or the water is what the pointer is on.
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

/** What picking reads of the terrain (render/terrain/height-sampler.ts `TerrainSampler`). */
export interface HeightField {
  readonly flat: boolean;
  readonly minY: number;
  readonly maxY: number;
  /** Top of the ground or the water at world (x, z). */
  surfaceY(x: number, z: number): number;
  /** What the eye sees at a tile's centre. */
  tileSurface(tx: number, tz: number): number;
}

/** A point of the surface: map coordinates and its height. */
export interface SurfacePoint extends MapPoint {
  h: number;
}

/** Horizontal step of the ray march, tiles (finer than a facet, so no hill crest is stepped over). */
const MARCH_STEP = 0.125;
const REFINE_STEPS = 24;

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

/**
 * The point of the terrain's surface under a screen position: the ray from the eye is marched down from above the
 * highest ground to below the lowest, and the first crossing refined by bisection. A flat field (or none) is the plane
 * y = 0. `null` only if the ray is parallel to the ground.
 */
export function screenToSurface(t: ViewTransform, px: number, py: number, field: HeightField | null): SurfacePoint | null {
  if (!field || field.flat) {
    const p = screenToGround(t, px, py);
    return p ? { ...p, h: 0 } : null;
  }
  const top = screenToGround(t, px, py, field.maxY + 0.01);
  const bottom = screenToGround(t, px, py, field.minY - 0.01);
  if (!top || !bottom) return null;
  const y0 = field.maxY + 0.01;
  const y1 = field.minY - 0.01;
  const at = (k: number): SurfacePoint => ({ x: top.x + (bottom.x - top.x) * k, y: top.y + (bottom.y - top.y) * k, h: y0 + (y1 - y0) * k });
  const above = (p: SurfacePoint): boolean => p.h > field.surfaceY(p.x, p.y);
  const steps = Math.max(1, Math.ceil(Math.hypot(bottom.x - top.x, bottom.y - top.y) / MARCH_STEP));
  let lo = 0;
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    if (above(at(k))) {
      lo = k;
      continue;
    }
    let hi = k;
    for (let j = 0; j < REFINE_STEPS; j++) {
      const mid = (lo + hi) / 2;
      if (above(at(mid))) lo = mid;
      else hi = mid;
    }
    const p = at(hi);
    return { x: p.x, y: p.y, h: field.surfaceY(p.x, p.y) };
  }
  const p = at(1);
  return { x: p.x, y: p.y, h: field.surfaceY(p.x, p.y) };
}

/** Screen position of a map point lifted to height `h` (world Y). */
export function groundToScreen(t: ViewTransform, x: number, y: number, h = 0): ScreenPoint {
  Vector3.TransformCoordinatesFromFloatsToRef(x, h, y, t.viewProj, ndc);
  return { x: ((ndc.x + 1) / 2) * t.width, y: ((1 - ndc.y) / 2) * t.height };
}

/** Tile under a screen position, or `null` outside a `width × height` map; on the terrain's surface if given. */
export function screenToTile(t: ViewTransform, px: number, py: number, width: number, height: number, field: HeightField | null = null): TileCoord | null {
  const p = field && !field.flat ? screenToSurface(t, px, py, field) : screenToGround(t, px, py);
  if (!p) return null;
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  return x >= 0 && y >= 0 && x < width && y < height ? { x, y } : null;
}

/**
 * Screen position of a tile's centre (CSS pixels; used by e2e tests to aim the mouse), at its surface height on
 * terrain — the ground, or the water over a water tile.
 */
export function tileToScreen(t: ViewTransform, x: number, y: number, field: HeightField | null = null): ScreenPoint {
  return groundToScreen(t, x + 0.5, y + 0.5, field && !field.flat ? field.tileSurface(x, y) : 0);
}
