// Data overlays (T15): the modes, how each one colours a tile and what its legend shows. Pure data
// and functions (no Babylon), shared by the overlay layer (overlays.ts) and the HUD legend.
//
// Categorical modes (access, power, water) colour a tile green / amber / red; gradient modes
// (pollution, desirability) map the 0..100 layer onto a colour ramp. Tiles of the city (zoned,
// built, roads) are tinted stronger than bare land, so the city reads first.

import { HIGHWAY_NET } from '../core/rules/roads.ts';
import { unconnectedRoadNear } from '../core/sim/blockers.ts';
import { RoadType } from '../core/types.ts';
import type { World } from '../core/world/world.ts';

/** Overlay modes in the order the `O` key cycles through them (after `none`). */
export const OVERLAY_KINDS = ['access', 'power', 'water', 'pollution', 'desirability'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];
export type OverlayMode = 'none' | OverlayKind;

export function isOverlayMode(value: unknown): value is OverlayMode {
  return value === 'none' || (OVERLAY_KINDS as readonly unknown[]).includes(value);
}

/** `O`: none → access → power → water → pollution → desirability → none. */
export function nextOverlayMode(mode: OverlayMode): OverlayMode {
  if (mode === 'none') return OVERLAY_KINDS[0];
  return OVERLAY_KINDS[OVERLAY_KINDS.indexOf(mode) + 1] ?? 'none';
}

/**
 * Categorical state of a tile: `good` — has it; `partial` — on the road network but without it
 * (access: the road nearby is not connected to the highway); `bad` — out of reach altogether.
 */
export type OverlayCategory = 'good' | 'partial' | 'bad';
export const OVERLAY_CATEGORIES: readonly OverlayCategory[] = ['good', 'partial', 'bad'];

export const CATEGORY_COLORS: Readonly<Record<OverlayCategory, number>> = {
  good: 0x3ccf6e,
  partial: 0xffb02e,
  bad: 0xf0483e,
};

/**
 * Opacity of categorical tints on tiles of the city (zone, building, road) and on bare land: land
 * out of reach stays untinted (only dimmed), so the map does not turn red around a young town.
 */
export const CITY_ALPHA = 0.6;
export const LAND_ALPHA: Readonly<Record<OverlayCategory, number>> = { good: 0.38, partial: 0.45, bad: 0 };

/** Desirability of bare land is tinted lighter than the city's (it is what R would get there). */
export const LAND_GRADIENT_SHARE = 0.65;

export interface RampStop {
  at: number;
  color: number;
  alpha: number;
}

/** Pollution 0 is no tint at all: clean land stays as it is. */
export const POLLUTION_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xfff1a1, alpha: 0 },
  { at: 1, color: 0xfff1a1, alpha: 0.3 },
  { at: 25, color: 0xffc23d, alpha: 0.52 },
  { at: 50, color: 0xff7a2a, alpha: 0.66 },
  { at: 75, color: 0xd8343c, alpha: 0.76 },
  { at: 100, color: 0x7d1d63, alpha: 0.84 },
];

export const DESIRABILITY_RAMP: readonly RampStop[] = [
  { at: 0, color: 0xd42f3a, alpha: 0.66 },
  { at: 30, color: 0xf27a36, alpha: 0.64 },
  { at: 50, color: 0xf3d548, alpha: 0.62 },
  { at: 70, color: 0x8fd14f, alpha: 0.64 },
  { at: 100, color: 0x16a37a, alpha: 0.68 },
];

export type OverlayLegend =
  | { kind: 'categories'; items: readonly { category: OverlayCategory; color: string }[] }
  | { kind: 'scale'; stops: readonly { at: number; color: string }[]; min: number; max: number };

export function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** What the HUD legend draws for a mode (labels come from i18n). */
export function overlayLegend(mode: OverlayKind): OverlayLegend {
  if (mode === 'pollution' || mode === 'desirability') {
    const ramp = mode === 'pollution' ? POLLUTION_RAMP.slice(1) : DESIRABILITY_RAMP;
    return { kind: 'scale', stops: ramp.map((s) => ({ at: s.at, color: cssColor(s.color) })), min: 0, max: 100 };
  }
  return { kind: 'categories', items: OVERLAY_CATEGORIES.map((category) => ({ category, color: cssColor(CATEGORY_COLORS[category]) })) };
}

