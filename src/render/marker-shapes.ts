// Shapes of the facility status markers (P2-08): a pin with a dark rim, a coloured body and a glyph —
// a road, a lightning bolt, a drop, a crossed-out coin, a picket sign (a strike, P3-12), an exclamation
// mark. Flat MeshData in the XY plane (the pin's tip at the origin, up is +Y), turned to face the camera
// by a billboard matrix. The "dark" badge of a building in a blackout (P3-12) is a smaller round badge
// without a tip — a struck-out bolt on night blue — so a city full of them reads as one state, not as
// many facility problems. Babylon-free, so the shapes are unit-tested.

import type { MeshData } from '../procgen/mesh-data.ts';
import type { MarkerKind } from './facility-status.ts';

type Rgb = readonly [number, number, number];
type Point = readonly [number, number];

function rgb(hex: number): Rgb {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}

const RIM = rgb(0x1f2328);
const RED = rgb(0xd9473b);
const GREY = rgb(0x5b646d);
const AMBER = rgb(0xf2a73a);
const WHITE = rgb(0xffffff);
const YELLOW = rgb(0xffd23f);
const WATER = rgb(0x8fd3ff);
const ASPHALT = rgb(0x3a3f45);
const INK = rgb(0x2b2f33);
/** Strike: a violet body, apart from the red needs, the grey coin and the amber overload for every colour vision. */
const VIOLET = rgb(0x7a4cc9);
const SIGN = rgb(0xfdf6e3);
const STICK = rgb(0xc9a86a);
/**
 * The utilities' markers (P4-06), apart from the others and from each other for every colour vision: worn out — a dark
 * rust with a pale cracked plate; polluted water — a teal with a muddy-brown drop; a broken pipe — a pale water blue
 * with a navy pipe cut in two.
 */
const RUST = rgb(0x5a3218);
const PLATE = rgb(0xf1e4d0);
const MURK = rgb(0x1aa39a);
const MUD = rgb(0x3b2a12);
const PIPE_BLUE = rgb(0x8ee0f0);
const PIPE_INK = rgb(0x1b2f6b);
/** The dark badge: night blue with a dim bolt struck out in red. */
const NIGHT = rgb(0x1f2f57);
const DIM_BOLT = rgb(0xf2c94c);

/** Body centre and radius; the tip is at the origin. */
export const MARKER_CENTER = 1.75;
const BODY = 1;
const RIM_WIDTH = 0.16;
/** Height of the whole pin, rim included (the renderer scales it to a pixel size). */
export const MARKER_HEIGHT = MARKER_CENTER + BODY + RIM_WIDTH;

/** Body colour by marker: the three missing needs red, no funding grey, a strike violet, overload amber. */
export const MARKER_COLORS: Readonly<Record<MarkerKind, Rgb>> = {
  no_road: RED,
  no_power: RED,
  no_water: RED,
  unfunded: GREY,
  strike: VIOLET,
  worn: RUST,
  polluted: MURK,
  pipe_broken: PIPE_BLUE,
  overloaded: AMBER,
};

/** Main glyph colour by marker (the colour-vision tests keep it apart from the body). */
export const GLYPH_COLORS: Readonly<Record<MarkerKind, Rgb>> = {
  no_road: ASPHALT,
  no_power: YELLOW,
  no_water: WATER,
  unfunded: YELLOW,
  strike: SIGN,
  worn: PLATE,
  polluted: MUD,
  pipe_broken: PIPE_INK,
  overloaded: INK,
};

class Flat {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];

  /** Convex polygon (any winding: the material draws both sides), fanned from its first point. */
  polygon(points: readonly Point[], color: Rgb, dy = MARKER_CENTER): void {
    const base = this.positions.length / 3;
    for (const [x, y] of points) {
      this.positions.push(x, y + dy, 0);
      this.colors.push(color[0], color[1], color[2], 1);
    }
    for (let i = 1; i + 1 < points.length; i++) this.indices.push(base, base + i, base + i + 1);
  }

  circle(cx: number, cy: number, r: number, sides: number, color: Rgb, dy = MARKER_CENTER): void {
    this.polygon(
      Array.from({ length: sides }, (_, i): Point => {
        const a = Math.PI / sides + (i / sides) * Math.PI * 2;
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      }),
      color,
      dy,
    );
  }

  rect(x0: number, y0: number, x1: number, y1: number, color: Rgb): void {
    this.polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], color);
  }

  build(): MeshData {
    const n = this.positions.length / 3;
    const normals = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) normals[i * 3 + 2] = -1;
    return {
      positions: new Float32Array(this.positions),
      normals,
      colors: new Float32Array(this.colors),
      indices: new Uint32Array(this.indices),
    };
  }
}

