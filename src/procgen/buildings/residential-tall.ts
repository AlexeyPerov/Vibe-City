// Residential stage 3 (6-9 floors) and 2x2 (towers, courtyard blocks).

import { boxWalls, type Rgb, type Wall } from '../mesh-data.ts';
import { COMMON, PALETTES } from '../palette.ts';
import { floorsThatFit, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { antenna, balcony, boxOnWall, bush, door, facade, flatRoof, lot, parking, patch, roofClutter, tree, waterTank } from './parts.ts';

const FLOOR = 0.2;

interface Block {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  floors: number;
  wall: Rgb;
  /** Distinct ground floor colour, if any. */
  plinth?: Rgb;
  density?: number;
  frame?: Rgb;
  doorX?: number;
  y0?: number;
}

/** Box of `floors` floors with windows on every side. Returns the walls and the roof height. */
function block(ctx: Ctx, k: Block): { walls: [Wall, Wall, Wall, Wall]; top: number } {
  const y0 = k.y0 ?? LOT_TOP;
  const top = y0 + k.floors * FLOOR;
  const { b } = ctx;
  if (k.plinth) {
    b.box(k.x0, y0, k.z0, k.x1, y0 + FLOOR, k.z1, k.plinth, { top: null });
    b.box(k.x0, y0 + FLOOR, k.z0, k.x1, top, k.z1, k.wall, { top: COMMON.concreteDark });
  } else {
    b.box(k.x0, y0, k.z0, k.x1, top, k.z1, k.wall, { top: COMMON.concreteDark });
  }
  const walls = boxWalls(k.x0, y0, k.z0, k.x1, top, k.z1);
  let gap: [number, number] | undefined;
  if (k.doorX !== undefined) {
    gap = door(ctx, walls[0], k.doorX, 0.08, 0.13, ctx.scheme.door);
    boxOnWall(ctx, walls[0], k.doorX - 0.09, k.doorX + 0.09, 0.15, 0.165, 0.08, ctx.scheme.trim);
  }
  walls.forEach((w, i) =>
    facade(ctx, w, { floors: k.floors, floorH: FLOOR, density: k.density ?? 8, fillX: 0.5, fillY: 0.5, frame: k.frame, door: i === 0 ? gap : undefined }),
  );
  return { walls, top };
}

/** Vertical stacks of balconies on a wall at fractions `us` of its width. */
function balconyStacks(ctx: Ctx, wall: Wall, width: number, us: readonly number[], floors: number, color: Rgb, from = 1): void {
  for (let f = from; f < floors; f++) for (const u of us) balcony(ctx, wall, u * width, f * FLOOR, 0.13, 0.055, color);
}

function slabBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const w = rand(ctx, 0.74, 0.84);
  const d = rand(ctx, 0.36, 0.42);
  const x0 = 0.5 - w / 2;
  const z0 = rand(ctx, 0.2, 0.24);
  const floors = randInt(ctx, 6, 9);
  const plinth = pick(ctx, PALETTES.R.wallsAlt);
  const { walls, top } = block(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, wall: ctx.scheme.wall, plinth, doorX: w / 2, density: 8.5 });
  const rail = pick(ctx, [ctx.scheme.trim, ctx.scheme.accent, COMMON.white]);
  const us = style(ctx, 2) === 0 ? [0.17, 0.5, 0.83] : [0.2, 0.8];
  balconyStacks(ctx, walls[0], w, us.filter((u) => Math.abs(u - 0.5) > 0.1), floors, rail);
  balconyStacks(ctx, walls[2], w, us, floors, rail);
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  const mx = x0 + rand(ctx, 0.15, w - 0.3);
  ctx.b.box(mx, top, z0 + 0.1, mx + 0.16, top + 0.1, z0 + d - 0.1, plinth);
  antenna(ctx, mx + 0.08, z0 + d / 2, top + 0.1, 0.12);
  patch(ctx, 0.47, MARGIN, 0.53, z0, COMMON.path);
  parking(ctx, MARGIN + 0.02, z0 + d + 0.05, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
  tree(ctx, 0.16, 0.14, rand(ctx, 0.26, 0.32));
  tree(ctx, 0.84, 0.14, rand(ctx, 0.26, 0.32));
}

