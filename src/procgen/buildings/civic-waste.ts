// Recycling center and incinerator (2×2, art/parks-waste.png). Recycling: a green sawtooth hall, a
// canopy over three coloured containers, the recycling sign, a small office. Incinerator: a brick
// hall with a tipping bay and a waste bunker, a concrete annex and a tall striped stack — its top is
// exported, because the renderer puffs smoke out of it while the plant works (P2-08).

import { boxWalls, type Rgb, type Vec3 } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { hedge, plate, recycleEmblem } from './civic-parts.ts';
import { highWindows, ribs, sawtoothRoof } from './industrial-parts.ts';
import { door, facade, flatRoof, lot, patch, pipe, roofClutter, stack, tree, bush } from './parts.ts';

const RECYCLE_GREEN = hex(0x8fa88a);
const BIN_COLORS: readonly Rgb[] = [hex(0x3f7fbf), hex(0xe0b33a), hex(0x4f9a5a)];
const GARBAGE: readonly Rgb[] = [hex(0x4a4d52), hex(0x6b5a48), hex(0x8a7b62), hex(0x3d4247), hex(0xa58b72), hex(0x5f6b63)];

/** Open skip: walls in `color`, a dark inside with a little waste showing. */
function container(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h: number, color: Rgb): void {
  const t = 0.012;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, color, { top: null });
  ctx.b.rect({ o: [x0 + t, LOT_TOP + h * 0.6, z0 + t], u: [x1 - x0 - 2 * t, 0, 0], v: [0, 0, z1 - z0 - 2 * t] }, COMMON.frameDark);
  ctx.b.box(x0, LOT_TOP + h - 0.008, z0, x1, LOT_TOP + h, z0 + t, shade(color, 0.85), { top: shade(color, 1.1) });
  ctx.b.box(x0, LOT_TOP + h - 0.008, z1 - t, x1, LOT_TOP + h, z1, shade(color, 0.85), { top: shade(color, 1.1) });
}

function recyclingCenter(ctx: Ctx): void {
  lot(ctx, 'paved');
  const s = ctx.size;
  // Main hall: green ribbed walls under a sawtooth roof with skylights.
  const hx0 = 0.52;
  const hx1 = s - MARGIN - 0.06;
  const hz0 = 0.86;
  const hz1 = s - MARGIN - 0.08;
  const hh = 0.5;
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, RECYCLE_GREEN, { top: null });
  const walls = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
  walls.forEach((w, i) => {
    ribs(ctx, w, 0.07, shade(RECYCLE_GREEN, 0.86));
    if (i !== 0) highWindows(ctx, w, hh, 5);
  });
  sawtoothRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, 3, rand(ctx, 0.16, 0.2), hex(0x7a8288));
  // The sign above the office, clear of the canopy.
  plate(ctx, walls[0], hx1 - hx0 - 0.2, 0.28, 0.18, hex(0x3c9a5f), recycleEmblem(ctx));
  // Canopy over the drop-off: three skips in blue, yellow and green.
  const cz0 = 0.4;
  const ch = LOT_TOP + 0.3;
  ctx.b.box(0.16, ch, cz0, 1.5, ch + 0.025, hz0, hex(0xb9bcbf), { top: hex(0x9fa4a8) });
  for (const x of [0.18, 0.84, 1.47]) ctx.b.box(x, LOT_TOP, cz0 + 0.01, x + 0.018, ch, cz0 + 0.028, COMMON.metalDark);
  BIN_COLORS.forEach((color, i) => container(ctx, 0.24 + i * 0.4, cz0 + 0.12, 0.56 + i * 0.4, hz0 - 0.06, 0.13, color));
  // Office at the front right.
  const ox0 = 1.52;
  const ox1 = s - MARGIN - 0.04;
  const oz0 = 0.28;
  const oz1 = 0.8;
  const oh = 0.3;
  ctx.b.box(ox0, LOT_TOP, oz0, ox1, LOT_TOP + oh, oz1, COMMON.concrete, { top: null });
  const office = boxWalls(ox0, LOT_TOP, oz0, ox1, LOT_TOP + oh, oz1);
  const gap = door(ctx, office[0], 0.12, 0.08, 0.14, ctx.scheme.door);
  facade(ctx, office[0], { floors: 1, floorH: oh, density: 6, fillY: 0.4, door: gap, frame: ctx.scheme.trim });
  facade(ctx, office[1], { floors: 1, floorH: oh, density: 6, fillY: 0.4, frame: ctx.scheme.trim });
  flatRoof(ctx, ox0, oz0, ox1, oz1, LOT_TOP + oh, COMMON.concreteDark);
  roofClutter(ctx, ox0 + 0.05, oz0 + 0.05, ox1 - 0.05, oz1 - 0.05, LOT_TOP + oh, 1);
  // Yard: asphalt lane with hatching, a little green.
  patch(ctx, 0.16, MARGIN, 1.5, cz0, COMMON.asphalt);
  for (let i = 0; i < 4; i++) patch(ctx, 1.2 + i * 0.06, 0.1, 1.23 + i * 0.06, 0.3, COMMON.hazard, 0.004);
  tree(ctx, 0.24, 1.6, rand(ctx, 0.38, 0.46));
  hedge(ctx, 0.12, 1.05, 0.4, 1.12);
  bush(ctx, 1.62, 0.16, 0.06);
}

/** The stack's foot, radius and height by variant (no RNG: the renderer needs its top). */
const STACK = { x: 1.56, z: 1.44, r: 0.105 } as const;
function stackHeight(variant: number): number {
  return (variant >>> 0) % 2 === 0 ? 3.45 : 3.95;
}

