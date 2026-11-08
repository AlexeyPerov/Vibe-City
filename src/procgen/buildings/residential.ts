// Residential stages 1-2: houses with pitched roofs and yards, townhouses and walk-ups.

import { boxWalls, type Rgb } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { balcony, boxOnWall, bush, chimney, door, facade, fence, lot, parapet, parking, patch, stoop, tree } from './parts.ts';

/** Residential floor height, world units. */
export const R_FLOOR = 0.18;

export type RoofKind = 'gable-x' | 'gable-z' | 'hip' | 'flat';

export interface HouseSpec {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  floors: number;
  roof: RoofKind;
  roofH: number;
  floorH?: number;
  wall?: Rgb;
  roofColor?: Rgb;
  /** Door centre along the front wall, measured from x0; omitted means no door. */
  doorX?: number;
  chimney?: boolean;
  density?: number;
}

/** Walls with windows, a door and a roof. Returns the top of the roof. */
export function house(ctx: Ctx, s: HouseSpec): number {
  const { b, scheme } = ctx;
  const fh = s.floorH ?? R_FLOOR;
  const y0 = LOT_TOP;
  const y1 = y0 + s.floors * fh;
  const wall = s.wall ?? scheme.wall;
  const roofColor = s.roofColor ?? scheme.roof;
  b.box(s.x0, y0, s.z0, s.x1, y1, s.z1, wall, { top: s.roof === 'flat' ? COMMON.concreteDark : null });
  const walls = boxWalls(s.x0, y0, s.z0, s.x1, y1, s.z1);
  let gap: [number, number] | undefined;
  if (s.doorX !== undefined) {
    gap = door(ctx, walls[0], s.doorX, 0.055, Math.min(0.12, fh * 0.7), scheme.door);
    stoop(ctx, walls[0], s.doorX, 0.08);
  }
  walls.forEach((w, i) =>
    facade(ctx, w, { floors: s.floors, floorH: fh, density: s.density ?? 7, fillX: 0.55, fillY: 0.5, frame: scheme.trim, door: i === 0 ? gap : undefined }),
  );
  const o = 0.025;
  const top = y1 + (s.roof === 'flat' ? 0.035 : s.roofH);
  if (s.roof === 'gable-x' || s.roof === 'gable-z') {
    b.prism(s.x0 - o, s.z0 - o, s.x1 + o, s.z1 + o, y1, s.roofH, roofColor, s.roof === 'gable-x' ? 'x' : 'z', wall);
  } else if (s.roof === 'hip') {
    b.hipRoof(s.x0 - o, s.z0 - o, s.x1 + o, s.z1 + o, y1, s.roofH, roofColor);
  } else {
    parapet(ctx, s.x0, s.z0, s.x1, s.z1, y1, 0.035, scheme.trim);
  }
  if (s.chimney) {
    const cx = rand(ctx, s.x0 + 0.05, s.x1 - 0.05);
    const cz = (s.z0 + s.z1) / 2 + rand(ctx, -0.05, 0.05);
    chimney(ctx, cx, cz, y1, Math.min(top + 0.05, ctx.maxHeight - 0.03), 0.04, pick(ctx, PALETTES.R.wallsAlt));
  }
  return top;
}

function frontPath(ctx: Ctx, x: number, z: number): void {
  patch(ctx, x - 0.028, MARGIN, x + 0.028, z, COMMON.path);
}

function cottage(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.38, 0.5);
  const d = rand(ctx, 0.28, 0.36);
  const x0 = 0.5 - w / 2 + rand(ctx, -0.06, 0.06);
  const z0 = rand(ctx, 0.3, 0.4);
  const doorX = w * rand(ctx, 0.3, 0.7);
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 1, roof: style(ctx, 2) === 0 ? 'gable-x' : 'gable-z', roofH: rand(ctx, 0.17, 0.25), doorX, chimney: true });
  frontPath(ctx, x0 + doorX, z0);
  const px = x0 + doorX;
  fence(ctx, MARGIN + 0.01, MARGIN + 0.01, 1 - MARGIN - 0.01, 1 - MARGIN - 0.01, 0.045, pick(ctx, COMMON.fence), [px - 0.045, px + 0.045]);
  bush(ctx, x0 - 0.04, z0 + 0.06, 0.04);
  if (chance(ctx, 0.6)) bush(ctx, x0 + w + 0.04, z0 + 0.08, 0.035);
  tree(ctx, rand(ctx, 0.2, 0.8), rand(ctx, 0.8, 0.86), rand(ctx, 0.22, 0.3));
}

