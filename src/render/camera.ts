// Fixed isometric orthographic camera (ARCHITECTURE §7, GAME_DESIGN §12). Babylon's own camera
// inputs are off: src/game/input.ts drives pan and zoom through this API.
//
// Orientation: alpha = -π/4, beta = π/3 (60° from vertical) gives exact 2:1 tile diamonds.
// Screen right is world +X+Z; tile (0, 0) is the left corner of the map, (W-1, H-1) the right
// one, (0, H-1) the top and (W-1, 0) the bottom corner.
//
// Terrain (P5-01): the target sits on the surface under the screen centre. The camera is orthographic, so sliding the
// target along the view line changes nothing on screen: after every move the target is re-seated on the surface the
// centre ray meets first (`#seat`), and only a target that left the map is pulled back (which does move the view).
// Zooming keeps the surface point under the cursor in place; panning moves the picture as before (in an ortho view a
// drag moves every height alike).

import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { createViewTransform, screenToGround, screenToSurface, type HeightField, type MapPoint, type ViewTransform } from './picking.ts';

export const ISO_ALPHA = -Math.PI / 4;
export const ISO_BETA = Math.PI / 3;
/** Screen height of one tile diamond in world units: √2·cos β (0.707 for 2:1 iso). */
export const TILE_SCREEN_HEIGHT = Math.SQRT2 * Math.cos(ISO_BETA);
/** Zoom limits in tiles across the screen height; the far limit grows if the map would not fit. */
export const MIN_ZOOM_TILES = 6;
export const MAX_ZOOM_TILES = 80;

export interface ViewportSize {
  /** CSS pixels. */
  width: number;
  height: number;
}

export interface ViewBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// Camera axes on the ground: screen right r = (1, 0, 1)/√2, screen up u = (-cos β/√2, sin β, cos β/√2).
const UP_X = -Math.cos(ISO_BETA) / Math.SQRT2;
const UP_Y = Math.sin(ISO_BETA);
const UP_Z = Math.cos(ISO_BETA) / Math.SQRT2;
/** Room left above the map's top corner for tall buildings when the whole map is framed. */
const FIT_HEADROOM = 1.5;
const FIT_MARGIN = 1.05;

export class IsoCamera {
  readonly camera: ArcRotateCamera;
  readonly #viewport: () => ViewportSize;
  #mapWidth = 1;
  #mapHeight = 1;
  /** Half of the ortho view height in world units. */
  #half = 10;
  #version = 0;
  #transform: ViewTransform | null = null;
  #terrain: HeightField | null = null;

  constructor(scene: Scene, mapWidth: number, mapHeight: number, viewport: () => ViewportSize) {
    this.#viewport = viewport;
    const camera = new ArcRotateCamera('iso-camera', ISO_ALPHA, ISO_BETA, 100, Vector3.Zero(), scene);
    camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    camera.inputs.clear();
    this.camera = camera;
    this.setMapSize(mapWidth, mapHeight);
  }

  /** Increments on every change of the view; consumers compare it to re-pick or re-fit. */
  get version(): number {
    return this.#version;
  }

