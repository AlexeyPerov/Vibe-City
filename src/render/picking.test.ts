import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { describe, expect, it } from 'vitest';
import { ISO_ALPHA, ISO_BETA } from './camera.ts';
import { createViewTransform, groundToScreen, screenToGround, screenToTile, tileToScreen, type ViewTransform } from './picking.ts';

/** The matrices an ortho ArcRotateCamera builds, from plain matrix math (no engine, no WebGL). */
function isoTransform(target: Vector3, half: number, width: number, height: number): ViewTransform {
  const radius = 120;
  const eye = target.add(
    new Vector3(
      radius * Math.cos(ISO_ALPHA) * Math.sin(ISO_BETA),
      radius * Math.cos(ISO_BETA),
      radius * Math.sin(ISO_ALPHA) * Math.sin(ISO_BETA),
    ),
  );
  const view = Matrix.LookAtLH(eye, target, Vector3.Up());
  const aspect = width / height;
  const projection = Matrix.OrthoOffCenterLH(-half * aspect, half * aspect, -half, half, 1, 300);
  return createViewTransform(view, projection, width, height);
}

describe('picking', () => {
  const t = isoTransform(new Vector3(32, 0, 32), 20, 1280, 720);

  it('round-trips screen → ground → screen', () => {
    for (const [px, py] of [[0, 0], [640, 360], [1279, 719], [17.5, 600.25], [1000, 3]] as const) {
      const g = screenToGround(t, px, py);
      expect(g).not.toBeNull();
      const s = groundToScreen(t, g!.x, g!.y);
      expect(s.x).toBeCloseTo(px, 3);
      expect(s.y).toBeCloseTo(py, 3);
    }
  });

  it('round-trips ground → screen → ground, also on raised planes', () => {
    for (const [x, y, h] of [[0, 0, 0], [63.9, 0.1, 0], [12.25, 40.5, 0], [30, 30, 5]] as const) {
      const s = groundToScreen(t, x, y, h);
      const g = screenToGround(t, s.x, s.y, h);
      expect(g!.x).toBeCloseTo(x, 3);
      expect(g!.y).toBeCloseTo(y, 3);
    }
  });

  it('maps tile centres back to the same tile', () => {
    for (let y = 0; y < 64; y += 7) {
      for (let x = 0; x < 64; x += 5) {
        const s = tileToScreen(t, x, y);
        expect(screenToTile(t, s.x, s.y, 64, 64)).toEqual({ x, y });
      }
    }
  });

  it('puts the target in the middle of the screen', () => {
    const s = groundToScreen(t, 32, 32);
    expect(s.x).toBeCloseTo(640, 3);
    expect(s.y).toBeCloseTo(360, 3);
  });

  it('draws tiles as 2:1 diamonds with (0, 0) on the left and (0, H) on top', () => {
    const left = groundToScreen(t, 0, 0);
    const right = groundToScreen(t, 64, 64);
    const top = groundToScreen(t, 0, 64);
    const bottom = groundToScreen(t, 64, 0);
    expect(left.x).toBeLessThan(top.x);
    expect(right.x).toBeGreaterThan(top.x);
    expect(top.y).toBeLessThan(bottom.y);
    expect(left.y).toBeCloseTo(right.y, 3);
    expect((right.x - left.x) / (bottom.y - top.y)).toBeCloseTo(2, 3);
  });

  it('returns null outside the map', () => {
    const outside = groundToScreen(t, -0.5, 10);
    expect(screenToTile(t, outside.x, outside.y, 64, 64)).toBeNull();
    const edge = groundToScreen(t, 63.99, 63.99);
    expect(screenToTile(t, edge.x, edge.y, 64, 64)).toEqual({ x: 63, y: 63 });
  });
});
