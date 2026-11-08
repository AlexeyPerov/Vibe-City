// Industrial stages 1-2: workshops, warehouses, a Quonset hut, yards, sawtooth halls, depots.

import { boxWalls } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { chainFence, highWindows, rollDoor, sawtoothRoof, shed, truck, vault } from './industrial-parts.ts';
import { crates, door, facade, flatRoof, lot, patch, pipe, stack, tank } from './parts.ts';

function accent(ctx: Ctx): readonly [number, number, number] {
  return ctx.scheme.accent;
}

/** Small office annex with windows and a door on its front. */
function office(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number): number {
  const fh = 0.16;
  const top = LOT_TOP + floors * fh;
  const wall = pick(ctx, PALETTES.I.wallsAlt);
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, wall, { top: null });
  const walls = boxWalls(x0, LOT_TOP, z0, x1, top, z1);
  const gap = door(ctx, walls[0], (x1 - x0) * 0.3, 0.05, 0.11, ctx.scheme.door);
  walls.forEach((w, i) => facade(ctx, w, { floors, floorH: fh, density: 9, fillX: 0.6, fillY: 0.45, door: i === 0 ? gap : undefined }));
  flatRoof(ctx, x0, z0, x1, z1, top, shade(wall, 0.8));
  return top;
}

function workshop(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const w = rand(ctx, 0.46, 0.56);
  const d = rand(ctx, 0.38, 0.46);
  const officeLeft = style(ctx, 2) === 0;
  const x0 = officeLeft ? rand(ctx, 0.3, 0.38) : rand(ctx, 0.1, 0.16);
  const z0 = 0.2;
  const h = rand(ctx, 0.24, 0.3);
  const { walls } = shed(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, h, roof: 'gable-z', roofH: rand(ctx, 0.1, 0.14) });
  rollDoor(ctx, walls[0], w * 0.5, w * 0.46, h * 0.72, accent(ctx));
  const ox = officeLeft ? x0 - 0.2 : x0 + w + 0.02;
  office(ctx, ox, z0, ox + 0.18, z0 + 0.18, 1);
  crates(ctx, ox + 0.09, z0 + 0.32, randInt(ctx, 2, 3));
  patch(ctx, x0 + w * 0.2, MARGIN, x0 + w * 0.8, z0, COMMON.asphalt);
  chainFence(ctx, MARGIN + 0.01, 0.7, 1 - MARGIN - 0.01, 1 - MARGIN - 0.01, null);
  for (let i = 0; i < 3; i++) ctx.b.cylinder(0.2 + i * 0.07, 0.82, 0.025, LOT_TOP, LOT_TOP + 0.06, 6, pick(ctx, COMMON.crates));
}

function warehouse(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const w = rand(ctx, 0.72, 0.8);
  const d = rand(ctx, 0.38, 0.44);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.44, 0.48);
  const h = rand(ctx, 0.26, 0.3);
  const { walls } = shed(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, h, roof: 'gable-x', roofH: 0.06 });
  const bays = 2 + style(ctx, 2);
  for (let i = 0; i < bays; i++) rollDoor(ctx, walls[0], (w * (i + 0.5)) / bays, 0.13, h * 0.6, COMMON.metal);
  ctx.b.box(x0, LOT_TOP, z0 - 0.06, x0 + w, LOT_TOP + 0.04, z0, COMMON.concrete);
  patch(ctx, MARGIN + 0.02, MARGIN + 0.02, 1 - MARGIN - 0.02, z0 - 0.06, COMMON.asphalt);
  const bay = randInt(ctx, 0, bays - 1);
  truck(ctx, x0 + (w * (bay + 0.5)) / bays, z0 - 0.2, 1, pick(ctx, [COMMON.white, accent(ctx)]));
  ctx.b.box(x0 + w - 0.02, LOT_TOP, z0 - 0.002, x0 + w - 0.01, LOT_TOP + h * 0.9, z0 + 0.008, accent(ctx));
}