/**
 * Top centre of the incinerator stack in the building's local frame (footprint [0, 2]², front −Z):
 * where smoke leaves it. The renderer turns it with the building.
 */
export function incineratorStackTop(variant: number): Vec3 {
  return [STACK.x, LOT_TOP + stackHeight(variant), STACK.z];
}

function incinerator(ctx: Ctx): void {
  lot(ctx, 'paved');
  const brick = ctx.scheme.wall;
  // Apron with guide lines in front of the tipping bay.
  patch(ctx, 0.2, MARGIN, 1.3, 0.56, COMMON.asphalt);
  for (const x of [0.42, 1.06]) patch(ctx, x - 0.006, 0.1, x + 0.006, 0.36, COMMON.hazard, 0.004);
  // Main hall.
  const hx0 = 0.18;
  const hx1 = 1.32;
  const hz0 = 0.56;
  const hz1 = 1.62;
  const hh = rand(ctx, 0.76, 0.84);
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, brick, { top: null });
  boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1).forEach((w, i) => {
    if (i !== 0) highWindows(ctx, w, hh, 6);
  });
  flatRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, ctx.scheme.trim);
  roofClutter(ctx, hx0 + 0.1, hz0 + 0.1, hx1 - 0.15, hz1 - 0.2, LOT_TOP + hh, 3);
  ctx.b.box(0.32, LOT_TOP + hh, 1.2, 0.86, LOT_TOP + hh + 0.1, 1.42, COMMON.metal, { top: shade(COMMON.metal, 1.08) });
  // Tipping bay: a concrete portal around a dark opening, the bunker of waste in front of it.
  const bw0 = 0.2;
  const bw1 = 0.94;
  const bh = 0.44;
  ctx.b.rect({ o: [hx0 + bw0, LOT_TOP, hz0 - 0.004], u: [bw1 - bw0, 0, 0], v: [0, bh, 0] }, hex(0x2a2b2d));
  ctx.b.box(hx0 + bw0 - 0.05, LOT_TOP, hz0 - 0.04, hx0 + bw0, LOT_TOP + bh + 0.05, hz0, COMMON.concrete);
  ctx.b.box(hx0 + bw1, LOT_TOP, hz0 - 0.04, hx0 + bw1 + 0.05, LOT_TOP + bh + 0.05, hz0, COMMON.concrete);
  ctx.b.box(hx0 + bw0 - 0.05, LOT_TOP + bh, hz0 - 0.04, hx0 + bw1 + 0.05, LOT_TOP + bh + 0.06, hz0, COMMON.concrete);
  const kx0 = hx0 + bw0 + 0.06;
  const kx1 = hx0 + bw1 - 0.06;
  ctx.b.box(kx0, LOT_TOP, 0.4, kx1, LOT_TOP + 0.07, hz0 - 0.04, COMMON.concreteDark, { top: hex(0x3a3633) });
  for (let i = 0; i < 9; i++) {
    const x = kx0 + 0.04 + ((kx1 - kx0 - 0.08) * i) / 8;
    const z = rand(ctx, 0.44, hz0 - 0.08);
    const r = rand(ctx, 0.025, 0.04);
    ctx.b.pyramid(x - r, z - r, x + r, z + r, LOT_TOP + 0.06, rand(ctx, 0.03, 0.05), pick(ctx, GARBAGE));
  }
  // Concrete annex with louvres and a door.
  const ax0 = hx1;
  const ax1 = 1.86;
  const az0 = 0.46;
  const az1 = style(ctx, 2) === 0 ? 1.12 : 1.22;
  const ah = 0.46;
  ctx.b.box(ax0, LOT_TOP, az0, ax1, LOT_TOP + ah, az1, COMMON.concrete, { top: null });
  const annex = boxWalls(ax0, LOT_TOP, az0, ax1, LOT_TOP + ah, az1);
  door(ctx, annex[0], 0.14, 0.09, 0.15, ctx.scheme.door);
  for (let i = 0; i < 4; i++) {
    ctx.b.rect({ o: [ax0 + 0.28, LOT_TOP + 0.08 + i * 0.04, az0 - 0.004], u: [0.18, 0, 0], v: [0, 0.018, 0] }, COMMON.metalDark);
  }
  flatRoof(ctx, ax0, az0, ax1, az1, LOT_TOP + ah, COMMON.concreteDark);
  // The stack with its flue duct from the hall.
  const sh = stackHeight(ctx.style);
  ctx.b.box(STACK.x - 0.15, LOT_TOP, STACK.z - 0.15, STACK.x + 0.15, LOT_TOP + 0.12, STACK.z + 0.15, COMMON.concreteDark);
  stack(ctx, STACK.x, STACK.z, LOT_TOP + 0.12, LOT_TOP + sh, STACK.r, true);
  pipe(ctx, [hx1, 1.44], [STACK.x - 0.1, 1.44], LOT_TOP + 0.62, 0.04, COMMON.metal);
  ctx.b.box(STACK.x - 0.06, LOT_TOP + 0.12, STACK.z + 0.1, STACK.x + 0.06, LOT_TOP + 0.66, STACK.z + 0.16, COMMON.metalDark);
  // Green.
  tree(ctx, 1.84, 1.8, rand(ctx, 0.34, 0.4));
  tree(ctx, 0.2, 1.82, rand(ctx, 0.36, 0.42));
  hedge(ctx, 1.4, 0.12, 1.9, 0.18);
}

export const CIVIC_WASTE: { recycling_center: Archetype; incinerator: Archetype } = {
  recycling_center: { name: 'recycling center', build: recyclingCenter },
  incinerator: { name: 'incinerator', build: incinerator },
};