/** Categorical state of tile (x, y) for access, power or water. */
export function tileCategory(mode: 'access' | 'power' | 'water', world: World, x: number, y: number): OverlayCategory {
  const i = y * world.width + x;
  if (mode === 'access') {
    if (world.road[i] !== RoadType.None) return world.roadNet[i] === HIGHWAY_NET ? 'good' : 'partial';
    if (world.access[i] === 1) return 'good';
    return unconnectedRoadNear(world, { x, y, w: 1, h: 1 }) ? 'partial' : 'bad';
  }
  if (world[mode][i] === 1) return 'good';
  return world.access[i] === 1 ? 'partial' : 'bad';
}

/** Writes 0..1 RGB of a 0xRRGGBB colour to out[o..o+2]. */
function writeRgb(color: number, out: Float32Array, o: number): void {
  out[o] = ((color >> 16) & 0xff) / 255;
  out[o + 1] = ((color >> 8) & 0xff) / 255;
  out[o + 2] = (color & 0xff) / 255;
}

/** RGBA of `value` on a ramp (linear between stops, clamped) into out[o..o+3]. */
export function rampColor(ramp: readonly RampStop[], value: number, out: Float32Array, o: number): void {
  const first = ramp[0]!;
  const last = ramp[ramp.length - 1]!;
  if (value <= first.at || value >= last.at) {
    const s = value <= first.at ? first : last;
    writeRgb(s.color, out, o);
    out[o + 3] = s.alpha;
    return;
  }
  let k = 1;
  while (k < ramp.length - 1 && ramp[k]!.at < value) k++;
  const a = ramp[k - 1]!;
  const b = ramp[k]!;
  const t = (value - a.at) / (b.at - a.at);
  const channel = (shift: number): number => {
    const ca = (a.color >> shift) & 0xff;
    const cb = (b.color >> shift) & 0xff;
    return (ca + (cb - ca) * t) / 255;
  };
  out[o] = channel(16);
  out[o + 1] = channel(8);
  out[o + 2] = channel(0);
  out[o + 3] = a.alpha + (b.alpha - a.alpha) * t;
}

/** Whether the tile belongs to the city (zoned, built or a road): such tiles get the stronger tint. */
export function isCityTile(world: World, i: number): boolean {
  return world.zone[i] !== 0 || world.building[i] !== 0 || world.road[i] !== RoadType.None;
}

/** RGBA (0..1) of tile (x, y) under `mode` into out[o..o+3]. */
export function overlayTileColor(mode: OverlayKind, world: World, x: number, y: number, out: Float32Array, o: number): void {
  const i = y * world.width + x;
  if (mode === 'pollution') return rampColor(POLLUTION_RAMP, world.pollution[i] ?? 0, out, o);
  if (mode === 'desirability') {
    rampColor(DESIRABILITY_RAMP, world.desirability[i] ?? 0, out, o);
    // Roads are not lots: their value means nothing, and untinted they outline the blocks.
    if (world.road[i] !== RoadType.None) out[o + 3] = 0;
    else if (!isCityTile(world, i)) out[o + 3] = (out[o + 3] ?? 0) * LAND_GRADIENT_SHARE;
    return;
  }
  const category = tileCategory(mode, world, x, y);
  writeRgb(CATEGORY_COLORS[category], out, o);
  out[o + 3] = isCityTile(world, i) ? CITY_ALPHA : LAND_ALPHA[category];
}

/** What is left of the scene under an untinted overlay tile: the city steps back while an overlay is on. */
export const SCENE_DIM = 0.7;

/**
 * Turns a straight RGBA tint at out[o..o+3] into what the premultiplied pass needs so that the
 * screen shows `alpha · tint + (1 − alpha) · dim · scene`: the shader writes `rgb · a'` and the
 * blend keeps `(1 − a')` of the scene, so `a' = 1 − (1 − alpha) · dim` and `rgb = alpha · tint / a'`.
 */
export function dimmedOver(out: Float32Array, o: number, dim: number): void {
  const alpha = out[o + 3] ?? 0;
  const a = 1 - (1 - alpha) * dim;
  const k = a > 0 ? alpha / a : 0;
  out[o] = (out[o] ?? 0) * k;
  out[o + 1] = (out[o + 1] ?? 0) * k;
  out[o + 2] = (out[o + 2] ?? 0) * k;
  out[o + 3] = a;
}
