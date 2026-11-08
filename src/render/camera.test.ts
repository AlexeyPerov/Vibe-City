import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { IsoCamera, MAX_ZOOM_TILES, MIN_ZOOM_TILES } from './camera.ts';
import { groundToScreen, screenToGround } from './picking.ts';

// The real ArcRotateCamera on a NullEngine (no WebGL): checks that the camera API and the
// picking math agree with the matrices Babylon renders with.

let engine: NullEngine | null = null;

function setup(width = 1280, height = 720, map = 64): IsoCamera {
  engine = new NullEngine();
  const scene = new Scene(engine);
  const viewport = { width, height };
  return new IsoCamera(scene, map, map, () => viewport);
}

afterEach(() => {
  engine?.dispose();
  engine = null;
});

function onScreen(cam: IsoCamera, x: number, y: number): boolean {
  const t = cam.transform();
  const s = groundToScreen(t, x, y);
  return s.x >= 0 && s.y >= 0 && s.x <= t.width && s.y <= t.height;
}

describe('IsoCamera', () => {
  it('starts zoomed out with the whole map on screen', () => {
    for (const [w, h, map] of [[1280, 720, 64], [800, 800, 64], [1920, 1080, 128], [600, 900, 32]] as const) {
      const cam = setup(w, h, map);
      expect(cam.zoom).toBeCloseTo(cam.maxZoom, 3);
      for (const [x, y] of [[0, 0], [map, 0], [0, map], [map, map]] as const) expect(onScreen(cam, x, y)).toBe(true);
      engine?.dispose();
    }
  });

  it('keeps the far limit at 80 tiles when the map fits', () => {
    const cam = setup(1920, 1080, 32);
    expect(cam.maxZoom).toBeCloseTo(MAX_ZOOM_TILES, 3);
    cam.setZoom(1);
    expect(cam.zoom).toBeCloseTo(MIN_ZOOM_TILES, 3);
  });

  it('zooms at the cursor keeping the ground point under it', () => {
    const cam = setup();
    const before = screenToGround(cam.transform(), 300, 200)!;
    expect(cam.zoomAt(300, 200, 1.5)).toBeCloseTo(1.5, 3);
    const after = screenToGround(cam.transform(), 300, 200)!;
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(after.y).toBeCloseTo(before.y, 3);
    const zoom = cam.zoom;
    cam.zoomAt(300, 200, 1 / 1.5);
    expect(cam.zoom).toBeCloseTo(zoom * 1.5, 3);
  });

  it('stops at the zoom limits', () => {
    const cam = setup();
    for (let i = 0; i < 50; i++) cam.zoomAt(640, 360, 1.3);
    expect(cam.zoom).toBeCloseTo(MIN_ZOOM_TILES, 3);
    expect(cam.zoomAt(640, 360, 2)).toBe(1);
  });

  it('pans by screen pixels like dragging the map', () => {
    const cam = setup();
    cam.setZoom(20);
    const grabbed = screenToGround(cam.transform(), 500, 300)!;
    cam.pan(40, -25);
    const s = groundToScreen(cam.transform(), grabbed.x, grabbed.y);
    expect(s.x).toBeCloseTo(540, 3);
    expect(s.y).toBeCloseTo(275, 3);
  });

  it('keeps the target on the map', () => {
    const cam = setup();
    cam.setZoom(10);
    cam.pan(100000, 100000);
    const { x, y } = cam.target;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(64);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(64);
    cam.focus(-5, 70);
    expect(cam.target).toEqual({ x: 0, y: 64 });
  });

  it('reports view bounds around the target and bumps the version on changes', () => {
    const cam = setup();
    cam.setZoom(10);
    cam.focus(20, 30);
    const b = cam.getViewBounds();
    expect(b.minX).toBeLessThan(20);
    expect(b.maxX).toBeGreaterThan(20);
    expect(b.minY).toBeLessThan(30);
    expect(b.maxY).toBeGreaterThan(30);
    const v = cam.version;
    cam.pan(1, 0);
    expect(cam.version).toBeGreaterThan(v);
  });
});