function familyHouse(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.36, 0.44);
  const d = rand(ctx, 0.3, 0.36);
  const garageLeft = style(ctx, 2) === 0;
  const x0 = garageLeft ? rand(ctx, 0.38, 0.44) : rand(ctx, 0.12, 0.18);
  const z0 = rand(ctx, 0.3, 0.36);
  const doorX = w * 0.5;
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 2, roof: 'hip', roofH: rand(ctx, 0.12, 0.17), doorX, chimney: chance(ctx, 0.5) });
  // Garage annex with a driveway.
  const gw = 0.2;
  const gx0 = garageLeft ? x0 - gw : x0 + w;
  const gy1 = LOT_TOP + 0.15;
  ctx.b.box(gx0, LOT_TOP, z0 + 0.02, gx0 + gw, gy1, z0 + d - 0.04, ctx.scheme.wall, { top: null });
  ctx.b.prism(gx0 - 0.01, z0, gx0 + gw + 0.01, z0 + d - 0.02, gy1, 0.07, ctx.scheme.roof, 'z', ctx.scheme.wall);
  const gw0 = boxWalls(gx0, LOT_TOP, z0 + 0.02, gx0 + gw, gy1, z0 + d - 0.04)[0];
  door(ctx, gw0, gw / 2, 0.15, 0.1, shade(COMMON.white, 0.9), ctx.scheme.trim);
  patch(ctx, gx0 + 0.02, MARGIN, gx0 + gw - 0.02, z0 + 0.02, COMMON.paving);
  frontPath(ctx, x0 + doorX, z0);
  // Hedge along the front.
  const hx0 = garageLeft ? x0 : MARGIN + 0.02;
  const hx1 = garageLeft ? 1 - MARGIN - 0.02 : x0 + w;
  ctx.b.box(hx0, LOT_TOP, MARGIN + 0.02, hx0 + (hx1 - hx0) * 0.35, LOT_TOP + 0.05, MARGIN + 0.06, COMMON.hedge);
  ctx.b.box(hx0 + (hx1 - hx0) * 0.65, LOT_TOP, MARGIN + 0.02, hx1, LOT_TOP + 0.05, MARGIN + 0.06, COMMON.hedge);
  tree(ctx, rand(ctx, 0.25, 0.75), rand(ctx, 0.8, 0.86), rand(ctx, 0.24, 0.32));
}

function lHouse(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const mirror = style(ctx, 2) === 1;
  const w = rand(ctx, 0.52, 0.6);
  const d = rand(ctx, 0.22, 0.26);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.45, 0.5);
  const roofH = rand(ctx, 0.15, 0.2);
  const floors = randInt(ctx, 1, 2);
  const ww = rand(ctx, 0.2, 0.24);
  const wx0 = mirror ? x0 + w - ww : x0;
  const wz0 = z0 - rand(ctx, 0.18, 0.22);
  // Porch in the inner corner of the L.
  const px0 = mirror ? x0 + 0.04 : wx0 + ww;
  const px1 = mirror ? wx0 : x0 + w - 0.04;
  const doorX = (px0 + px1) / 2 - x0;
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, roof: 'gable-x', roofH, doorX, chimney: true });
  house(ctx, { x0: wx0, z0: wz0, x1: wx0 + ww, z1: z0 + 0.02, floors, roof: 'gable-z', roofH: roofH * 0.9 });
  ctx.b.box(px0, LOT_TOP, z0 - 0.07, px1, LOT_TOP + 0.02, z0, COMMON.woodDark);
  for (const x of [px0 + 0.01, px1 - 0.01]) ctx.b.box(x - 0.007, LOT_TOP + 0.02, z0 - 0.065, x + 0.007, LOT_TOP + 0.16, z0 - 0.051, ctx.scheme.trim);
  ctx.b.box(px0, LOT_TOP + 0.16, z0 - 0.075, px1, LOT_TOP + 0.175, z0, ctx.scheme.trim);
  frontPath(ctx, x0 + doorX, z0 - 0.07);
  fence(ctx, MARGIN + 0.01, 0.62, 1 - MARGIN - 0.01, 1 - MARGIN - 0.01, 0.05, pick(ctx, COMMON.fence), null);
  bush(ctx, mirror ? 0.2 : 0.8, 0.16, 0.045);
  bush(ctx, mirror ? 0.3 : 0.7, 0.12, 0.035);
  tree(ctx, mirror ? 0.82 : 0.18, 0.18, rand(ctx, 0.24, 0.3));
}