function quonset(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const len = rand(ctx, 0.56, 0.66);
  const r = rand(ctx, 0.19, 0.23);
  const leanRight = style(ctx, 2) === 0;
  const cx = leanRight ? rand(ctx, 0.42, 0.5) : rand(ctx, 0.5, 0.56);
  const roof = pick(ctx, [COMMON.metal, ...PALETTES.I.roofs]);
  ctx.b.group(() => {
    // Build along X, then turn so the door end faces the front (-Z).
    ctx.b.translate(cx, 0, 0.18 + len / 2).rotateY(1);
    vault(ctx, -len / 2, len / 2, 0, r, LOT_TOP, 7, roof, ctx.scheme.wall);
    const end = { o: [len / 2, LOT_TOP, -r] as const, u: [0, 0, 2 * r] as const, v: [0, r, 0] as const };
    rollDoor(ctx, end, r, r * 0.9, r * 0.7, accent(ctx));
  });
  // Lean-to and yard on either side.
  const lx = leanRight ? cx + r + 0.005 : cx - r - 0.145;
  ctx.b.box(lx, LOT_TOP, 0.3, lx + 0.14, LOT_TOP + 0.14, 0.6, ctx.scheme.wall, { top: shade(ctx.scheme.roof, 0.9) });
  crates(ctx, lx + 0.09, 0.72, randInt(ctx, 2, 4));
  patch(ctx, cx - r * 0.6, MARGIN, cx + r * 0.6, 0.18, COMMON.asphalt);
}

function storageYard(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const left = style(ctx, 2) === 0;
  const sx0 = left ? 0.1 : 0.58;
  const { walls } = shed(ctx, { x0: sx0, z0: 0.56, x1: sx0 + 0.32, z1: 0.88, h: 0.24, roof: 'gable-x', roofH: 0.09 });
  rollDoor(ctx, walls[0], 0.16, 0.14, 0.16, accent(ctx));
  const yx0 = left ? 0.48 : 0.1;
  chainFence(ctx, yx0, 0.12, yx0 + 0.42, 0.5, [yx0 + 0.15, yx0 + 0.27]);
  // Drums, crates, pipe stack and a small gantry.
  for (let i = 0; i < randInt(ctx, 3, 5); i++) {
    ctx.b.cylinder(yx0 + 0.06 + (i % 3) * 0.06, 0.42 - Math.floor(i / 3) * 0.06, 0.024, LOT_TOP, LOT_TOP + 0.06, 6, pick(ctx, COMMON.crates));
  }
  crates(ctx, yx0 + 0.32, 0.4, 3);
  for (let i = 0; i < 3; i++) pipe(ctx, [yx0 + 0.05, 0.2 + i * 0.03], [yx0 + 0.3, 0.2 + i * 0.03], LOT_TOP + 0.014, 0.012, COMMON.metalDark);
  const gx = left ? 0.12 : 0.62;
  for (const z of [0.2, 0.44]) ctx.b.box(gx, LOT_TOP, z, gx + 0.02, LOT_TOP + 0.3, z + 0.02, COMMON.hazard);
  ctx.b.box(gx - 0.01, LOT_TOP + 0.3, 0.19, gx + 0.03, LOT_TOP + 0.33, 0.47, COMMON.hazard);
  ctx.b.box(gx - 0.005, LOT_TOP + 0.16, 0.3, gx + 0.025, LOT_TOP + 0.3, 0.32, COMMON.metalDark);
}

function sawtoothHall(ctx: Ctx): void {
  lot(ctx, 'gravel');
  // Alternate styles mirror the yard: stack on the right or on the left.
  ctx.b.group(() => {
    if (style(ctx, 2) === 1) ctx.b.translate(1, 0, 0).scale(-1, 1, 1);
    sawtoothLayout(ctx);
  });
}

function sawtoothLayout(ctx: Ctx): void {
  const w = rand(ctx, 0.64, 0.72);
  const d = rand(ctx, 0.48, 0.56);
  const x0 = 0.1;
  const z0 = 0.24;
  const h = rand(ctx, 0.3, 0.36);
  const { walls, top } = shed(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, h, roof: 'flat', windows: false });
  sawtoothRoof(ctx, x0, z0, x0 + w, z0 + d, top, 3 + style(ctx, 2), rand(ctx, 0.1, 0.13), ctx.scheme.roof);
  rollDoor(ctx, walls[0], w * 0.3, 0.16, h * 0.65, accent(ctx));
  rollDoor(ctx, walls[0], w * 0.7, 0.16, h * 0.65, accent(ctx));
  highWindows(ctx, walls[1], h);
  stack(ctx, x0 + w + 0.06, z0 + d - 0.08, LOT_TOP, LOT_TOP + rand(ctx, 1.1, 1.4), 0.045, chance(ctx, 0.6));
  patch(ctx, x0, MARGIN + 0.02, x0 + w, z0 - 0.02, COMMON.asphalt);
  truck(ctx, x0 + w * 0.5, z0 - 0.09, 2);
}

