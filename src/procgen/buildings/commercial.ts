// Commercial stages 1-2: shops with awnings and signs, a diner, a filling station, small offices.

import { boxWalls, type Rgb } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { C_FLOOR, cblock } from './commercial-block.ts';
import { antenna, awning, boxOnWall, bush, car, crates, flatRoof, lot, parapet, parking, patch, roofClutter, sign, tree } from './parts.ts';

function accent(ctx: Ctx): Rgb {
  return pick(ctx, PALETTES.C.accents);
}

function shop(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.5, 0.64);
  const d = rand(ctx, 0.34, 0.42);
  const x0 = 0.5 - w / 2 + rand(ctx, -0.08, 0.08);
  const z0 = 0.13;
  const { top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 1, style: 'grid', shopfront: true, doorX: w * rand(ctx, 0.3, 0.7), density: 5 });
  // False front carrying the sign.
  ctx.b.box(x0, top, z0, x0 + w, top + 0.1, z0 + 0.02, ctx.scheme.wall);
  parapet(ctx, x0, z0 + 0.02, x0 + w, z0 + d, top, 0.03, ctx.scheme.trim);
  const a = accent(ctx);
  const front = boxWalls(x0, LOT_TOP, z0, x0 + w, top + 0.1, z0 + d)[0];
  awning(ctx, front, 0.02, w - 0.02, C_FLOOR * 0.95, 0.08, a, style(ctx, 2) === 0 ? COMMON.white : null);
  sign(ctx, front, w / 2, C_FLOOR + 0.02, w * 0.62, 0.065, shade(a, 0.85));
  roofClutter(ctx, x0 + 0.05, z0 + 0.08, x0 + w - 0.05, z0 + d - 0.05, top, 2);
  parking(ctx, MARGIN + 0.02, z0 + d + 0.06, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
  if (chance(ctx, 0.6)) crates(ctx, x0 + w + 0.06 > 0.88 ? x0 - 0.07 : x0 + w + 0.07, z0 + d - 0.06, 2);
}

function cornerStore(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.46, 0.56);
  const d = rand(ctx, 0.4, 0.5);
  const left = style(ctx, 2) === 0;
  const x0 = left ? 0.1 : 0.9 - w;
  const z0 = 0.12;
  const wall = pick(ctx, PALETTES.C.walls);
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 2, style: 'grid', wall, shopfront: true, doorX: w * 0.5, density: 7 });
  ctx.b.box(x0 - 0.01, top - 0.025, z0 - 0.01, x0 + w + 0.01, top, z0 + d + 0.01, ctx.scheme.trim, { top: null });
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  const a = accent(ctx);
  awning(ctx, walls[0], 0.02, w - 0.02, C_FLOOR * 0.92, 0.07, a);
  // Projecting blade sign at the corner.
  const bx = left ? 0.03 : w - 0.03;
  boxOnWall(ctx, walls[0], bx - 0.006, bx + 0.006, C_FLOOR * 1.15, C_FLOOR * 1.8, 0.055, shade(a, 0.8));
  sign(ctx, walls[1], d / 2, C_FLOOR * 1.25, d * 0.5, 0.06, a);
  roofClutter(ctx, x0 + 0.05, z0 + 0.05, x0 + w - 0.05, z0 + d - 0.05, top, 1);
  const yard0 = left ? x0 + w + 0.04 : MARGIN + 0.02;
  const yard1 = left ? 1 - MARGIN - 0.02 : x0 - 0.04;
  patch(ctx, yard0, z0, yard1, z0 + 0.3, COMMON.asphalt);
  crates(ctx, (yard0 + yard1) / 2, z0 + d - 0.05, 3);
  tree(ctx, (yard0 + yard1) / 2, 0.82, rand(ctx, 0.26, 0.32));
}

function diner(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.62, 0.72);
  const d = rand(ctx, 0.26, 0.3);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.5, 0.56);
  const fh = 0.19;
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 1, floorH: fh, style: 'ribbon', wall: COMMON.white, doorX: w / 2 });
  const a = accent(ctx);
  // Coloured band under the eaves; the sign stands on the roof or on a pylon by the road.
  ctx.b.box(x0 - 0.008, top - 0.04, z0 - 0.008, x0 + w + 0.008, top, z0 + d + 0.008, a, { top: null });
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, a);
  if (style(ctx, 2) === 0) {
    for (const x of [x0 + w * 0.3, x0 + w * 0.7]) ctx.b.box(x - 0.007, top, z0 + 0.1, x + 0.007, top + 0.12, z0 + 0.114, COMMON.metalDark);
    const board = boxWalls(x0 + w * 0.2, top + 0.1, z0 + 0.085, x0 + w * 0.8, top + 0.22, z0 + 0.1)[0];
    ctx.b.box(x0 + w * 0.2, top + 0.1, z0 + 0.085, x0 + w * 0.8, top + 0.22, z0 + 0.1, shade(a, 0.8));
    sign(ctx, board, w * 0.3, 0.02, w * 0.5, 0.08, COMMON.white, a);
  } else {
    ctx.b.box(0.14, LOT_TOP, 0.12, 0.16, LOT_TOP + 0.42, 0.14, COMMON.metalDark);
    const pylon = boxWalls(0.08, LOT_TOP + 0.42, 0.115, 0.26, LOT_TOP + 0.58, 0.145)[0];
    ctx.b.box(0.08, LOT_TOP + 0.42, 0.115, 0.26, LOT_TOP + 0.58, 0.145, shade(a, 0.8));
    sign(ctx, pylon, 0.09, 0.03, 0.14, 0.1, COMMON.white, a);
    roofClutter(ctx, x0 + 0.06, z0 + 0.06, x0 + w - 0.06, z0 + d - 0.06, top, 2);
  }
  boxOnWall(ctx, walls[0], w / 2 - 0.08, w / 2 + 0.08, fh * 0.8, fh * 0.86, 0.07, a);
  parking(ctx, MARGIN + 0.02, MARGIN + 0.02, 1 - MARGIN - 0.02, z0 - 0.05);
  bush(ctx, x0 - 0.04, z0 + 0.04, 0.04);
  bush(ctx, x0 + w + 0.04, z0 + 0.04, 0.04);
}

