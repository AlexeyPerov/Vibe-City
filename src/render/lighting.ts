// Scene lighting shared by the game and the building gallery (ARCHITECTURE §7): a cool hemispheric
// fill plus a warm directional sun with soft PCF shadows (2048). T18 tuned it for the "living
// miniature" look (D-45): the sun stands ~50° high and ~35° off the camera axis towards screen-right,
// so the right-hand walls are sunlit and warm, the left-hand ones lie in cool fill light, and
// shadows fall up-left where the camera sees them instead of hiding behind every building.
//
// StandardMaterial clamps the summed light at 1 before the albedo: the numbers below keep a lit roof
// or lawn just at 1 (it shows its own colour), a sunlit wall at ~85 %, a wall away from the sun at
// ~50 % and ground in shadow at ~60 % with a blue cast from the sky.
//
// The gallery lets Babylon fit the shadow map around all casters. The game calls
// `fitShadowsToView` whenever the camera moves: the shadow map then covers just the visible area,
// snapped to whole texels so shadows do not shimmer while panning. Once fitted, only the casters
// inside that window are drawn into the map (Babylon's shadow pass does not cull on its own), and
// with `onDemandShadows` the map is redrawn only after `invalidateShadows()` — the world here is
// static between edits, growth and camera moves (T19, D-46).

import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Frustum } from '@babylonjs/core/Maths/math.frustum';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Scene } from '@babylonjs/core/scene';
import { ISO_ALPHA } from './camera.ts';

/** Sun height above the horizon, degrees. */
export const SUN_ELEVATION_DEG = 50;
/** Sun azimuth off the camera axis, degrees; positive turns it towards screen-right (world +X). */
export const SUN_AZIMUTH_DEG = 35;

/**
 * Direction the sunlight travels (from the sun to the ground) for a sun `elevationDeg` above the
 * horizon and `azimuthDeg` off the camera axis (D-26: the camera sits at `ISO_ALPHA` around the
 * target, i.e. towards +X −Z).
 */
export function sunDirection(elevationDeg: number, azimuthDeg: number): Vector3 {
  const e = (elevationDeg * Math.PI) / 180;
  const a = ISO_ALPHA + (azimuthDeg * Math.PI) / 180;
  // Towards the sun: horizontal part along the camera's side of the target, turned by the azimuth.
  return new Vector3(-Math.cos(e) * Math.cos(a), -Math.sin(e), -Math.cos(e) * Math.sin(a));
}

export const SUN_DIRECTION = sunDirection(SUN_ELEVATION_DEG, SUN_AZIMUTH_DEG);
export const SHADOW_MAP_SIZE = 2048;
/** Tallest caster the view fitting accounts for (2×2 towers reach ~5.5, plus chimneys and cranes). */
export const MAX_CASTER_HEIGHT = 8;
/** Share of the sunlight left in a full shadow (Babylon's `darkness`, 0 = black). */
export const SHADOW_DARKNESS = 0.22;
/** Depth bias in world units, converted to Babylon's normalised bias for the fitted depth range. */
const DEPTH_BIAS_WORLD = 0.06;
/** Normal bias (world units, scaled by the light angle in Babylon's shader). */
const NORMAL_BIAS = 0.02;
/** Light-space size of the shadow window is rounded up to this step, so panning never resizes it. */
const WINDOW_QUANTUM = 0.5;
const SUN_DISTANCE = 250;

export interface LightingOptions {
  /** Shadows on at start (default true). They can be switched later for slow machines. */
  shadows?: boolean;
  /**
   * Draw the shadow map only when `invalidateShadows()` was called (or the fitted window moved)
   * instead of every frame. The owner must invalidate whenever a caster changes (default false).
   */
  onDemandShadows?: boolean;
}

export interface Lighting {
  readonly fill: HemisphericLight;
  readonly sun: DirectionalLight;
  readonly shadows: ShadowGenerator;
  readonly shadowsEnabled: boolean;
  setShadowsEnabled(enabled: boolean): void;
  /** Casters changed: redraw the shadow map in the next frame (only matters with `onDemandShadows`). */
  invalidateShadows(): void;
  /** Shadow map draws so far (T19: how often on-demand shadows redraw). */
  readonly shadowRenders: number;
  /**
   * Fits the shadow map to the visible area. `visible` are world points that bound it — the
   * screen corners on the ground and at `MAX_CASTER_HEIGHT`; `anchor` (the map centre) fixes the
   * light's position so the texel grid stays put. `ground` is the height range of the map's ground
   * (terrain, P5-01; default 0..0): casters reach `MAX_CASTER_HEIGHT` over its top.
   */
  fitShadowsToView(visible: readonly Vector3[], anchor: Vector3, ground?: { min: number; max: number }): void;
}