function stackFactory(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const w = rand(ctx, 0.5, 0.58);
  const d = rand(ctx, 0.44, 0.5);
  const x0 = 0.12;
  const z0 = 0.3;
  const h = rand(ctx, 0.42, 0.52);
  const main = shed(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, h, roof: 'gable-x', roofH: 0.1 });
  rollDoor(ctx, main.walls[0], w * 0.35, 0.16, h * 0.5, accent(ctx));
  shed(ctx, { x0: x0 + w, z0: z0 + 0.08, x1: 0.9, z1: z0 + d, h: h * 0.6, roof: 'flat', wall: pick(ctx, PALETTES.I.wallsAlt) });
  // One banded stack and a tall tank, or a pair of plain stacks and a squat tank.
  const pair = style(ctx, 2) === 1;
  const sh = LOT_TOP + rand(ctx, 1.3, 1.55);
  stack(ctx, x0 + w * 0.75, z0 + d * 0.5, main.top, sh, 0.05, !pair);
  if (pair) stack(ctx, x0 + w * 0.45, z0 + d * 0.5, main.top, sh - 0.25, 0.045, false);
  const tx = 0.76;
  const tz = 0.18;
  tank(ctx, tx, tz, 0.09, LOT_TOP, pair ? 0.14 : rand(ctx, 0.28, 0.36), pick(ctx, [COMMON.white, COMMON.metal, accent(ctx)]));
  pipe(ctx, [tx, tz], [tx, z0 + 0.08], LOT_TOP + 0.15, 0.01, COMMON.metalDark);
  patch(ctx, x0, MARGIN + 0.02, x0 + w, z0 - 0.02, COMMON.asphalt);
  crates(ctx, 0.5, 0.16, 3);
}

function depot(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const w = rand(ctx, 0.74, 0.8);
  const d = rand(ctx, 0.3, 0.36);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.5, 0.56);
  const h = rand(ctx, 0.32, 0.38);
  const { walls } = shed(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, h, roof: 'gable-x', roofH: 0.07 });
  const bays = 3 + style(ctx, 2);
  for (let i = 0; i < bays; i++) rollDoor(ctx, walls[0], (w * (i + 0.5)) / bays, 0.12, h * 0.55, COMMON.metal);
  ctx.b.box(x0, LOT_TOP, z0 - 0.06, x0 + w, LOT_TOP + 0.05, z0, COMMON.concrete);
  ctx.b.box(x0 - 0.01, LOT_TOP + h * 0.62, z0 - 0.07, x0 + w + 0.01, LOT_TOP + h * 0.66, z0, accent(ctx));
  patch(ctx, MARGIN + 0.02, MARGIN + 0.02, 1 - MARGIN - 0.02, z0 - 0.06, COMMON.asphalt);
  truck(ctx, x0 + w / (2 * bays), z0 - 0.2, 1);
  if (chance(ctx, 0.6)) truck(ctx, x0 + (w * 2.5) / bays, z0 - 0.2, 1, accent(ctx));
  // Shipping containers.
  const cx0 = style(ctx, 2) === 0 ? 0.12 : 0.6;
  for (let i = 0; i < randInt(ctx, 3, 5); i++) {
    const col = i % 2;
    const lvl = Math.floor(i / 2);
    const y = LOT_TOP + lvl * 0.065;
    ctx.b.box(cx0, y, 0.12 + col * 0.075, cx0 + 0.22, y + 0.065, 0.19 + col * 0.075, pick(ctx, COMMON.crates));
  }
}

export const INDUSTRIAL_SMALL: { 1: readonly Archetype[]; 2: readonly Archetype[] } = {
  1: [
    { name: 'workshop', build: workshop },
    { name: 'warehouse', build: warehouse },
    { name: 'Quonset hut', build: quonset },
    { name: 'storage yard', build: storageYard },
  ],
  2: [
    { name: 'sawtooth hall', build: sawtoothHall },
    { name: 'stack factory', build: stackFactory },
    { name: 'depot', build: depot },
  ],
};