function fillingStation(ctx: Ctx): void {
  lot(ctx, 'paved');
  // Every other style is the mirror image: canopy on the right, shop on the left.
  ctx.b.group(() => {
    if (style(ctx, 2) === 1) ctx.b.translate(1, 0, 0).scale(-1, 1, 1);
    fillingStationLayout(ctx);
  });
}

function fillingStationLayout(ctx: Ctx): void {
  const a = accent(ctx);
  // Canopy on four posts over two pump islands.
  const cx0 = 0.12;
  const cx1 = rand(ctx, 0.6, 0.68);
  const cz0 = 0.14;
  const cz1 = 0.48;
  for (const [x, z] of [[cx0 + 0.04, cz0 + 0.06], [cx1 - 0.04, cz0 + 0.06], [cx0 + 0.04, cz1 - 0.06], [cx1 - 0.04, cz1 - 0.06]] as const) {
    ctx.b.box(x - 0.01, LOT_TOP, z - 0.01, x + 0.01, LOT_TOP + 0.24, z + 0.01, COMMON.frameLight);
  }
  ctx.b.box(cx0, LOT_TOP + 0.24, cz0, cx1, LOT_TOP + 0.29, cz1, a, { top: COMMON.frameLight });
  for (const z of [cz0 + 0.12, cz1 - 0.12]) {
    ctx.b.box(cx0 + 0.1, LOT_TOP, z - 0.02, cx1 - 0.1, LOT_TOP + 0.015, z + 0.02, COMMON.concrete);
    for (const x of [cx0 + 0.16, cx1 - 0.16]) ctx.b.box(x - 0.015, LOT_TOP + 0.015, z - 0.012, x + 0.015, LOT_TOP + 0.08, z + 0.012, shade(a, 0.9), { top: COMMON.frameDark });
  }
  // Shop at the back.
  const sx0 = 0.5;
  const { top } = cblock(ctx, { x0: sx0, z0: 0.6, x1: 0.88, z1: 0.86, floors: 1, floorH: 0.2, style: 'grid', shopfront: true, doorX: 0.12, density: 5 });
  flatRoof(ctx, sx0, 0.6, 0.88, 0.86, top, a);
  // Price pylon.
  const px = 0.82;
  ctx.b.box(px - 0.012, LOT_TOP, 0.12, px + 0.012, LOT_TOP + 0.36, 0.144, COMMON.metalDark);
  const pylon = boxWalls(px - 0.06, LOT_TOP + 0.36, 0.12, px + 0.06, LOT_TOP + 0.5, 0.144)[0];
  ctx.b.box(px - 0.06, LOT_TOP + 0.36, 0.12, px + 0.06, LOT_TOP + 0.5, 0.144, a);
  sign(ctx, pylon, 0.06, 0.03, 0.09, 0.08, COMMON.white, shade(a, 0.6));
  if (chance(ctx, 0.7)) car(ctx, (cx0 + cx1) / 2, (cz0 + cz1) / 2, 'x');
  tree(ctx, 0.2, 0.8, rand(ctx, 0.26, 0.32));
  bush(ctx, 0.36, 0.84, 0.045);
}

function ribbonOffice(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.6, 0.74);
  const d = rand(ctx, 0.42, 0.5);
  const x0 = 0.5 - w / 2;
  const z0 = 0.14;
  const floors = 3 + style(ctx, 3);
  const wall = pick(ctx, PALETTES.C.walls);
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, style: 'ribbon', wall, doorX: w / 2 });
  boxOnWall(ctx, walls[0], w / 2 - 0.1, w / 2 + 0.1, C_FLOOR * 0.82, C_FLOOR * 0.88, 0.08, ctx.scheme.trim);
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.06, z0 + 0.06, x0 + w - 0.06, z0 + d - 0.06, top, 3);
  sign(ctx, walls[0], w * 0.78, (floors - 0.6) * C_FLOOR, 0.16, 0.05, accent(ctx));
  parking(ctx, MARGIN + 0.02, z0 + d + 0.05, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
}

