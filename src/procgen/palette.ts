// Colour palettes for procedural buildings (GAME_DESIGN §13) and colour helpers.
// R: warm pastel walls and pitched terracotta/grey roofs; C: light stone and blue-teal glass with
// bright awnings and signs; I: corrugated greys and tans with safety-yellow/orange accents.

import { fork, nextInt, type RngState } from '../core/rng.ts';
import type { Rgb } from './mesh-data.ts';

/** `0xRRGGBB` → RGB in [0, 1]. */
export function hex(value: number): Rgb {
  return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Multiplies every component by `k`, clamped to [0, 1]. */
export function shade(c: Rgb, k: number): Rgb {
  return [clamp01(c[0] * k), clamp01(c[1] * k), clamp01(c[2] * k)];
}

export function luma(c: Rgb): number {
  return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
}

export function desaturate(c: Rgb, t: number): Rgb {
  const l = luma(c);
  return mix(c, [l, l, l], t);
}

const DUST = hex(0x6b5a48);

/** Abandoned look: washed out, dusty and darker. */
export function abandonColor(c: Rgb): Rgb {
  return shade(mix(desaturate(c, 0.62), DUST, 0.22), 0.8);
}

const SOOT = hex(0x2b2724);

/**
 * Burnt-out look (abandoned by a local fire, P2-08): charred and almost black, still a little of the
 * original hue so the building reads as the same one — darker than any dusty abandoned building.
 */
export function burntColor(c: Rgb): Rgb {
  return shade(mix(desaturate(c, 0.75), SOOT, 0.55), 0.62);
}

const RUST = hex(0x8a5534);

/**
 * Age of a plant or water building (P4-06, wear of P4-03): stage 1 (condition below 50 %) — a film of soot and rust;
 * stage 2 (below 10 %) — rusted through and grimy, washed out. The same vertices: only colours change.
 */
export function wearColor(stage: 1 | 2, c: Rgb): Rgb {
  if (stage === 1) return shade(mix(desaturate(c, 0.25), RUST, 0.16), 0.88);
  return shade(mix(desaturate(c, 0.5), mix(RUST, SOOT, 0.4), 0.38), 0.72);
}

const STRAW = hex(0xa39a5e);
const GRIME = hex(0x6d6457);

/**
 * Run-down park (parks funding below 60 %, P3-12): grass and foliage — colours where green leads — dry to straw
 * and olive; paving, water and furniture lose some colour under grime. Still the same park at a glance, and the
 * same vertices: only colours change, so the renderer recolours a drawn park in place.
 */
export function neglectColor(c: Rgb): Rgb {
  const green = c[1] - Math.max(c[0], c[2]);
  if (green > 0.03) return shade(mix(c, STRAW, Math.min(0.78, 0.4 + green * 2.5)), 0.93);
  return shade(mix(desaturate(c, 0.35), GRIME, 0.14), 0.9);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Colours shared by every building type. */
export const COMMON = {
  lawn: hex(0x8ab35e),
  lawnDark: hex(0x66984b),
  hedge: hex(0x4f8a3c),
  leaves: [hex(0x5d9e45), hex(0x6fae4c), hex(0x4c8c3f), hex(0x87b856)],
  trunk: hex(0x7a5a3c),
  path: hex(0xd8cdb6),
  paving: hex(0xb9b4aa),
  asphalt: hex(0x5a5d62),
  paint: hex(0xeeeeea),
  curb: hex(0xc9c5bc),
  concrete: hex(0xb8b5ae),
  concreteDark: hex(0x8f8c86),
  frameLight: hex(0xf3f1ea),
  frameDark: hex(0x3d4247),
  glassR: [hex(0x8fb3cf), hex(0x9dbfd8), hex(0x7fa3c0), hex(0xa9c4d6)],
  glassI: [hex(0x7f98a8), hex(0x8ea7b4), hex(0x6f8796)],
  boarded: [hex(0x6a5038), hex(0x5c4632), hex(0x7a5e42)],
  broken: hex(0x1d1f22),
  doorR: [hex(0x7b4b32), hex(0x3f5f7f), hex(0x8b2f2f), hex(0x2f5d4a), hex(0x5b4636)],
  metal: hex(0xa7adb3),
  metalDark: hex(0x6c7278),
  wood: hex(0xd9b27c),
  woodDark: hex(0xa47b4f),
  orange: hex(0xf08a24),
  water: hex(0x4f9fd6),
  fence: [hex(0xf2efe6), hex(0xd8c3a0), hex(0x8f6b4a)],
  cars: [hex(0xd8473f), hex(0x3f6fd8), hex(0xf2f2f2), hex(0x2d2f33), hex(0xe8c547), hex(0x5fa86b), hex(0x9aa1a8)],
  crates: [hex(0xc49a5e), hex(0x3f7fbf), hex(0xc4553b), hex(0x4f9a5a), hex(0xe0b33a)],
  hazard: hex(0xf2c230),
  red: hex(0xc8402f),
  white: hex(0xf4f3ef),
} as const;

/** Resolved colours of one building. */
export interface Scheme {
  wall: Rgb;
  wallAlt: Rgb;
  roof: Rgb;
  trim: Rgb;
  accent: Rgb;
  glass: Rgb;
  door: Rgb;
}

interface ZonePalette {
  walls: readonly Rgb[];
  wallsAlt: readonly Rgb[];
  roofs: readonly Rgb[];
  trims: readonly Rgb[];
  accents: readonly Rgb[];
  glass: readonly Rgb[];
  doors: readonly Rgb[];
}

export const PALETTES: Record<'R' | 'C' | 'I' | 'utility' | 'civic', ZonePalette> = {
  R: {
    walls: [0xf2e6c9, 0xf3dc8f, 0xf0a98c, 0xa9c8e0, 0xc4dfc0, 0xf4efe4, 0xf5c49c, 0xd9c6e3].map(hex),
    wallsAlt: [0xb5644a, 0xc98f62, 0xd6d0c4, 0x9c6b5a, 0xe2d5b8].map(hex),
    roofs: [0xc0573e, 0x55585e, 0x7a4e37, 0x5d6b7a, 0x9a3f31, 0xb06a3e].map(hex),
    trims: [0xf7f4ec, 0xeae2d2, 0x7b5a43].map(hex),
    accents: [0x6e9e52, 0xd06a4f, 0x4f7fa8, 0xe2b24a].map(hex),
    glass: COMMON.glassR,
    doors: COMMON.doorR,
  },
  C: {
    walls: [0xd9dde2, 0xe5d3b3, 0xf0efea, 0xbfb5a8, 0xa55a45, 0xc8d3d6, 0xe8c9a6].map(hex),
    wallsAlt: [0x9fa9b3, 0x7d8a96, 0xd4cbbd, 0x6b737c].map(hex),
    roofs: [0x8c9196, 0x6e7378, 0xa3a7ab].map(hex),
    trims: [0xf4f4f0, 0x3d4247, 0xbfc5ca].map(hex),
    accents: [0xd9483b, 0x3c9a5f, 0x2f6db5, 0xf2c230, 0xee8a2f, 0xc0407f, 0x2aa6a0].map(hex),
    glass: [0x4f8fb8, 0x3fa3a6, 0x6aa7d1, 0x2f6f99, 0x5bb7b0, 0x4a7fc0].map(hex),
    doors: [0x3d4247, 0x2f6f99].map(hex),
  },
  I: {
    walls: [0x9aa0a6, 0xb4b0a4, 0x8f9a8c, 0xa58b72, 0x7d8791, 0xc7c2b3, 0xb7a58a].map(hex),
    wallsAlt: [0x6f777f, 0x8c7a66, 0x5f6b63, 0xa0a4a8].map(hex),
    roofs: [0x5f6468, 0x4d5257, 0x7a6f63, 0x8a4c3a, 0x6b7f8c].map(hex),
    trims: [0x3d4247, 0x5a5d62, 0xd0cdc5].map(hex),
    accents: [0xe6b422, 0xd9692b, 0x3a6ea5, 0x4e8a55, 0xc8402f].map(hex),
    glass: COMMON.glassI,
    doors: [0x5a6068, 0x7d6a4f, 0x4a5a6a].map(hex),
  },
  utility: {
    walls: [0xc9c3b6, 0xb9a48a, 0xd2cfc6].map(hex),
    wallsAlt: [0x8a5a44, 0x9a9690].map(hex),
    roofs: [0x5f6468, 0x47607a, 0x7a4e37].map(hex),
    trims: [0xf4f3ef, 0x3d4247].map(hex),
    accents: [0xc8402f, 0x2f6db5, 0xe6b422].map(hex),
    glass: COMMON.glassI,
    doors: [0x47607a, 0x5a6068].map(hex),
  },
  // Public buildings (proto-2): each archetype keeps its identity colours (police blue, fire red,
  // hospital white); the scheme only varies brick, trim, glass and doors.
  civic: {
    walls: [0xa95b43, 0xb0654a, 0x9c5440, 0xb87257].map(hex),
    wallsAlt: [0xe9e6de, 0xdcd8ce, 0xd2d6d8].map(hex),
    roofs: [0xb4573c, 0xa34b36, 0x8e5a3f, 0x6b6f74].map(hex),
    trims: [0xf2efe7, 0xe0dbcf].map(hex),
    accents: [0x2f5f9e, 0x3f78b8, 0x2b6a8f].map(hex),
    glass: [0x5f9fbf, 0x6fa9c6, 0x4f8db0, 0x7bb3cc].map(hex),
    doors: [0x3d4247, 0x47607a, 0x5a4636].map(hex),
  },
};

const SCHEME_SALT = 0x5c4e3e;

/**
 * Picks the colours of one building from its seed. The scheme uses its own RNG stream, so
 * geometry tweaks in the generators never reshuffle colours (and vice versa).
 */
export function pickScheme(palette: keyof typeof PALETTES, seed: number): Scheme {
  const rng = fork(seed, SCHEME_SALT);
  const p = PALETTES[palette];
  return {
    wall: pickFrom(rng, p.walls),
    wallAlt: pickFrom(rng, p.wallsAlt),
    roof: pickFrom(rng, p.roofs),
    trim: pickFrom(rng, p.trims),
    accent: pickFrom(rng, p.accents),
    glass: pickFrom(rng, p.glass),
    door: pickFrom(rng, p.doors),
  };
}

export function pickFrom<T>(rng: RngState, items: readonly T[]): T {
  const item = items[nextInt(rng, items.length)];
  if (item === undefined) throw new RangeError('pickFrom: empty list');
  return item;
}
