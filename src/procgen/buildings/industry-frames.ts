// Industry on the lots of proto-5 (P5-02): sheds and halls that fill a deep lot (2×2 up to 4×6), a small office at the
// road, a yard with trucks and crates, chimneys that rise with the stage — a simple look until the final art (P5-07).
// The lot is the generator's own frame: `w` along the front (−Z, the road), `h` deep. Stage 1 is a workshop yard,
// stage 2 a factory with a sawtooth hall and a stack, stage 3 works with big halls, tanks, silos and tall stacks.

import { boxWalls, type Rgb } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { chainFence, rollDoor, sawtoothRoof, shed, truck } from './industrial-parts.ts';
import { crates, flatRoof, lot, patch, pipe, stack, tank, facade } from './parts.ts';
import { carPark } from './zone-frames.ts';

/** Two-floor office at the road: windows, a door and a flat roof. */
function office(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number): number {
  const fh = 0.19;
  const top = LOT_TOP + floors * fh;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, pick(ctx, PALETTES.I.wallsAlt), { top: COMMON.concreteDark });
  const walls = boxWalls(x0, LOT_TOP, z0, x1, top, z1);
  walls.forEach((wall) => facade(ctx, wall, { floors, floorH: fh, density: 5, fillX: 0.6, fillY: 0.5 }));
  flatRoof(ctx, x0, z0, x1, z1, top, ctx.scheme.trim);
  return top;
}

/** A hall with a gable, flat or sawtooth roof and roll-up doors on its front; returns its eaves height. */
function hall(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h: number, kind: 'gable' | 'flat' | 'sawtooth'): number {
  const roof = kind === 'gable' ? ((x1 - x0) >= (z1 - z0) ? 'gable-x' : 'gable-z') : 'flat';
  const s = shed(ctx, { x0, z0, x1, z1, h, roof, roofH: Math.min(0.2, (Math.min(x1 - x0, z1 - z0)) * 0.18), ribs: (x1 - x0) * (z1 - z0) < 3 });
  if (kind === 'sawtooth') {
    const teeth = Math.max(2, Math.min(8, Math.round((z1 - z0) / 0.3)));
    sawtoothRoof(ctx, x0, z0, x1, z1, s.top, teeth, 0.1, ctx.scheme.roof);
  }
  const doors = Math.max(1, Math.min(4, Math.round((x1 - x0) / 0.6)));
  for (let i = 0; i < doors; i++) rollDoor(ctx, s.walls[0], ((i + 0.5) * (x1 - x0)) / doors, 0.14, Math.min(0.2, h * 0.6), ctx.scheme.accent);
  return s.top;
}

/** A truck at (x, z) turned by `turns` (`truck`), left out where it would stick out of the lot (a shallow debug lot). */
function parkedTruck(ctx: Ctx, x: number, z: number, turns: number, trailer?: Rgb): void {
  const [hx, hz] = turns % 2 === 0 ? [0.14, 0.04] : [0.04, 0.14];
  const lo = MARGIN + 0.01;
  if (x - hx < lo || z - hz < lo || x + hx > ctx.w - lo || z + hz > ctx.h - lo) return;
  truck(ctx, x, z, turns, trailer);
}

/** A row of silos along X at depth `z`, from `x` to the right; returns the top. */
function silos(ctx: Ctx, x: number, z: number, n: number, r: number, h: number): number {
  const color = pick(ctx, [COMMON.concrete, COMMON.white, COMMON.metal]);
  for (let i = 0; i < n; i++) {
    const cx = x + r + i * (2 * r + 0.015);
    ctx.b.cylinder(cx, z, r, LOT_TOP, LOT_TOP + h, 8, color, { top: null });
    ctx.b.cone(cx, z, r, LOT_TOP + h, LOT_TOP + h + r * 0.5, 8, shade(color, 0.85));
  }
  return LOT_TOP + h + r * 0.5;
}

