import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { describe, expect, it } from 'vitest';
import { computeShadowWindow, MAX_CASTER_HEIGHT, SHADOW_MAP_SIZE, SUN_DIRECTION } from './lighting.ts';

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
