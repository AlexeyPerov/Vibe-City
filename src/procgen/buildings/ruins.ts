// Ruins of proto-4 (P4-06; DECISIONS proto-4 AP-30, answer B3 "в"): what is left of a building the city did not tear
// down itself. Our own shapes, sized by the footprint, never a model of SC4.
// - `explosion` — a power plant (or the waste-to-energy plant) that blew up at the end of its life: a scorched lot,
//   stumps of walls along its edges, heaps of rubble, a toppled stack lying across it, all in soot.
// - `sinkhole` — any building a burst pipe's sinkhole swallowed (R/C/I and every other kind): a crater over the
//   footprint — a dark pit with muddy water at the bottom, a rim of broken slabs and earth, and a wall shard
//   leaning into it.
// Both stay until the player bulldozes them; the generator draws them from the same seed as the building, so one
// ruin keeps its shape.

import { COMMON, hex, mix, shade } from '../palette.ts';
import type { Rgb } from '../mesh-data.ts';
import { LOT_TOP, MARGIN, pick, rand, randInt, type Ctx } from './context.ts';

export type RuinCause = 'explosion' | 'sinkhole';

const SCORCH = hex(0x2a2522);
const ASH = hex(0x5a544e);
const RUBBLE = [hex(0x8d877e), hex(0x77716a), hex(0x6a645c), hex(0x9a8f80)] as const;
const CHAR = hex(0x3a3430);
const EARTH = hex(0x6b5139);
const EARTH_DARK = hex(0x3e2f22);
const MUD = hex(0x4a5a4c);

/** A heap of rubble: a few tilted lumps of debris around (cx, cz), up to `h` high. */
function heap(ctx: Ctx, cx: number, cz: number, r: number, h: number, tint: (c: Rgb) => Rgb): void {
  const lumps = randInt(ctx, 3, 5);
  ctx.b.cone(cx, cz, r, LOT_TOP, LOT_TOP + h * 0.6, 6, tint(pick(ctx, RUBBLE)), rand(ctx, 0, Math.PI));
  for (let k = 0; k < lumps; k++) {
    const a = rand(ctx, 0, Math.PI * 2);
    const d = rand(ctx, 0.2, 0.85) * r;
    const s = rand(ctx, 0.04, 0.09) * Math.max(1, r * 2);
    const x = cx + Math.cos(a) * d;
    const z = cz + Math.sin(a) * d;
    const y = LOT_TOP + rand(ctx, 0, h * 0.4);
    ctx.b.box(x - s, y, z - s * 0.7, x + s, y + s * rand(ctx, 0.8, 1.6), z + s * 0.7, tint(pick(ctx, RUBBLE)));
  }
}

/** A plant that exploded: scorched lot, wall stumps, rubble heaps and a fallen stack. */
function explosionRuin(ctx: Ctx): void {
  const { w, h } = ctx;
  const soot = (c: Rgb): Rgb => shade(mix(c, SCORCH, 0.55), 0.75);
  ctx.b.box(MARGIN, 0, MARGIN, w - MARGIN, LOT_TOP, h - MARGIN, CHAR, { top: ASH });
  // A blackened blast patch in the middle.
  ctx.b.cylinder(w / 2, h / 2, Math.min(w, h) * 0.38, LOT_TOP, LOT_TOP + 0.004, 10, SCORCH);
  // Stumps of the outer walls: broken segments of uneven height, gaps between them.
  const x0 = 0.3;
  const z0 = 0.3;
  const x1 = w - 0.3;
  const z1 = h - 0.3;
  const t = 0.06;
  const segments = (a: number, b: number, place: (s: number, e: number, top: number) => void): void => {
    let s = a;
    while (s < b - 0.05) {
      const len = Math.min(b - s, rand(ctx, 0.25, 0.7));
      if (rand(ctx, 0, 1) < 0.72) place(s, s + len, LOT_TOP + rand(ctx, 0.05, 0.32));
      s += len + rand(ctx, 0.05, 0.2);
    }
  };
  const wall = soot(pick(ctx, RUBBLE));
  segments(x0, x1, (s, e, top) => ctx.b.box(s, LOT_TOP, z0, e, top, z0 + t, wall));
  segments(x0, x1, (s, e, top) => ctx.b.box(s, LOT_TOP, z1 - t, e, top, z1, wall));
  segments(z0, z1, (s, e, top) => ctx.b.box(x0, LOT_TOP, s, x0 + t, top, e, wall));
  segments(z0, z1, (s, e, top) => ctx.b.box(x1 - t, LOT_TOP, s, x1, top, e, wall));
  // Heaps of rubble, more on a bigger lot.
  const heaps = Math.max(2, Math.round(w * h * 0.35));
  for (let k = 0; k < heaps; k++) {
    heap(ctx, rand(ctx, 0.5, w - 0.5), rand(ctx, 0.5, h - 0.5), rand(ctx, 0.22, 0.42), rand(ctx, 0.18, 0.36), soot);
  }
  // A fallen stack lying across the lot (plants of 2×2 and more): a long sooty cylinder on its side.
  if (w * h >= 4) {
    const len = Math.min(w, h) * rand(ctx, 0.55, 0.75);
    const r = rand(ctx, 0.07, 0.11);
    const cz = rand(ctx, h * 0.35, h * 0.65);
    const xs = rand(ctx, 0.3, w - 0.3 - len);
    // Lying along X: drawn as a long box with a rounded look from above (a low-poly log).
    ctx.b.box(xs, LOT_TOP, cz - r, xs + len, LOT_TOP + r * 1.7, cz + r, soot(COMMON.concrete));
    ctx.b.box(xs + len * 0.08, LOT_TOP + r * 1.7, cz - r * 0.6, xs + len * 0.92, LOT_TOP + r * 2, cz + r * 0.6, soot(COMMON.concreteDark));
    // Twisted girders sticking out of a heap.
    for (let k = 0; k < 3; k++) {
      const gx = rand(ctx, 0.5, w - 0.5);
      const gz = rand(ctx, 0.5, h - 0.5);
      const gh = rand(ctx, 0.25, 0.5);
      ctx.b.box(gx - 0.012, LOT_TOP, gz - 0.012, gx + 0.012, LOT_TOP + gh, gz + 0.012, COMMON.metalDark);
      ctx.b.box(gx - 0.012, LOT_TOP + gh - 0.02, gz - 0.012, gx + rand(ctx, 0.08, 0.18), LOT_TOP + gh, gz + 0.012, COMMON.metalDark);
    }
  }
}