function glyph(f: Flat, kind: MarkerKind): void {
  switch (kind) {
    case 'no_road':
      f.polygon([[-0.58, -0.66], [0.58, -0.66], [0.24, 0.7], [-0.24, 0.7]], ASPHALT);
      for (const [y0, y1, w] of [[-0.52, -0.22, 0.07], [-0.04, 0.2, 0.055], [0.36, 0.56, 0.04]] as const) f.rect(-w, y0, w, y1, WHITE);
      break;
    case 'no_power':
      f.polygon([[-0.34, 0.04], [0.08, 0.04], [0.42, 0.78], [0.02, 0.78]], YELLOW);
      f.polygon([[-0.22, -0.82], [0.38, 0.14], [-0.1, 0.14]], YELLOW);
      break;
    case 'no_water':
      f.circle(0, -0.18, 0.44, 10, WATER);
      f.polygon([[-0.38, -0.02], [0.38, -0.02], [0, 0.8]], WATER);
      break;
    case 'unfunded':
      f.circle(0, 0, 0.6, 10, YELLOW);
      f.circle(0, 0, 0.42, 10, rgb(0xe8b62c));
      f.polygon([[-0.66, 0.5], [-0.5, 0.66], [0.66, -0.5], [0.5, -0.66]], RED);
      break;
    case 'strike':
      // A picket sign: a board with two lines of slogan on a stick.
      f.rect(-0.08, -0.74, 0.08, 0.02, STICK);
      f.rect(-0.62, -0.02, 0.62, 0.64, SIGN);
      f.rect(-0.46, 0.38, 0.46, 0.5, INK);
      f.rect(-0.34, 0.12, 0.34, 0.24, INK);
      break;
    case 'worn':
      // A plate cracked across: two halves with a jagged gap.
      f.polygon([[-0.6, -0.55], [0.05, -0.55], [-0.1, -0.05], [0.12, 0.1], [-0.06, 0.6], [-0.6, 0.6]], PLATE);
      f.polygon([[0.2, -0.55], [0.6, -0.55], [0.6, 0.6], [0.1, 0.6], [0.28, 0.12], [0.06, -0.04]], PLATE);
      break;
    case 'polluted':
      // A muddy drop with a dark smudge.
      f.circle(0, -0.18, 0.44, 10, MUD);
      f.polygon([[-0.38, -0.02], [0.38, -0.02], [0, 0.8]], MUD);
      f.circle(0.1, -0.24, 0.16, 6, MURK);
      break;
    case 'pipe_broken':
      // A pipe cut in two, its ends tilted apart.
      f.polygon([[-0.72, -0.18], [-0.1, -0.1], [-0.12, 0.2], [-0.72, 0.18]], PIPE_INK);
      f.polygon([[0.12, -0.24], [0.72, -0.18], [0.72, 0.18], [0.1, 0.06]], PIPE_INK);
      f.polygon([[-0.04, 0.3], [0.04, 0.3], [0.12, 0.62], [-0.12, 0.62]], PIPE_INK);
      break;
    case 'overloaded':
      f.polygon([[-0.14, -0.12], [0.14, -0.12], [0.18, 0.74], [-0.18, 0.74]], INK);
      f.rect(-0.15, -0.66, 0.15, -0.36, INK);
      break;
  }
}

/** Radius of the dark badge's body; with its rim the badge is `BADGE_HEIGHT` tall, its bottom at the origin. */
const BADGE_BODY = 0.7;
export const BADGE_HEIGHT = 2 * (BADGE_BODY + RIM_WIDTH);
/** Body and glyph colours of the dark badge (colour-vision tests). */
export const BADGE_COLORS = { body: NIGHT, glyph: DIM_BOLT, slash: RED } as const;

/** The badge of a building left dark by a blackout: a round night-blue badge with a struck-out bolt, ≤ 30 triangles. */
export function darkBadgeMesh(): MeshData {
  const f = new Flat();
  const c = BADGE_BODY + RIM_WIDTH;
  f.circle(0, 0, c, 8, RIM, c);
  f.circle(0, 0, BADGE_BODY, 8, NIGHT, c);
  const s = 0.62;
  f.polygon([[-0.34 * s, 0.04 * s], [0.08 * s, 0.04 * s], [0.42 * s, 0.78 * s], [0.02 * s, 0.78 * s]], DIM_BOLT, c);
  f.polygon([[-0.22 * s, -0.82 * s], [0.38 * s, 0.14 * s], [-0.1 * s, 0.14 * s]], DIM_BOLT, c);
  f.polygon([[-0.5, 0.4], [-0.4, 0.5], [0.5, -0.4], [0.4, -0.5]], RED, c);
  return f.build();
}

/** The marker of `kind`: rim, body, tip and glyph, ≤ 40 triangles. */
export function markerMesh(kind: MarkerKind): MeshData {
  const f = new Flat();
  const color = MARKER_COLORS[kind];
  const tip = (r: number, c: Rgb): void => f.polygon([[-0.5 * r, -0.72], [0.5 * r, -0.72], [0, -MARKER_CENTER - 0.06 * (r - 1) * 4]], c);
  f.circle(0, 0, BODY + RIM_WIDTH, 8, RIM);
  tip(1.25, RIM);
  f.circle(0, 0, BODY, 8, color);
  tip(1, color);
  glyph(f, kind);
  return f.build();
}
