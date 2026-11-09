import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { ISO_ALPHA, ISO_BETA } from './camera.ts';
import {
  computeShadowWindow,
  createLighting,
  MAX_CASTER_HEIGHT,
  SHADOW_DARKNESS,
  SHADOW_MAP_SIZE,
  SUN_AZIMUTH_DEG,
  SUN_DIRECTION,
  SUN_ELEVATION_DEG,
  sunDirection,
} from './lighting.ts';

function lightViewAt(anchor: Vector3): Matrix {
  const position = anchor.subtract(SUN_DIRECTION.scale(250));
  return Matrix.LookAtLH(position, position.add(SUN_DIRECTION), Vector3.Up());
}

/** A visible area like the camera reports: a rotated rectangle on the ground and the same at the top. */
function visibleArea(cx: number, cz: number, size: number): Vector3[] {
  const pts: Vector3[] = [];
  for (const h of [0, MAX_CASTER_HEIGHT]) {
    for (const [dx, dz] of [[-1, 0], [0, -1], [1, 0], [0, 1]] as const) {
      pts.push(new Vector3(cx + dx * size, h, cz + dz * size * 0.6));
    }
  }
  return pts;
}

describe('computeShadowWindow', () => {
  const view = lightViewAt(new Vector3(32, 0, 32));

  it('covers the visible points in x, y and depth', () => {
    const area = visibleArea(20, 40, 15);
    const w = computeShadowWindow(view, area, MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
    for (const p of area) {
      const l = Vector3.TransformCoordinates(p, view);
      expect(l.x).toBeGreaterThanOrEqual(w.left);
      expect(l.x).toBeLessThanOrEqual(w.right);
      expect(l.y).toBeGreaterThanOrEqual(w.bottom);
      expect(l.y).toBeLessThanOrEqual(w.top);
      expect(l.z).toBeGreaterThan(w.minZ);
      expect(l.z).toBeLessThan(w.maxZ);
    }
    expect(w.minZ).toBeGreaterThan(0);
  });

  it('keeps the window size and texel grid while panning', () => {
    const a = computeShadowWindow(view, visibleArea(20, 40, 15), MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
    const b = computeShadowWindow(view, visibleArea(23.37, 35.1, 15), MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
    const texel = (a.right - a.left) / SHADOW_MAP_SIZE;
    expect(b.right - b.left).toBeCloseTo(a.right - a.left, 9);
    expect(b.top - b.bottom).toBeCloseTo(a.top - a.bottom, 9);
    const shift = (b.left - a.left) / texel;
    expect(Math.abs(shift - Math.round(shift))).toBeLessThan(1e-6);
  });

  it('grows with the visible area (zoom)', () => {
    const near = computeShadowWindow(view, visibleArea(32, 32, 5), MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
    const far = computeShadowWindow(view, visibleArea(32, 32, 50), MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE);
    expect(far.right - far.left).toBeGreaterThan(5 * (near.right - near.left));
  });
});

describe('sun and fill (T18)', () => {
  const toCamera = new Vector3(Math.cos(ISO_ALPHA) * Math.sin(ISO_BETA), Math.cos(ISO_BETA), Math.sin(ISO_ALPHA) * Math.sin(ISO_BETA));

  it('stands at the configured height and off the camera axis towards screen-right', () => {
    const toSun = SUN_DIRECTION.scale(-1);
    expect(toSun.length()).toBeCloseTo(1, 9);
    expect((Math.asin(toSun.y) * 180) / Math.PI).toBeCloseTo(SUN_ELEVATION_DEG, 6);
    const flat = (v: Vector3): Vector3 => new Vector3(v.x, 0, v.z).normalize();
    const angle = (Math.acos(Vector3.Dot(flat(toSun), flat(toCamera))) * 180) / Math.PI;
    expect(angle).toBeCloseTo(SUN_AZIMUTH_DEG, 6);
    // Screen-right on the ground is +X+Z: the sun is on the camera's right.
    expect(Vector3.Dot(flat(toSun), new Vector3(1, 0, 1))).toBeGreaterThan(Vector3.Dot(flat(toCamera), new Vector3(1, 0, 1)));
    expect(sunDirection(90, 0).y).toBeCloseTo(-1, 9);
  });

  // StandardMaterial: diffuse = clamp(hemi + sun · shadow, 0, 1) per channel (the albedo follows).
  function lightOn(normal: Vector3, shadowed = false): number[] {
    const scene = new Scene(new NullEngine());
    const { fill, sun } = createLighting(scene);
    const n = normal.normalize();
    const w = 0.5 + 0.5 * Vector3.Dot(n, fill.direction.normalizeToNew());
    const sunDot = Math.max(0, Vector3.Dot(n, sun.direction.scale(-1))) * sun.intensity * (shadowed ? SHADOW_DARKNESS : 1);
    return (['r', 'g', 'b'] as const).map((ch) => {
      const hemi = (fill.groundColor[ch] + (fill.diffuse[ch] - fill.groundColor[ch]) * w) * fill.intensity;
      return Math.min(1, hemi + sun.diffuse[ch] * sunDot);
    });
  }
  const mean = (c: number[]): number => (c[0]! + c[1]! + c[2]!) / 3;

  it('keeps lit ground at full albedo, the sunny wall warm, the shady wall and shadows readable', () => {
    const ground = lightOn(Vector3.Up());
    const sunnyWall = lightOn(new Vector3(1, 0, 0)); // faces +X: the right-hand wall on screen
    const shadyWall = lightOn(new Vector3(0, 0, -1)); // faces −Z: the left-hand wall
    const shadow = lightOn(Vector3.Up(), true);
    // At the clamp in every channel: flat ground in the sun shows its own colour, which is why the land
    // around the map can be drawn unlit (backdrop.ts) without a seam.
    for (const ch of ground) expect(ch).toBe(1);
    expect(mean(sunnyWall)).toBeGreaterThan(0.75);
    expect(mean(sunnyWall)).toBeLessThan(0.92);
    expect(sunnyWall[0]).toBeGreaterThan(sunnyWall[2]!); // warm
    expect(mean(shadyWall)).toBeGreaterThan(0.42);
    expect(mean(shadyWall)).toBeLessThan(mean(sunnyWall) - 0.2);
    expect(mean(shadow)).toBeGreaterThan(0.5);
    expect(mean(shadow)).toBeLessThan(0.7);
    expect(shadow[2]).toBeGreaterThan(shadow[0]!); // cool sky light in the shade
  });
});