/** A sinkhole over the footprint: a pit with muddy water, a rim of earth and broken slabs, a shard leaning in. */
function sinkholeRuin(ctx: Ctx): void {
  const { w, h } = ctx;
  const cx = w / 2;
  const cz = h / 2;
  const r = Math.min(w, h) / 2 - MARGIN * 0.5;
  // Torn ground: earth over the lot, the pit's sloping walls going dark towards the middle (rings of a cone).
  ctx.b.box(MARGIN * 0.5, 0, MARGIN * 0.5, w - MARGIN * 0.5, LOT_TOP, h - MARGIN * 0.5, EARTH_DARK, { top: EARTH });
  const rings = 4;
  for (let k = 0; k < rings; k++) {
    const t = k / rings;
    const ring = r * (0.98 - t * 0.62);
    ctx.b.cylinder(cx, cz, ring, LOT_TOP, LOT_TOP + 0.002 + k * 0.001, 12, mix(EARTH, EARTH_DARK, 0.25 + t * 0.7));
  }
  // Muddy water at the bottom.
  ctx.b.cylinder(cx, cz, r * 0.32, LOT_TOP, LOT_TOP + 0.007, 10, MUD);
  // The rim: broken slabs and clods tipped towards the pit.
  const pieces = Math.max(6, Math.round(10 * Math.min(w, h)));
  for (let k = 0; k < pieces; k++) {
    const a = (k / pieces) * Math.PI * 2 + rand(ctx, -0.2, 0.2);
    const s = rand(ctx, 0.04, 0.09) * Math.max(1, Math.min(w, h) * 0.7);
    // Inside the footprint: the piece's own half size off the rim.
    const d = (r - s) * rand(ctx, 0.82, 1.0);
    const x = cx + Math.cos(a) * d;
    const z = cz + Math.sin(a) * d;
    const y = LOT_TOP + rand(ctx, 0, 0.02);
    ctx.b.box(x - s, y, z - s * 0.6, x + s, y + s * rand(ctx, 0.5, 1.1), z + s * 0.6, pick(ctx, [...RUBBLE, EARTH]));
  }
  // A shard of wall leaning into the pit (sloped prism).
  const sx = cx + r * 0.35;
  ctx.b.prism(sx - 0.05, cz - r * 0.3, sx + 0.12, cz + r * 0.3, LOT_TOP, Math.min(0.35, r * 0.4), pick(ctx, RUBBLE), 'z');
  // A loose pipe end in the pit (the burst pipe).
  ctx.b.box(cx - r * 0.5, LOT_TOP + 0.004, cz - 0.018, cx - r * 0.1, LOT_TOP + 0.04, cz + 0.018, COMMON.metalDark);
}

/** The ruin of a building by its cause (see the header). */
export function ruinSite(ctx: Ctx, cause: RuinCause): void {
  if (cause === 'explosion') explosionRuin(ctx);
  else sinkholeRuin(ctx);
}

/** The height of a ruin: low debris, under the height of every building. */
export const RUIN_HEIGHT = 0.6;