/** Stage 1: a workshop yard — a shed or two at the back, an office at the road, trucks and crates, a fence. */
function workshopYard(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const { w, h } = ctx;
  const x0 = 0.14;
  const x1 = w - 0.14;
  const z1 = h - 0.14;
  const hd = Math.min(h * rand(ctx, 0.45, 0.6), 2.2);
  const split = w >= 3 && chance(ctx, 0.6);
  const hz0 = z1 - hd;
  const kind = style(ctx, 2) === 0 ? 'gable' : 'flat';
  const eaves = rand(ctx, 0.32, 0.45);
  if (split) {
    const mid = x0 + (x1 - x0) * rand(ctx, 0.45, 0.6);
    hall(ctx, x0, hz0, mid - 0.05, z1, eaves, kind);
    hall(ctx, mid + 0.05, hz0 + rand(ctx, 0, 0.3), x1, z1, eaves * rand(ctx, 0.8, 1), kind);
  } else {
    hall(ctx, x0, hz0, x1, z1, eaves, kind);
  }
  const ow = Math.min(0.7, (x1 - x0) * 0.35);
  const left = chance(ctx, 0.5);
  const ox0 = left ? x0 : x1 - ow;
  const floors = randInt(ctx, 1, 2);
  if (hz0 - 0.3 > 0.15) office(ctx, ox0, 0.2, ox0 + ow, 0.2 + Math.min(0.45, hz0 - 0.3), floors);
  patch(ctx, left ? ox0 + ow + 0.1 : x0, MARGIN + 0.02, left ? x1 : ox0 - 0.1, hz0 - 0.06, COMMON.asphalt);
  parkedTruck(ctx, (x0 + x1) / 2 + (left ? 0.3 : -0.3), hz0 - 0.22, 1);
  crates(ctx, left ? x1 - 0.15 : x0 + 0.15, hz0 - 0.15, randInt(ctx, 2, 4));
  chainFence(ctx, MARGIN + 0.01, MARGIN + 0.01, w - MARGIN - 0.01, h - MARGIN - 0.01, left ? [ox0 + ow + 0.1, x1 - 0.2] : [x0 + 0.2, ox0 - 0.1]);
  if (chance(ctx, 0.5)) stack(ctx, left ? x1 - 0.12 : x0 + 0.12, z1 - 0.12, LOT_TOP + eaves, Math.min(ctx.maxHeight - 0.05, rand(ctx, 0.8, 1.1)), 0.035, false);
}

/** Stage 2: a factory — a sawtooth hall over most of the lot, an office, a stack and tanks. */
function factory(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const { w, h } = ctx;
  const x0 = 0.14;
  const x1 = w - 0.14;
  const z1 = h - 0.14;
  const hz0 = Math.min(0.8, h * 0.3);
  const hx1 = x1 - Math.min(0.9, (x1 - x0) * rand(ctx, 0.25, 0.35));
  const eaves = rand(ctx, 0.45, 0.6);
  const top = hall(ctx, x0, hz0, hx1, z1, eaves, style(ctx, 2) === 0 ? 'sawtooth' : 'gable');
  const ow = Math.min(0.9, (hx1 - x0) * 0.5);
  if (hz0 - 0.1 > 0.35) office(ctx, x0, 0.18, x0 + ow, hz0 - 0.1, 2);
  // Tanks and a stack in the side yard.
  const yx = (hx1 + x1) / 2;
  const r = Math.min(0.16, (x1 - hx1) * 0.3);
  const tanks = Math.max(1, Math.min(3, Math.floor((z1 - hz0) / (2 * r + 0.15))));
  for (let i = 0; i < tanks; i++) tank(ctx, yx, z1 - r - 0.05 - i * (2 * r + 0.1), r, LOT_TOP, rand(ctx, 0.25, 0.4), pick(ctx, [COMMON.white, COMMON.metal]));
  const sh = Math.min(ctx.maxHeight - 0.05, rand(ctx, 1.4, 2.2));
  stack(ctx, Math.min(hx1 - 0.15, x0 + (hx1 - x0) * rand(ctx, 0.5, 0.85)), (hz0 + z1) / 2, top, sh, rand(ctx, 0.045, 0.06));
  patch(ctx, x0 + ow + 0.08, MARGIN + 0.02, x1, hz0 - 0.05, COMMON.asphalt);
  parkedTruck(ctx, x0 + ow + 0.4, hz0 - 0.16, 0);
  if (x1 - (x0 + ow) > 1.4) parkedTruck(ctx, x1 - 0.4, hz0 - 0.16, 0, pick(ctx, PALETTES.I.accents));
  crates(ctx, yx, hz0 + 0.12, 3);
}