function shoppingRow(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.76, 0.84);
  const d = rand(ctx, 0.42, 0.5);
  const x0 = 0.5 - w / 2;
  const z0 = 0.12;
  const floors = randInt(ctx, 2, 3);
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, style: 'grid', shopfront: true, density: 7.5 });
  const units = 2 + style(ctx, 2);
  const uw = w / units;
  for (let i = 0; i < units; i++) {
    const a = accent(ctx);
    awning(ctx, walls[0], i * uw + 0.02, (i + 1) * uw - 0.02, C_FLOOR * 0.92, 0.07, a, chance(ctx, 0.5) ? COMMON.white : null);
    sign(ctx, walls[0], (i + 0.5) * uw, C_FLOOR * 0.98, uw * 0.6, 0.045, shade(a, 0.8));
  }
  ctx.b.box(x0 - 0.012, top - 0.03, z0 - 0.012, x0 + w + 0.012, top, z0 + d + 0.012, ctx.scheme.trim, { top: null });
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.06, z0 + 0.06, x0 + w - 0.06, z0 + d - 0.06, top, 3);
  parking(ctx, MARGIN + 0.02, z0 + d + 0.05, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
}

function glassCorner(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.52, 0.6);
  const d = rand(ctx, 0.44, 0.52);
  const right = style(ctx, 2) === 0;
  const x0 = right ? 0.12 : 0.88 - w;
  const z0 = 0.16;
  const floors = randInt(ctx, 3, 4);
  const { top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, style: 'grid', doorX: w / 2, density: 8 });
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  // Glass drum on the street corner, one floor taller.
  const cx = right ? x0 + w : x0;
  const r = 0.13;
  const drumTop = top + C_FLOOR;
  const glass = ctx.abandoned ? COMMON.boarded[1] : ctx.scheme.glass;
  const cz = z0 + 0.045;
  ctx.b.cylinder(cx, cz, r, LOT_TOP, drumTop, 10, glass, { top: COMMON.concreteDark });
  for (let f = 1; f <= floors; f++) {
    const y = LOT_TOP + f * C_FLOOR;
    ctx.b.cylinder(cx, cz, r + 0.008, y - 0.012, y + 0.012, 10, COMMON.frameLight, { top: null });
  }
  ctx.b.cylinder(cx, cz, r + 0.012, drumTop, drumTop + 0.03, 10, ctx.scheme.trim, { top: COMMON.concreteDark });
  antenna(ctx, cx, cz, drumTop + 0.03, 0.1);
  roofClutter(ctx, x0 + 0.06, z0 + 0.1, x0 + w - 0.06, z0 + d - 0.06, top, 2);
  patch(ctx, MARGIN + 0.02, z0 + d + 0.06, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02, COMMON.asphalt);
  for (let i = 0; i < 3; i++) tree(ctx, 0.2 + i * 0.3, 0.83, rand(ctx, 0.26, 0.3));
}

function departmentStore(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.74, 0.82);
  const d = rand(ctx, 0.5, 0.58);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.28, 0.32);
  const floors = 2 + style(ctx, 2);
  const wall = pick(ctx, PALETTES.C.walls);
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, style: 'grid', wall, shopfront: true, doorX: w / 2, density: 3 });
  const a = accent(ctx);
  // Big sign band and an entrance canopy on columns.
  boxOnWall(ctx, walls[0], 0.04, w - 0.04, (floors - 0.75) * C_FLOOR, (floors - 0.2) * C_FLOOR, 0.012, a);
  sign(ctx, walls[0], w / 2, (floors - 0.7) * C_FLOOR, w * 0.5, 0.08, COMMON.white, shade(a, 0.5));
  ctx.b.box(x0 + w / 2 - 0.14, LOT_TOP + C_FLOOR * 0.82, z0 - 0.1, x0 + w / 2 + 0.14, LOT_TOP + C_FLOOR * 0.9, z0, ctx.scheme.trim);
  for (const x of [x0 + w / 2 - 0.12, x0 + w / 2 + 0.12]) ctx.b.box(x - 0.008, LOT_TOP, z0 - 0.09, x + 0.008, LOT_TOP + C_FLOOR * 0.82, z0 - 0.074, ctx.scheme.trim);
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.08, z0 + 0.08, x0 + w - 0.08, z0 + d - 0.08, top, 4);
  parking(ctx, MARGIN + 0.02, MARGIN + 0.02, x0 + w / 2 - 0.16, z0 - 0.04);
  parking(ctx, x0 + w / 2 + 0.16, MARGIN + 0.02, 1 - MARGIN - 0.02, z0 - 0.04);
}

export const COMMERCIAL_SMALL: { 1: readonly Archetype[]; 2: readonly Archetype[] } = {
  1: [
    { name: 'shop', build: shop },
    { name: 'corner store', build: cornerStore },
    { name: 'diner', build: diner },
    { name: 'filling station', build: fillingStation },
  ],
  2: [
    { name: 'ribbon office', build: ribbonOffice },
    { name: 'shopping row', build: shoppingRow },
    { name: 'glass corner', build: glassCorner },
    { name: 'department store', build: departmentStore },
  ],
};