function pointTower(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const s = rand(ctx, 0.52, 0.6);
  const x0 = 0.5 - s / 2;
  const z0 = 0.5 - s / 2 - 0.04;
  const floors = randInt(ctx, 7, 9);
  const { walls, top } = block(ctx, { x0, z0, x1: x0 + s, z1: z0 + s, floors: floors - 1, wall: ctx.scheme.wall, doorX: s / 2, density: 9, frame: ctx.scheme.trim });
  const rail = pick(ctx, [ctx.scheme.accent, COMMON.white]);
  for (const wall of walls) balconyStacks(ctx, wall, s, [0.12, 0.88], floors - 1, rail);
  // Set-back top floor with a hip or pyramid roof, or a flat roof with a tank.
  const inset = 0.05;
  const crown = block(ctx, { x0: x0 + inset, z0: z0 + inset, x1: x0 + s - inset, z1: z0 + s - inset, floors: 1, wall: pick(ctx, PALETTES.R.wallsAlt), y0: top, density: 9 });
  if (style(ctx, 2) === 0) ctx.b.pyramid(x0 + inset - 0.02, z0 + inset - 0.02, x0 + s - inset + 0.02, z0 + s - inset + 0.02, crown.top, 0.2, ctx.scheme.roof);
  else {
    flatRoof(ctx, x0 + inset, z0 + inset, x0 + s - inset, z0 + s - inset, crown.top, ctx.scheme.trim);
    waterTank(ctx, x0 + s / 2, z0 + s / 2, crown.top, 0.06, 0.14);
  }
  patch(ctx, 0.47, MARGIN, 0.53, z0, COMMON.path);
  for (const [x, z] of [[0.14, 0.86], [0.86, 0.86], [0.14, 0.2]] as const) tree(ctx, x, z, rand(ctx, 0.26, 0.34));
  bush(ctx, 0.86, 0.16, 0.05);
}

function steppedBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const mirror = style(ctx, 2) === 1;
  const tw = rand(ctx, 0.38, 0.44);
  const ww = rand(ctx, 0.34, 0.4);
  const d = rand(ctx, 0.44, 0.52);
  const z0 = rand(ctx, 0.18, 0.24);
  const tx0 = mirror ? 0.9 - tw : 0.1;
  const wx0 = mirror ? tx0 - ww : tx0 + tw;
  const tall = block(ctx, { x0: tx0, z0, x1: tx0 + tw, z1: z0 + d, floors: randInt(ctx, 7, 9), wall: ctx.scheme.wall, doorX: tw / 2, density: 8.5, frame: ctx.scheme.trim });
  balconyStacks(ctx, tall.walls[0], tw, [0.25, 0.75], (tall.top - LOT_TOP) / FLOOR, ctx.scheme.trim, 2);
  flatRoof(ctx, tx0, z0, tx0 + tw, z0 + d, tall.top, ctx.scheme.trim);
  roofClutter(ctx, tx0 + 0.05, z0 + 0.05, tx0 + tw - 0.05, z0 + d - 0.05, tall.top, 2);
  const wingFloors = randInt(ctx, 3, 4);
  const wing = block(ctx, { x0: wx0, z0: z0 + 0.04, x1: wx0 + ww, z1: z0 + d - 0.02, floors: wingFloors, wall: pick(ctx, PALETTES.R.wallsAlt), density: 8.5, frame: ctx.scheme.trim });
  // Roof terrace: lawn, railing and a couple of bushes.
  flatRoof(ctx, wx0, z0 + 0.04, wx0 + ww, z0 + d - 0.02, wing.top, COMMON.frameLight, COMMON.lawnDark);
  ctx.b.group(() => {
    ctx.b.translate(0, wing.top - LOT_TOP, 0);
    bush(ctx, wx0 + ww * 0.3, z0 + d * 0.5, 0.04);
    bush(ctx, wx0 + ww * 0.7, z0 + d * 0.6, 0.035);
  });
  patch(ctx, tx0 + tw / 2 - 0.03, MARGIN, tx0 + tw / 2 + 0.03, z0, COMMON.path);
  for (let i = 0; i < 3; i++) tree(ctx, 0.18 + i * 0.32, rand(ctx, 0.8, 0.86), rand(ctx, 0.24, 0.32));
}

