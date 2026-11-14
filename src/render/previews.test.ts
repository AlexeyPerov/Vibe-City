import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { effectArea, ToolPreviews } from './previews.ts';

describe('effectArea (P2-08 for P2-09)', () => {
  it('grows the footprint by the catalog radius, clipped to the map; none for utilities', () => {
    const r = placeableSpec('school').radius;
    expect(r).toBeGreaterThan(0);
    expect(effectArea('school', 30, 30, 64, 64)).toEqual({ x: 30 - r, y: 30 - r, w: 2 + 2 * r, h: 2 + 2 * r });
    expect(effectArea('school', 0, 0, 64, 64)).toEqual({ x: 0, y: 0, w: 2 + r, h: 2 + r });
    const p = placeableSpec('park').radius;
    expect(effectArea('park', 10, 10, 64, 64)).toEqual({ x: 10 - p, y: 10 - p, w: 1 + 2 * p, h: 1 + 2 * p });
    expect(effectArea('power_plant', 10, 10, 64, 64)).toBeNull();
  });
});

describe('ToolPreviews area', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('draws the reach as dashes along its edges, one per tile, and clears it with the preview', () => {
    engine = new NullEngine();
    const previews = new ToolPreviews(new Scene(engine));
    const area = effectArea('police_station', 20, 20, 64, 64)!;
    previews.show({ width: 64, height: 64, ok: [], bad: [], outline: { x: 20, y: 20, w: 2, h: 2 }, area });
    expect(previews.counts).toMatchObject({ outline: 4, area: 2 * area.w + 2 * area.h });
    previews.show({ width: 64, height: 64, ok: [], bad: [], outline: { x: 20, y: 20, w: 2, h: 2 } });
    expect(previews.counts.area).toBe(0);
    previews.show(null);
    expect(previews.counts).toEqual({ ok: 0, bad: 0, outline: 0, area: 0 });
    previews.dispose();
  });

  it('draws the extra outlines (footprints a density brush covers in part, P2-09) with the main one', () => {
    engine = new NullEngine();
    const previews = new ToolPreviews(new Scene(engine));
    const outlines = [
      { x: 4, y: 4, w: 2, h: 2 },
      { x: 10, y: 4, w: 2, h: 2 },
    ];
    previews.show({ width: 64, height: 64, ok: [], bad: [], outline: null, outlines });
    expect(previews.counts.outline).toBe(8);
    previews.show({ width: 64, height: 64, ok: [], bad: [], outline: { x: 0, y: 0, w: 1, h: 1 }, outlines });
    expect(previews.counts.outline).toBe(12);
    previews.dispose();
  });
});