export function createLighting(scene: Scene, options: LightingOptions = {}): Lighting {
  // Sky fill leans towards −Z: the left-hand walls (facing −Z, away from the sun) get most of it.
  const fill = new HemisphericLight('fill', new Vector3(-0.1, 1, -0.8), scene);
  fill.intensity = 0.55;
  fill.diffuse = new Color3(0.8, 0.87, 1);
  fill.groundColor = new Color3(0.5, 0.47, 0.4);
  fill.specular = Color3.Black();

  const sun = new DirectionalLight('sun', SUN_DIRECTION.clone(), scene);
  sun.position = SUN_DIRECTION.scale(-60);
  sun.intensity = 0.82;
  sun.diffuse = new Color3(1, 0.91, 0.78);
  sun.specular = new Color3(0.25, 0.23, 0.2);

  const shadows = new ShadowGenerator(SHADOW_MAP_SIZE, sun);
  shadows.usePercentageCloserFiltering = true;
  shadows.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
  shadows.bias = 0.0008;
  shadows.normalBias = 0.008;
  // With the lit ground just at the clamp (see the header) a quarter of the sun in shadow leaves the
  // ground at ~60 %: clearly readable, never black.
  shadows.setDarkness(SHADOW_DARKNESS);
  sun.shadowEnabled = options.shadows ?? true;

  const shadowMap = shadows.getShadowMap()!;
  if (options.onDemandShadows) shadowMap.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
  let shadowRenders = 0;
  shadowMap.onBeforeRenderObservable.add(() => {
    shadowRenders++;
  });
  // Casters inside the fitted light window. Thin-instance hosts span the whole map: always drawn.
  const lightPlanes = Frustum.GetPlanes(Matrix.Identity());
  const casters: AbstractMesh[] = [];
  let fitted = false;
  shadowMap.getCustomRenderList = (_layer, list, length) => {
    if (!fitted || !list) return null;
    Frustum.GetPlanesToRef(shadows.getTransformMatrix(), lightPlanes);
    casters.length = 0;
    for (let i = 0; i < length; i++) {
      const mesh = list[i]!;
      if (mesh.alwaysSelectAsActiveMesh || mesh.isInFrustum(lightPlanes)) casters.push(mesh as AbstractMesh);
    }
    return casters;
  };

  const lightView = new Matrix();
  let last: ShadowWindow | null = null;

  return {
    fill,
    sun,
    shadows,
    get shadowsEnabled() {
      return sun.shadowEnabled;
    },
    setShadowsEnabled(enabled) {
      if (enabled && !sun.shadowEnabled) shadowMap.resetRefreshCounter();
      sun.shadowEnabled = enabled;
    },
    invalidateShadows() {
      shadowMap.resetRefreshCounter();
    },
    get shadowRenders() {
      return shadowRenders;
    },
    fitShadowsToView(visible, anchor, ground) {
      const position = anchor.subtract(SUN_DIRECTION.scale(SUN_DISTANCE));
      if (!sun.position.equals(position)) {
        sun.position = position;
        last = null;
      }
      Matrix.LookAtLHToRef(position, position.add(SUN_DIRECTION), Vector3.Up(), lightView);
      const w = computeShadowWindow(lightView, visible, (ground?.max ?? 0) + MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE, ground?.min ?? 0);
      if (last && sameWindow(last, w)) return;
      last = w;
      fitted = true;
      shadowMap.resetRefreshCounter();
      sun.autoUpdateExtends = false;
      sun.autoCalcShadowZBounds = false;
      sun.shadowOrthoScale = 0;
      sun.orthoLeft = w.left;
      sun.orthoRight = w.right;
      sun.orthoBottom = w.bottom;
      sun.orthoTop = w.top;
      sun.shadowMinZ = w.minZ;
      sun.shadowMaxZ = w.maxZ;
      shadows.bias = DEPTH_BIAS_WORLD / (w.maxZ - w.minZ);
      shadows.normalBias = NORMAL_BIAS;
      sun.forceProjectionMatrixCompute();
    },
  };
}

/** Ortho window of the shadow camera in light view space. */
export interface ShadowWindow {
  left: number;
  right: number;
  bottom: number;
  top: number;
  minZ: number;
  maxZ: number;
}

/**
 * Smallest texel-aligned light-space window covering `visible` (x/y), with a depth range from
 * the plane y = `maxHeight` (nearest casters) down to the lowest ground y = `minHeight` over the whole window.
 * Any caster that shades a visible point lies on that point's light ray, i.e. inside the window.
 */
export function computeShadowWindow(
  lightView: Matrix,
  visible: readonly Vector3[],
  maxHeight: number,
  mapSize: number,
  minHeight = 0,
): ShadowWindow {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const p = new Vector3();
  for (const v of visible) {
    Vector3.TransformCoordinatesToRef(v, lightView, p);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const ux = quantize(maxX - minX) / (mapSize - 2);
  const uy = quantize(maxY - minY) / (mapSize - 2);
  const left = Math.floor(minX / ux) * ux;
  const bottom = Math.floor(minY / uy) * uy;
  const right = left + ux * mapSize;
  const top = bottom + uy * mapSize;

  // world.y = lx·m1 + ly·m5 + lz·m9 + m13 for light-space (lx, ly, lz); solve for lz on a plane.
  const m = Matrix.Invert(lightView).m;
  const depthAt = (lx: number, ly: number, y: number): number => (y - lx * m[1]! - ly * m[5]! - m[13]!) / m[9]!;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const lx of [left, right]) {
    for (const ly of [bottom, top]) {
      minZ = Math.min(minZ, depthAt(lx, ly, maxHeight));
      maxZ = Math.max(maxZ, depthAt(lx, ly, minHeight));
    }
  }
  return { left, right, bottom, top, minZ: minZ - 1, maxZ: maxZ + 1 };
}

function quantize(size: number): number {
  return Math.max(WINDOW_QUANTUM, Math.ceil(size / WINDOW_QUANTUM) * WINDOW_QUANTUM);
}

function sameWindow(a: ShadowWindow, b: ShadowWindow): boolean {
  return (
    a.left === b.left && a.right === b.right && a.bottom === b.bottom && a.top === b.top && a.minZ === b.minZ && a.maxZ === b.maxZ
  );
}