function residentialTower(ctx: Ctx): void {
  lot(ctx, 'paved');
  const podiumFloors = 2;
  const pod = block(ctx, { x0: 0.22, z0: 0.3, x1: 1.78, z1: 1.7, floors: podiumFloors, wall: pick(ctx, PALETTES.R.wallsAlt), density: 7, doorX: 0.78 });
  flatRoof(ctx, 0.22, 0.3, 1.78, 1.7, pod.top, ctx.scheme.trim, COMMON.lawnDark);
  const t = rand(ctx, 0.8, 0.92);
  const x0 = 1 - t / 2;
  const z0 = 1 - t / 2 + 0.05;
  const floors = Math.min(12 + 2 * style(ctx, 3) + randInt(ctx, 0, 1), floorsThatFit(pod.top, ctx.maxHeight - 0.5, FLOOR));
  const tower = block(ctx, { x0, z0, x1: x0 + t, z1: z0 + t, floors, wall: ctx.scheme.wall, y0: pod.top, density: 6.5 });
  const rail = pick(ctx, [ctx.scheme.accent, COMMON.white, ctx.scheme.trim]);
  for (const wall of tower.walls) balconyStacks(ctx, wall, t, [0.18, 0.82], floors, rail);
  // Crown: set-back penthouse, machine room and mast.
  const pent = block(ctx, { x0: x0 + 0.1, z0: z0 + 0.1, x1: x0 + t - 0.1, z1: z0 + t - 0.1, floors: 1, wall: COMMON.frameLight, y0: tower.top, density: 6 });
  flatRoof(ctx, x0, z0, x0 + t, z0 + t, tower.top, ctx.scheme.trim);
  ctx.b.box(x0 + 0.3, pent.top, z0 + 0.3, x0 + t - 0.3, pent.top + 0.12, z0 + t - 0.3, COMMON.concreteDark);
  antenna(ctx, 1, 1 + 0.05, pent.top + 0.12, 0.25);
  for (const x of [0.4, 1.0, 1.6]) {
    ctx.b.group(() => {
      ctx.b.translate(0, pod.top - LOT_TOP, 0);
      bush(ctx, x, 1.55, 0.05);
    });
  }
  for (const x of [0.2, 0.6, 1.4, 1.8]) tree(ctx, x, 0.18, rand(ctx, 0.3, 0.38));
}

function courtyardBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const floors = randInt(ctx, 5, 8);
  const t = rand(ctx, 0.34, 0.4);
  const o0 = 0.14;
  const o1 = 1.86;
  const wall = ctx.scheme.wall;
  const alt = pick(ctx, PALETTES.R.wallsAlt);
  const roofH = 0.2;
  const pitched = style(ctx, 2) === 0;
  const parts: [number, number, number, number, 'x' | 'z'][] = [
    [o0, o0, o1, o0 + t, 'x'],
    [o0, o1 - t, o1, o1, 'x'],
    [o0, o0 + t, o0 + t, o1 - t, 'z'],
    [o1 - t, o0 + t, o1, o1 - t, 'z'],
  ];
  parts.forEach(([x0, z0, x1, z1, axis], i) => {
    const k = block(ctx, { x0, z0, x1, z1, floors, wall: i % 2 === 0 ? wall : alt, plinth: alt, density: 6.5, doorX: i === 0 ? 0.86 : undefined });
    if (!pitched) flatRoof(ctx, x0, z0, x1, z1, k.top, ctx.scheme.trim);
    else if (axis === 'x') ctx.b.prism(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, k.top, roofH, ctx.scheme.roof, 'x', wall);
    else ctx.b.prism(x0 - 0.02, z0, x1 + 0.02, z1, k.top, roofH, ctx.scheme.roof, 'z', wall);
    if (i < 2) balconyStacks(ctx, k.walls[i === 0 ? 2 : 0], x1 - x0, [0.3, 0.7], floors, ctx.scheme.trim);
  });
  // Courtyard garden.
  const c0 = o0 + t + 0.06;
  const c1 = o1 - t - 0.06;
  patch(ctx, c0, (c0 + c1) / 2 - 0.04, c1, (c0 + c1) / 2 + 0.04, COMMON.path);
  for (const [x, z] of [[c0 + 0.12, c0 + 0.12], [c1 - 0.12, c0 + 0.14], [c0 + 0.14, c1 - 0.12], [c1 - 0.1, c1 - 0.14]] as const) tree(ctx, x, z, rand(ctx, 0.3, 0.38));
}

function twinTowers(ctx: Ctx): void {
  lot(ctx, 'paved');
  const pod = block(ctx, { x0: 0.2, z0: 0.2, x1: 1.8, z1: 1.8, floors: 1, wall: pick(ctx, PALETTES.R.wallsAlt), density: 6, doorX: 0.8 });
  flatRoof(ctx, 0.2, 0.2, 1.8, 1.8, pod.top, ctx.scheme.trim, COMMON.lawnDark);
  const t = rand(ctx, 0.56, 0.64);
  const maxFloors = floorsThatFit(pod.top, ctx.maxHeight - 0.35, FLOOR);
  const f1 = Math.min(randInt(ctx, 12, 16), maxFloors);
  const f2 = f1 - randInt(ctx, 2, 4);
  const rail = pick(ctx, [ctx.scheme.accent, COMMON.white]);
  const towers: [number, number, number][] = [[0.3, 0.3, f1], [1.7 - t, 1.7 - t, f2]];
  for (const [x0, z0, floors] of towers) {
    const k = block(ctx, { x0, z0, x1: x0 + t, z1: z0 + t, floors, wall: ctx.scheme.wall, y0: pod.top, density: 7, frame: ctx.scheme.trim });
    balconyStacks(ctx, k.walls[0], t, [0.5], floors, rail);
    balconyStacks(ctx, k.walls[1], t, [0.5], floors, rail);
    if (style(ctx, 2) === 0) ctx.b.hipRoof(x0 - 0.02, z0 - 0.02, x0 + t + 0.02, z0 + t + 0.02, k.top, 0.22, ctx.scheme.roof);
    else {
      flatRoof(ctx, x0, z0, x0 + t, z0 + t, k.top, ctx.scheme.trim);
      waterTank(ctx, x0 + t * 0.6, z0 + t * 0.4, k.top, 0.05, 0.12);
    }
  }
  // Roof garden between the towers.
  ctx.b.group(() => {
    ctx.b.translate(0, pod.top - LOT_TOP, 0);
    for (const [x, z] of [[1.4, 0.5], [0.6, 1.4], [1.0, 1.0]] as const) tree(ctx, x, z, 0.3);
  });
}

export const RESIDENTIAL_TALL: { 3: readonly Archetype[]; large: readonly Archetype[] } = {
  3: [
    { name: 'slab block', build: slabBlock },
    { name: 'point tower', build: pointTower },
    { name: 'stepped block', build: steppedBlock },
  ],
  large: [
    { name: 'residential tower', build: residentialTower },
    { name: 'courtyard block', build: courtyardBlock },
    { name: 'twin towers', build: twinTowers },
  ],
};