  /** Tiles across the screen height. */
  get zoom(): number {
    return (2 * this.#half) / TILE_SCREEN_HEIGHT;
  }

  get minZoom(): number {
    return MIN_ZOOM_TILES;
  }

  get maxZoom(): number {
    return (2 * this.#maxHalf()) / TILE_SCREEN_HEIGHT;
  }

  /** Map point at the centre of the screen. */
  get target(): MapPoint {
    const t = this.camera.target;
    return { x: t.x, y: t.z };
  }

  /** World units per CSS pixel. */
  get worldPerPixel(): number {
    return (2 * this.#half) / Math.max(1, this.#viewport().height);
  }

  /** The terrain the target sits on and picking looks at (`null` or a flat field: the plane y = 0). */
  setTerrain(terrain: HeightField | null): void {
    this.#terrain = terrain && !terrain.flat ? terrain : null;
    this.#half = this.#clampHalf(this.#half);
    const target = this.target;
    this.#setTarget(target.x, target.y);
    this.#apply();
  }

  /** The terrain set with `setTerrain` (`null` on a flat map). */
  get terrain(): HeightField | null {
    return this.#terrain;
  }

  /** New map: frames the whole map. */
  setMapSize(width: number, height: number): void {
    this.#mapWidth = width;
    this.#mapHeight = height;
    const radius = Math.hypot(width, height) + 40;
    this.camera.radius = radius;
    this.camera.minZ = 1;
    this.camera.maxZ = radius * 2 + 40;
    this.#half = this.#maxHalf();
    this.#setTarget(width / 2, height / 2);
    this.#apply();
  }

  /** Re-applies the ortho extents after a viewport resize. */
  resize(): void {
    this.#half = this.#clampHalf(this.#half);
    this.#apply();
  }

  /** Moves the picture by (dx, dy) CSS pixels, like dragging the map with the pointer. */
  pan(dxPx: number, dyPx: number): void {
    if (dxPx === 0 && dyPx === 0) return;
    const t = this.transform();
    const cx = t.width / 2;
    const cy = t.height / 2;
    const a = screenToGround(t, cx, cy);
    const b = screenToGround(t, cx - dxPx, cy - dyPx);
    if (!a || !b) return;
    const target = this.target;
    this.#moveTarget(target.x + b.x - a.x, target.y + b.y - a.y);
  }

  /**
   * Zooms by `factor` (> 1 zooms in) keeping the ground point under (sx, sy) in place.
   * Returns the factor actually applied (1 at a limit).
   */
  zoomAt(sx: number, sy: number, factor: number): number {
    if (!(factor > 0)) return 1;
    const half = this.#clampHalf(this.#half / factor);
    if (half === this.#half) return 1;
    const before = screenToSurface(this.transform(), sx, sy, this.#terrain);
    const plane = before?.h ?? 0;
    const applied = this.#half / half;
    this.#half = half;
    this.#apply();
    const after = screenToGround(this.transform(), sx, sy, plane);
    if (before && after) {
      const target = this.target;
      this.#moveTarget(target.x + before.x - after.x, target.y + before.y - after.y);
    }
    return applied;
  }

  /** Sets the zoom (tiles across the screen height) around the screen centre. */
  setZoom(tiles: number): void {
    this.#half = this.#clampHalf((tiles * TILE_SCREEN_HEIGHT) / 2);
    this.#apply();
  }

  /** Centres the view on a map point (clamped to the map). */
  focus(x: number, y: number): void {
    this.#setTarget(x, y);
    this.#apply();
  }

  /** Ground point (map coordinates, unclamped) under a CSS-pixel position: on the terrain's surface if one is set. */
  groundAt(px: number, py: number): MapPoint | null {
    if (this.#terrain) {
      const p = screenToSurface(this.transform(), px, py, this.#terrain);
      return p ? { x: p.x, y: p.y } : null;
    }
    return screenToGround(this.transform(), px, py);
  }

  /** Map-space bounding box of the ground visible on screen (not clipped to the map). */
  getViewBounds(): ViewBounds {
    const corners = this.getViewCorners(0);
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.z);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  }

  /** World points of the plane y = `height` at the four screen corners. */
  getViewCorners(height = 0): Vector3[] {
    const t = this.transform();
    const out: Vector3[] = [];
    for (const [px, py] of [[0, 0], [t.width, 0], [t.width, t.height], [0, t.height]] as const) {
      const p = screenToGround(t, px, py, height);
      if (p) out.push(new Vector3(p.x, height, p.y));
    }
    return out;
  }

  /** Current matrices and viewport for picking (always in sync with the camera state). */
  transform(): ViewTransform {
    if (!this.#transform) {
      const { width, height } = this.#viewport();
      this.#transform = createViewTransform(
        this.camera.getViewMatrix(true),
        this.camera.getProjectionMatrix(true),
        width,
        height,
      );
    }
    return this.#transform;
  }

  #apply(): void {
    const { width, height } = this.#viewport();
    const aspect = width / Math.max(1, height);
    const c = this.camera;
    c.orthoTop = this.#half;
    c.orthoBottom = -this.#half;
    c.orthoLeft = -this.#half * aspect;
    c.orthoRight = this.#half * aspect;
    this.#transform = null;
    this.#version++;
  }

  /** Puts the target on map point (x, y) (clamped to the map), on the surface there. */
  #setTarget(x: number, y: number): void {
    const cx = Math.min(this.#mapWidth, Math.max(0, x));
    const cy = Math.min(this.#mapHeight, Math.max(0, y));
    const h = this.#terrain ? this.#terrain.surfaceY(cx, cy) : 0;
    this.camera.setTarget(new Vector3(cx, h, cy), false, true, true);
  }

  /**
   * Moves the view so the target's plane point goes to (x, y) — a pure translation of the picture — then seats the
   * target on the surface the centre ray meets, pulled back onto the map if it left it.
   */
  #moveTarget(x: number, y: number): void {
    if (!this.#terrain) {
      this.#setTarget(x, y);
      this.#apply();
      return;
    }
    const h = this.camera.target.y;
    this.camera.setTarget(new Vector3(x, h, y), false, true, true);
    this.#apply();
    const t = this.transform();
    const p = screenToSurface(t, t.width / 2, t.height / 2, this.#terrain);
    if (!p) return;
    const inside = p.x >= 0 && p.y >= 0 && p.x <= this.#mapWidth && p.y <= this.#mapHeight;
    if (inside) this.camera.setTarget(new Vector3(p.x, p.h, p.y), false, true, true);
    else this.#setTarget(p.x, p.y);
    this.#apply();
  }

  #clampHalf(half: number): number {
    const min = (MIN_ZOOM_TILES * TILE_SCREEN_HEIGHT) / 2;
    return Math.min(this.#maxHalf(), Math.max(min, half));
  }

  /** Far zoom limit: 80 tiles, or more if that is needed to see the whole map. */
  #maxHalf(): number {
    const { width, height } = this.#viewport();
    const aspect = width / Math.max(1, height);
    // Half extents of the map diamond around its centre along the screen axes.
    const hw = (this.#mapWidth + this.#mapHeight) / (2 * Math.SQRT2);
    const rise = this.#terrain ? Math.max(0, this.#terrain.maxY - this.#terrain.minY) : 0;
    const hh = Math.abs(UP_X) * (this.#mapWidth / 2) + UP_Z * (this.#mapHeight / 2) + (FIT_HEADROOM + rise) * UP_Y;
    const fit = Math.max(hh, hw / aspect) * FIT_MARGIN;
    return Math.max((MAX_ZOOM_TILES * TILE_SCREEN_HEIGHT) / 2, fit);
  }
}