/** Stage 3: works — two big halls, a process tower, tall stacks, silos or tanks, a pipe run between them. */
function works(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const { w, h } = ctx;
  const x0 = 0.14;
  const x1 = w - 0.14;
  const z1 = h - 0.14;
  const hz0 = Math.min(0.9, h * 0.25);
  const mid = x0 + (x1 - x0) * rand(ctx, 0.55, 0.65);
  const eaves = rand(ctx, 0.65, 0.85);
  const mainTop = hall(ctx, x0, hz0, mid, z1 - (h > 4 ? 0.4 : 0), eaves, style(ctx, 2) === 0 ? 'gable' : 'sawtooth');
  // The process side: a tower, silos or tanks, stacks.
  const px0 = mid + 0.12;
  const tw = Math.min(0.5, (x1 - px0) * 0.5);
  const towerTop = Math.min(ctx.maxHeight - 0.4, LOT_TOP + rand(ctx, 1.1, 1.5));
  ctx.b.box(px0, LOT_TOP, hz0, px0 + tw, towerTop, hz0 + tw, pick(ctx, PALETTES.I.wallsAlt), { top: ctx.scheme.roof });
  flatRoof(ctx, px0, hz0, px0 + tw, hz0 + tw, towerTop, ctx.scheme.trim);
  const r = Math.min(0.14, (x1 - px0) / 6);
  if (style(ctx, 3) === 2) silos(ctx, px0, z1 - r - 0.05, Math.max(1, Math.floor((x1 - px0) / (2 * r + 0.015))), r, rand(ctx, 0.9, 1.3));
  else for (let i = 0; i < 2; i++) tank(ctx, x1 - r - 0.05 - i * (2 * r + 0.08), z1 - r - 0.08, r, LOT_TOP, rand(ctx, 0.35, 0.5), pick(ctx, [COMMON.white, COMMON.metal, ctx.scheme.wall]));
  const stacks = randInt(ctx, 1, 2);
  for (let i = 0; i < stacks; i++) {
    const sx = Math.min(x1 - 0.1, px0 + tw + 0.12 + i * 0.22);
    stack(ctx, sx, hz0 + tw / 2, LOT_TOP, Math.min(ctx.maxHeight - 0.05, rand(ctx, 2.4, 3.2) - i * 0.4), rand(ctx, 0.06, 0.08));
  }
  // Pipes from the tower over the yard into the hall.
  const py = Math.min(mainTop, towerTop) - 0.12;
  pipe(ctx, [mid, hz0 + tw * 0.3], [px0, hz0 + tw * 0.3], py, 0.016, COMMON.metal);
  pipe(ctx, [mid, hz0 + tw * 0.6], [px0, hz0 + tw * 0.6], py - 0.06, 0.012, ctx.scheme.accent);
  if (h > 4) {
    patch(ctx, x0, z1 - 0.36, mid, z1, COMMON.asphalt);
    crates(ctx, x0 + 0.2, z1 - 0.18, 3);
  }
  carPark(ctx, x0, MARGIN + 0.04, mid, hz0 - 0.08, 6);
  parkedTruck(ctx, px0 + 0.3, hz0 - 0.18, 0, pick(ctx, PALETTES.I.accents));
}

/** Industrial lot archetypes by stage, index 0 = stage 1. */
export const I_LOTS: readonly (readonly Archetype[])[] = [
  [{ name: 'workshop yard', build: workshopYard }],
  [{ name: 'factory', build: factory }],
  [{ name: 'works', build: works }],
];