function bungalow(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.56, 0.66);
  const d = rand(ctx, 0.28, 0.34);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.36, 0.42);
  const doorX = w * 0.5;
  const roof = style(ctx, 2) === 0 ? 'hip' : 'gable-x';
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 1, floorH: 0.17, roof, roofH: rand(ctx, 0.11, 0.15), doorX, chimney: chance(ctx, 0.6) });
  // Veranda across the front.
  const vz = z0 - 0.08;
  ctx.b.box(x0 + 0.02, LOT_TOP, vz, x0 + w - 0.02, LOT_TOP + 0.015, z0, COMMON.woodDark);
  const posts = randInt(ctx, 3, 4);
  for (let i = 0; i < posts; i++) {
    const x = x0 + 0.03 + ((w - 0.06) * i) / (posts - 1);
    ctx.b.box(x - 0.007, LOT_TOP + 0.015, vz + 0.005, x + 0.007, LOT_TOP + 0.15, vz + 0.019, ctx.scheme.trim);
  }
  ctx.b.hexahedron(
    [
      [x0 + 0.01, LOT_TOP + 0.15, vz - 0.01], [x0 + w - 0.01, LOT_TOP + 0.15, vz - 0.01],
      [x0 + w - 0.01, LOT_TOP + 0.17, z0], [x0 + 0.01, LOT_TOP + 0.17, z0],
      [x0 + 0.01, LOT_TOP + 0.165, vz - 0.01], [x0 + w - 0.01, LOT_TOP + 0.165, vz - 0.01],
      [x0 + w - 0.01, LOT_TOP + 0.185, z0], [x0 + 0.01, LOT_TOP + 0.185, z0],
    ],
    ctx.scheme.roof,
  );
  frontPath(ctx, x0 + doorX, vz);
  for (let i = 0; i < 3; i++) bush(ctx, rand(ctx, 0.12, 0.3) + (i === 2 ? 0.55 : 0), rand(ctx, 0.14, 0.26), rand(ctx, 0.03, 0.045));
  ctx.b.box(MARGIN + 0.01, LOT_TOP, 1 - MARGIN - 0.05, 1 - MARGIN - 0.01, LOT_TOP + 0.06, 1 - MARGIN - 0.01, COMMON.hedge);
}

function narrowHouse(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.3, 0.36);
  const d = rand(ctx, 0.38, 0.46);
  const x0 = style(ctx, 2) === 0 ? rand(ctx, 0.18, 0.26) : rand(ctx, 0.4, 0.5);
  const z0 = rand(ctx, 0.24, 0.3);
  const doorX = w * 0.3;
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 2, roof: 'gable-z', roofH: rand(ctx, 0.2, 0.26), doorX, chimney: chance(ctx, 0.7) });
  // Bay window on the front.
  const front = boxWalls(x0, LOT_TOP, z0, x0 + w, LOT_TOP + 2 * R_FLOOR, z0 + d)[0];
  boxOnWall(ctx, front, w * 0.55, w * 0.9, 0.02, R_FLOOR * 0.85, 0.045, ctx.scheme.trim);
  boxOnWall(ctx, front, w * 0.6, w * 0.85, 0.05, R_FLOOR * 0.7, 0.05, ctx.scheme.glass);
  frontPath(ctx, x0 + doorX, z0);
  // Garden shed and a tree out back.
  const sx = x0 > 0.32 ? 0.12 : 0.72;
  ctx.b.box(sx, LOT_TOP, 0.74, sx + 0.14, LOT_TOP + 0.1, 0.86, COMMON.woodDark, { top: null });
  ctx.b.prism(sx - 0.01, 0.73, sx + 0.15, 0.87, LOT_TOP + 0.1, 0.05, ctx.scheme.roof, 'x', COMMON.woodDark);
  tree(ctx, x0 > 0.32 ? 0.2 : 0.8, 0.4, rand(ctx, 0.26, 0.34));
  fence(ctx, MARGIN + 0.01, MARGIN + 0.01, 1 - MARGIN - 0.01, 1 - MARGIN - 0.01, 0.04, pick(ctx, COMMON.fence), [x0 + doorX - 0.045, x0 + doorX + 0.045]);
}

