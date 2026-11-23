import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import { paletteFailures, samePatternPairs, type PaletteState } from './color-vision.ts';
import { effectArea, PREVIEW_COLORS, REFUSED_PATTERN, ToolPreviews } from './previews.ts';
import type { TilePatternPlugin } from './tile-pattern-plugin.ts';

describe('effectArea (P2-08 for P2-09)', () => {
  it('grows the footprint by the catalog reach, clipped to the map, oblong footprints included; none for utilities', () => {
    // Schools and health (P3-07): the square around the circle of 24 tiles from the centre (31, 31) of a 2×2.
    expect(effectArea('primary_school', 30, 30, 64, 64)).toEqual({ x: 7, y: 7, w: 48, h: 48 });
    expect(effectArea('primary_school', 0, 0, 64, 64)).toEqual({ x: 0, y: 0, w: 25, h: 25 });
    // Police and fire (P3-05, P3-06): the square around the circle of the field, 24 tiles from the centre:
    // (31.5, 31) of the 3×2 police station, (30.5, 31) of the 1×2 fire station.
    expect(effectArea('police_station', 30, 30, 128, 128)).toEqual({ x: 7, y: 7, w: 49, h: 48 });
    expect(effectArea('fire_station', 30, 30, 128, 128)).toEqual({ x: 6, y: 7, w: 49, h: 48 });
    // A park (P3-08): the tiles its larger effect reaches from the footprint's edge, the radius itself excluded.
    const p = placeableSpec('park').radius - 1;
    expect(effectArea('park', 20, 20, 64, 64)).toEqual({ x: 20 - p, y: 20 - p, w: 1 + 2 * p, h: 1 + 2 * p });
    expect(effectArea('coal_plant', 10, 10, 64, 64)).toBeNull();
  });
});

describe('ToolPreviews tiles', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('draws green, amber and red tiles in their own layers (amber: zone lots beyond road reach)', () => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const previews = new ToolPreviews(scene);
    previews.show({ width: 64, height: 64, ok: [1, 2, 3], warn: [65, 66], bad: [130], outline: null });
    expect(previews.counts).toMatchObject({ ok: 3, warn: 2, bad: 1 });
    const mesh = (name: string) => scene.getMeshByName(`preview-${name}`)!;
    expect(mesh('warn').isEnabled()).toBe(true);
    // A preview without amber tiles (the older tools) hides that layer.
    previews.show({ width: 64, height: 64, ok: [1], bad: [], outline: null });
    expect(previews.counts).toMatchObject({ ok: 1, warn: 0, bad: 0 });
    expect(mesh('warn').isEnabled()).toBe(false);
    previews.dispose();
  });
});

describe('ToolPreviews demolition (P2-D53)', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('fills the tiles of replaced buildings in their own colour and frames their outer edges once', () => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const previews = new ToolPreviews(scene);
    // A 2×2 (tiles 65, 66, 129, 130 on a 64-wide map) and a 1×1 house apart (200).
    previews.show({ width: 64, height: 64, ok: [1, 2], demolish: [65, 66, 129, 130, 200], bad: [], outline: null });
    expect(previews.counts).toMatchObject({ ok: 2, demolish: 5, bad: 0 });
    // The 2×2: two edges per tile on its outside (8); the single tile: four.
    expect(previews.counts.demolishFrame).toBe(8 + 4);
    expect(scene.getMeshByName('preview-demolish')!.isEnabled()).toBe(true);
    // Drawn after the scene, over the buildings standing on those tiles.
    expect(scene.getMeshByName('preview-demolish')!.renderingGroupId).toBe(1);
    expect(scene.getMeshByName('preview-demolish-frame')!.renderingGroupId).toBe(1);
    expect(scene.getMeshByName('preview-ok')!.renderingGroupId).toBe(0);
    // Refused tiles too (P2-D59): a refusal is mostly a building in the way.
    expect(scene.getMeshByName('preview-bad')!.renderingGroupId).toBe(1);
    previews.show({ width: 64, height: 64, ok: [1], bad: [], outline: null });
    expect(previews.counts).toMatchObject({ demolish: 0, demolishFrame: 0 });
    expect(scene.getMeshByName('preview-demolish')!.isEnabled()).toBe(false);
    previews.dispose();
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
    expect(previews.counts).toEqual({ ok: 0, warn: 0, demolish: 0, demolishFrame: 0, bad: 0, outline: 0, area: 0, harm: [0, 0, 0] });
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

describe('ToolPreviews pollution footprint (P2-D55)', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('three smog layers by band, whole tiles over the buildings, cleared with the preview', () => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const previews = new ToolPreviews(scene);
    previews.show({ width: 64, height: 64, ok: [1], bad: [], outline: null, harm: [[2, 3, 4], [5, 6], [7]] });
    expect(previews.counts).toMatchObject({ ok: 1, harm: [3, 2, 1] });
    const layer = (band: number) => scene.getMeshByName(`preview-harm-${band}`) as Mesh;
    const alpha = (band: number) => layer(band).material!.alpha;
    expect(alpha(0)).toBeLessThan(alpha(1));
    expect(alpha(1)).toBeLessThan(alpha(2));
    // Drawn after the scene, over the homes in the smoke (like the demolition tiles).
    for (const band of [0, 1, 2]) {
      expect(layer(band).isEnabled()).toBe(true);
      expect(layer(band).renderingGroupId).toBe(1);
    }
    // A whole tile (no inset), so the bands read as one area.
    const m = layer(0).thinInstanceGetWorldMatrices()[0]!.m;
    expect([m[0], m[10], m[12], m[14]]).toEqual([1, 1, 2, 0]);
    previews.show({ width: 64, height: 64, ok: [1], bad: [], outline: null });
    expect(previews.counts.harm).toEqual([0, 0, 0]);
    for (const band of [0, 1, 2]) expect(layer(band).isEnabled()).toBe(false);
    previews.dispose();
  });
});

describe('ToolPreviews colour vision (P2-D59)', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('green, amber, magenta and the smog stay apart under every colour vision; refused tiles are cross-hatched', () => {
    const state = (key: string, style: { color: { r: number; g: number; b: number }; alpha: number }, pattern = 'none'): PaletteState => ({
      key,
      color: [style.color.r, style.color.g, style.color.b],
      alpha: style.alpha,
      pattern,
    });
    const states = [
      state('ok', PREVIEW_COLORS.ok),
      state('warn', PREVIEW_COLORS.warn),
      state('demolish', PREVIEW_COLORS.demolish),
      state('harm', PREVIEW_COLORS.harm[2]),
      state('bad', PREVIEW_COLORS.bad, REFUSED_PATTERN),
    ];
    // Previews blend over the scene as it is (no dimming).
    expect(paletteFailures(samePatternPairs(states, 1))).toEqual([]);
    expect(REFUSED_PATTERN).toBe('cross');

    engine = new NullEngine();
    const scene = new Scene(engine);
    const previews = new ToolPreviews(scene);
    const material = (name: string) => scene.getMeshByName(`preview-${name}`)!.material!;
    expect(material('bad').pluginManager?.getPlugin<TilePatternPlugin>('TilePattern')).toBeTruthy();
    expect(material('ok').pluginManager?.getPlugin('TilePattern') ?? null).toBeNull();
    previews.dispose();
  });
});
