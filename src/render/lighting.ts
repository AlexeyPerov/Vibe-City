// Scene lighting shared by the game and the building gallery (ARCHITECTURE §7): hemispheric fill
// plus a warm directional sun with soft PCF shadows (2048).
//
// The gallery lets Babylon fit the shadow map around all casters. The game calls
// `fitShadowsToView` whenever the camera moves: the shadow map then covers just the visible area,
// snapped to whole texels so shadows do not shimmer while panning.

import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';

/** Sun from the camera's right shoulder: both visible walls are lit, shadows fall away from view. */
export const SUN_DIRECTION = new Vector3(-0.62, -1, 0.38).normalize();
export const SHADOW_MAP_SIZE = 2048;
/** Tallest caster the view fitting accounts for (2×2 towers reach ~5.5, plus chimneys and cranes). */
export const MAX_CASTER_HEIGHT = 8;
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
}

export interface Lighting {
  readonly fill: HemisphericLight;
  readonly sun: DirectionalLight;
  readonly shadows: ShadowGenerator;
  readonly shadowsEnabled: boolean;
  setShadowsEnabled(enabled: boolean): void;
  /**
   * Fits the shadow map to the visible area. `visible` are world points that bound it — the
   * screen corners on the ground and at `MAX_CASTER_HEIGHT`; `anchor` (the map centre) fixes the
   * light's position so the texel grid stays put.
   */
  fitShadowsToView(visible: readonly Vector3[], anchor: Vector3): void;
}

export function createLighting(scene: Scene, options: LightingOptions = {}): Lighting {
  const fill = new HemisphericLight('fill', new Vector3(0.15, 1, -0.25), scene);
  fill.intensity = 0.62;
  fill.diffuse = new Color3(0.93, 0.95, 1);
  fill.groundColor = new Color3(0.42, 0.42, 0.4);
  fill.specular = Color3.Black();

  const sun = new DirectionalLight('sun', SUN_DIRECTION.clone(), scene);
  sun.position = SUN_DIRECTION.scale(-60);
  sun.intensity = 1.05;
  sun.diffuse = new Color3(1, 0.94, 0.84);
  sun.specular = new Color3(0.25, 0.24, 0.22);

  const shadows = new ShadowGenerator(SHADOW_MAP_SIZE, sun);
  shadows.usePercentageCloserFiltering = true;
  shadows.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
  shadows.bias = 0.0008;
  shadows.normalBias = 0.008;
  // Babylon clamps the summed light at 1 before applying the albedo, so lit tops (fill + sun > 1)
  // saturate; a darker shadow term keeps shadows readable on the ground (0.35 left them at ~12%).
  shadows.setDarkness(0.2);
  sun.shadowEnabled = options.shadows ?? true;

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
      sun.shadowEnabled = enabled;
    },
    fitShadowsToView(visible, anchor) {
      const position = anchor.subtract(SUN_DIRECTION.scale(SUN_DISTANCE));
      if (!sun.position.equals(position)) {
        sun.position = position;
        last = null;
      }
      Matrix.LookAtLHToRef(position, position.add(SUN_DIRECTION), Vector3.Up(), lightView);
      const w = computeShadowWindow(lightView, visible, MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
      if (last && sameWindow(last, w)) return;
      last = w;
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
 * the plane y = `maxHeight` (nearest casters) down to the ground y = 0 over the whole window.
 * Any caster that shades a visible point lies on that point's light ray, i.e. inside the window.
 */
export function computeShadowWindow(
  lightView: Matrix,
  visible: readonly Vector3[],
  maxHeight: number,
  mapSize: number,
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
      maxZ = Math.max(maxZ, depthAt(lx, ly, 0));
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