function townhouses(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const units = 2 + style(ctx, 2);
  const total = rand(ctx, 0.74, 0.82);
  const d = rand(ctx, 0.36, 0.42);
  const z0 = rand(ctx, 0.22, 0.26);
  const uw = total / units;
  const gableFront = chance(ctx, 0.6);
  const baseFloors = randInt(ctx, 2, 3);
  for (let i = 0; i < units; i++) {
    const x0 = 0.5 - total / 2 + i * uw;
    const floors = baseFloors + (chance(ctx, 0.3) ? 1 : 0);
    const wall = pick(ctx, i % 2 === 0 ? PALETTES.R.walls : PALETTES.R.wallsAlt);
    const doorX = uw * (i % 2 === 0 ? 0.3 : 0.7);
    house(ctx, { x0, z0, x1: x0 + uw, z1: z0 + d, floors, roof: gableFront ? 'gable-z' : 'gable-x', roofH: gableFront ? rand(ctx, 0.17, 0.22) : 0.15, wall, doorX, chimney: chance(ctx, 0.4) });
    frontPath(ctx, x0 + doorX, z0);
    if (i > 0) ctx.b.box(x0 - 0.008, LOT_TOP, MARGIN + 0.02, x0 + 0.008, LOT_TOP + 0.05, z0 - 0.02, COMMON.hedge);
  }
  ctx.b.box(MARGIN + 0.02, LOT_TOP, MARGIN + 0.01, 1 - MARGIN - 0.02, LOT_TOP + 0.025, MARGIN + 0.025, COMMON.curb);
  for (let i = 0; i < 2; i++) tree(ctx, rand(ctx, 0.15, 0.85), rand(ctx, 0.76, 0.86), rand(ctx, 0.26, 0.34));
}

function walkup(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.6, 0.72);
  const d = rand(ctx, 0.4, 0.48);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.22, 0.28);
  const floors = randInt(ctx, 3, 4);
  const roof: 'hip' | 'flat' = style(ctx, 2) === 0 ? 'hip' : 'flat';
  const doorX = w / 2;
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, roof, roofH: rand(ctx, 0.14, 0.2), doorX, density: 8 });
  const front = boxWalls(x0, LOT_TOP, z0, x0 + w, LOT_TOP + floors * R_FLOOR, z0 + d)[0];
  const back = boxWalls(x0, LOT_TOP, z0, x0 + w, LOT_TOP + floors * R_FLOOR, z0 + d)[2];
  const cols = randInt(ctx, 2, 3);
  const railing = pick(ctx, [ctx.scheme.trim, ctx.scheme.accent, COMMON.white]);
  for (let f = 1; f < floors; f++) {
    for (let c = 0; c < cols; c++) {
      const cx = (w * (c + 0.5)) / cols;
      if (cols === 3 && c === 1) continue;
      balcony(ctx, front, cx, f * R_FLOOR, 0.12, 0.05, railing);
      balcony(ctx, back, cx, f * R_FLOOR, 0.12, 0.05, railing);
    }
  }
  boxOnWall(ctx, front, doorX - 0.07, doorX + 0.07, 0.14, 0.155, 0.07, ctx.scheme.trim);
  patch(ctx, x0 + doorX - 0.03, MARGIN, x0 + doorX + 0.03, z0, COMMON.path);
  if (chance(ctx, 0.5)) parking(ctx, MARGIN + 0.02, z0 + d + 0.04, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
  else for (let i = 0; i < 3; i++) tree(ctx, 0.2 + i * 0.3, rand(ctx, 0.82, 0.86), rand(ctx, 0.24, 0.3));
  bush(ctx, x0 + 0.08, z0 - 0.06, 0.04);
  bush(ctx, x0 + w - 0.08, z0 - 0.06, 0.04);
}

function bayBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.64, 0.76);
  const d = rand(ctx, 0.36, 0.42);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.26, 0.32);
  const floors = 3 + style(ctx, 2);
  const wall = pick(ctx, PALETTES.R.wallsAlt);
  house(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, roof: 'gable-x', roofH: rand(ctx, 0.2, 0.26), wall, doorX: w / 2, density: 7 });
  const yTop = floors * R_FLOOR;
  const front = boxWalls(x0, LOT_TOP, z0, x0 + w, LOT_TOP + yTop, z0 + d)[0];
  // Two full-height bays with their own windows.
  for (const cx of [w * 0.2, w * 0.8]) {
    boxOnWall(ctx, front, cx - 0.07, cx + 0.07, 0.03, yTop - 0.02, 0.05, ctx.scheme.trim);
    const bay = boxWalls(x0 + cx - 0.07, LOT_TOP + 0.03, z0 - 0.05, x0 + cx + 0.07, LOT_TOP + yTop - 0.02, z0)[0];
    facade(ctx, bay, { floors, floorH: (yTop - 0.05) / floors, density: 14, fillX: 0.7, fillY: 0.55, frame: COMMON.white });
  }
  // Cornice.
  ctx.b.box(x0 - 0.01, LOT_TOP + yTop - 0.02, z0 - 0.01, x0 + w + 0.01, LOT_TOP + yTop, z0 + d + 0.01, ctx.scheme.trim, { top: null });
  ctx.b.box(x0 + 0.02, LOT_TOP, MARGIN + 0.02, x0 + w / 2 - 0.05, LOT_TOP + 0.05, MARGIN + 0.07, COMMON.hedge);
  ctx.b.box(x0 + w / 2 + 0.05, LOT_TOP, MARGIN + 0.02, x0 + w - 0.02, LOT_TOP + 0.05, MARGIN + 0.07, COMMON.hedge);
  patch(ctx, 0.47, MARGIN, 0.53, z0, COMMON.path);
  for (let i = 0; i < 2; i++) tree(ctx, 0.25 + i * 0.5, rand(ctx, 0.8, 0.86), rand(ctx, 0.26, 0.34));
}

function cornerFlats(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const mirror = style(ctx, 2) === 1;
  const floors = randInt(ctx, 3, 4);
  const t = rand(ctx, 0.3, 0.34);
  const roof: 'hip' | 'gable-x' = chance(ctx, 0.5) ? 'hip' : 'gable-x';
  const roofH = rand(ctx, 0.14, 0.18);
  const ax0 = 0.12;
  const ax1 = 0.88;
  const az0 = 0.56;
  house(ctx, { x0: ax0, z0: az0, x1: ax1, z1: az0 + t, floors, roof, roofH, density: 7.5 });
  const bx0 = mirror ? ax1 - t : ax0;
  house(ctx, { x0: bx0, z0: 0.14, x1: bx0 + t, z1: az0, floors, roof: roof === 'hip' ? 'hip' : 'gable-z', roofH, doorX: t / 2, density: 7.5 });
  // Balconies facing the yard.
  const yardWall = boxWalls(ax0, LOT_TOP, az0, ax1, LOT_TOP + floors * R_FLOOR, az0 + t)[0];
  for (let f = 1; f < floors; f++) {
    for (const u of mirror ? [0.12, 0.32] : [0.44, 0.64]) balcony(ctx, yardWall, u, f * R_FLOOR, 0.1, 0.05, ctx.scheme.trim);
  }
  patch(ctx, mirror ? 0.16 : 0.48, 0.18, mirror ? 0.52 : 0.84, 0.5, COMMON.paving);
  for (let i = 0; i < 2; i++) tree(ctx, mirror ? 0.24 + i * 0.2 : 0.56 + i * 0.2, 0.3, rand(ctx, 0.26, 0.34));
  bush(ctx, mirror ? 0.3 : 0.7, 0.12, 0.04);
}

export const RESIDENTIAL_SMALL: { 1: readonly Archetype[]; 2: readonly Archetype[] } = {
  1: [
    { name: 'cottage', build: cottage },
    { name: 'family house', build: familyHouse },
    { name: 'L-house', build: lHouse },
    { name: 'bungalow', build: bungalow },
    { name: 'narrow house', build: narrowHouse },
  ],
  2: [
    { name: 'townhouses', build: townhouses },
    { name: 'walk-up', build: walkup },
    { name: 'bay block', build: bayBlock },
    { name: 'corner flats', build: cornerFlats },
  ],
};
