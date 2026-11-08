// Commercial stage 3 (8-12 floor offices) and 2x2 (skyscrapers).

import type { Rgb } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { floorsThatFit, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { C_FLOOR, cblock } from './commercial-block.ts';
import { antenna, boxOnWall, flatRoof, lot, parking, patch, roofClutter, sign, tree } from './parts.ts';

const TALL_FLOOR = 0.21;

function glassOf(ctx: Ctx): Rgb {
  return ctx.abandoned ? COMMON.boarded[1] : ctx.scheme.glass;
}

/** Faceted glass drum with a light band at every floor. */
function glassDrum(ctx: Ctx, cx: number, cz: number, r: number, y0: number, floors: number, fh: number, segments: number): number {
  const top = y0 + floors * fh;
  ctx.b.cylinder(cx, cz, r, y0, top, segments, glassOf(ctx), { top: COMMON.concreteDark, startAngle: Math.PI / segments });
  for (let f = 1; f <= floors; f++) {
    const y = y0 + f * fh;
    ctx.b.cylinder(cx, cz, r * 1.02 + 0.004, y - 0.03, y, segments, shade(ctx.scheme.glass, 0.7), { top: null, startAngle: Math.PI / segments });
  }
  return top;
}

/** Crown band around the top of a box. */
function crown(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, top: number, color: Rgb): void {
  ctx.b.box(x0 - 0.01, top - 0.04, z0 - 0.01, x1 + 0.01, top + 0.03, z1 + 0.01, color, { top: null });
  flatRoof(ctx, x0, z0, x1, z1, top, color);
}

function glassOffice(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.6, 0.72);
  const d = rand(ctx, 0.5, 0.6);
  const x0 = 0.5 - w / 2;
  const z0 = 0.2;
  const floors = Math.min(8 + 2 * style(ctx, 3) + randInt(ctx, 0, 1), floorsThatFit(LOT_TOP, ctx.maxHeight - 0.2, C_FLOOR));
  const stone = pick(ctx, PALETTES.C.walls);
  const { walls, top } = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, style: 'curtain', wall: stone, doorX: w / 2 });
  crown(ctx, x0, z0, x0 + w, z0 + d, top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.08, z0 + 0.08, x0 + w - 0.08, z0 + d - 0.08, top, 3);
  ctx.b.box(x0 + w * 0.3, top, z0 + d * 0.3, x0 + w * 0.6, top + 0.1, z0 + d * 0.7, COMMON.metal);
  boxOnWall(ctx, walls[0], w / 2 - 0.12, w / 2 + 0.12, C_FLOOR * 0.8, C_FLOOR * 0.87, 0.09, COMMON.frameDark);
  patch(ctx, MARGIN + 0.02, MARGIN + 0.02, 1 - MARGIN - 0.02, z0 - 0.04, COMMON.paving, 0.003);
  for (const x of [0.16, 0.84]) tree(ctx, x, 0.12, rand(ctx, 0.26, 0.3));
  parking(ctx, MARGIN + 0.02, z0 + d + 0.04, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
}

function setbackOffice(ctx: Ctx): void {
  lot(ctx, 'paved');
  const w = rand(ctx, 0.76, 0.84);
  const d = rand(ctx, 0.56, 0.64);
  const x0 = 0.5 - w / 2;
  const z0 = 0.16;
  const stone = pick(ctx, PALETTES.C.walls);
  const pod = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors: 3, style: 'grid', wall: stone, shopfront: true, doorX: w / 2, density: 8 });
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, pod.top, ctx.scheme.trim);
  const inset = rand(ctx, 0.1, 0.14);
  const floors = Math.min(randInt(ctx, 5, 8), floorsThatFit(pod.top, ctx.maxHeight - 0.25, C_FLOOR));
  const t = cblock(ctx, { x0: x0 + inset, z0: z0 + inset, x1: x0 + w - inset, z1: z0 + d - inset * 0.6, floors, y0: pod.top, style: style(ctx, 2) === 0 ? 'curtain' : 'ribbon', wall: stone });
  crown(ctx, x0 + inset, z0 + inset, x0 + w - inset, z0 + d - inset * 0.6, t.top, ctx.scheme.trim);
  roofClutter(ctx, x0 + inset + 0.05, z0 + inset + 0.05, x0 + w - inset - 0.05, z0 + d - inset - 0.05, t.top, 3);
  sign(ctx, pod.walls[0], w / 2, C_FLOOR * 2.6, w * 0.4, 0.06, pick(ctx, PALETTES.C.accents));
  parking(ctx, MARGIN + 0.02, z0 + d + 0.04, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02);
}

function octagonTower(ctx: Ctx): void {
  lot(ctx, 'paved');
  const stone = pick(ctx, PALETTES.C.walls);
  const pod = cblock(ctx, { x0: 0.14, z0: 0.16, x1: 0.86, z1: 0.84, floors: 2, style: 'grid', wall: stone, shopfront: true, doorX: 0.36, density: 7 });
  flatRoof(ctx, 0.14, 0.16, 0.86, 0.84, pod.top, ctx.scheme.trim, COMMON.lawnDark);
  const floors = Math.min(randInt(ctx, 8, 11), floorsThatFit(pod.top, ctx.maxHeight - 0.3, C_FLOOR));
  const r = rand(ctx, 0.25, 0.29);
  const sides = style(ctx, 2) === 0 ? 8 : 6;
  const top = glassDrum(ctx, 0.5, 0.52, r, pod.top, floors, C_FLOOR, sides);
  ctx.b.cylinder(0.5, 0.52, r * 0.55, top, top + 0.1, sides, ctx.scheme.trim, { top: COMMON.concreteDark, startAngle: Math.PI / sides });
  antenna(ctx, 0.5, 0.52, top + 0.1, 0.16);
  for (const x of [0.1, 0.9]) tree(ctx, x, 0.1, rand(ctx, 0.24, 0.28));
}

function steppedSkyscraper(ctx: Ctx): void {
  lot(ctx, 'paved');
  const stone = pick(ctx, PALETTES.C.walls);
  const budget = floorsThatFit(LOT_TOP, ctx.maxHeight - 0.6, TALL_FLOOR);
  const tiers: [number, number][] = [
    [rand(ctx, 1.2, 1.3), randInt(ctx, 6, 8)],
    [rand(ctx, 0.95, 1.02), randInt(ctx, 5, 7)],
    [rand(ctx, 0.66, 0.74), randInt(ctx, 4, 6)],
  ];
  let y = LOT_TOP;
  let used = 0;
  const cz = 1.04;
  tiers.forEach(([s, f], i) => {
    const floors = Math.max(1, Math.min(f, budget - used - (tiers.length - 1 - i) * 2));
    used += floors;
    const k = cblock(ctx, { x0: 1 - s / 2, z0: cz - s / 2, x1: 1 + s / 2, z1: cz + s / 2, floors, floorH: TALL_FLOOR, y0: y, style: 'curtain', wall: stone, doorX: i === 0 ? s / 2 : undefined });
    crown(ctx, 1 - s / 2, cz - s / 2, 1 + s / 2, cz + s / 2, k.top, ctx.scheme.trim);
    y = k.top;
  });
  // Spire, or a pyramid crown.
  if (style(ctx, 2) === 0) {
    ctx.b.box(0.92, y, cz - 0.08, 1.08, y + 0.14, cz + 0.08, COMMON.metal);
    ctx.b.cylinder(1, cz, 0.02, y + 0.14, Math.min(y + 0.55, ctx.maxHeight - 0.02), 6, COMMON.metal, { topRadius: 0.004 });
  } else {
    const s = tiers[2]![0] / 2;
    ctx.b.pyramid(1 - s, cz - s, 1 + s, cz + s, y, Math.min(0.45, ctx.maxHeight - y - 0.02), shade(ctx.scheme.glass, 0.8));
  }
  for (const x of [0.25, 0.6, 1.4, 1.75]) tree(ctx, x, 0.2, rand(ctx, 0.3, 0.36));
  patch(ctx, 0.9, MARGIN, 1.1, cz - 0.62, COMMON.path);
}

function slabTower(ctx: Ctx): void {
  lot(ctx, 'paved');
  const stone = pick(ctx, PALETTES.C.walls);
  const pod = cblock(ctx, { x0: 0.2, z0: 0.3, x1: 1.8, z1: 1.6, floors: 3, floorH: TALL_FLOOR, style: 'grid', wall: stone, shopfront: true, doorX: 0.8, density: 6 });
  flatRoof(ctx, 0.2, 0.3, 1.8, 1.6, pod.top, ctx.scheme.trim);
  const w = rand(ctx, 1.1, 1.3);
  const d = rand(ctx, 0.48, 0.56);
  const x0 = 1 - w / 2;
  const z0 = 0.95 - d / 2;
  const floors = Math.min(randInt(ctx, 16, 20), floorsThatFit(pod.top, ctx.maxHeight - 0.25, TALL_FLOOR));
  const t = cblock(ctx, { x0, z0, x1: x0 + w, z1: z0 + d, floors, floorH: TALL_FLOOR, y0: pod.top, style: 'curtain', wall: stone });
  // Vertical fins on the long sides.
  const fins = 6;
  for (let i = 0; i <= fins; i++) {
    const u = (w * i) / fins;
    boxOnWall(ctx, t.walls[0], Math.max(0, u - 0.01), Math.min(w, u + 0.01), 0, t.top - pod.top, 0.035, ctx.scheme.trim);
    boxOnWall(ctx, t.walls[2], Math.max(0, u - 0.01), Math.min(w, u + 0.01), 0, t.top - pod.top, 0.035, ctx.scheme.trim);
  }
  flatRoof(ctx, x0, z0, x0 + w, z0 + d, t.top, ctx.scheme.trim);
  // Helipad, or a plant room with masts.
  const hx = x0 + w * 0.3;
  const hz = z0 + d / 2;
  if (style(ctx, 2) === 0) {
    ctx.b.cylinder(hx, hz, d * 0.38, t.top, t.top + 0.03, 10, COMMON.frameDark);
    for (const [a, b, c, e] of [[-0.06, -0.08, -0.04, 0.08], [0.04, -0.08, 0.06, 0.08], [-0.04, -0.01, 0.04, 0.01]] as const) {
      ctx.b.rect({ o: [hx + a, t.top + 0.032, hz + b], u: [c - a, 0, 0], v: [0, 0, e - b] }, COMMON.white);
    }
  } else {
    ctx.b.box(hx - 0.2, t.top, hz - d * 0.3, hx + 0.2, t.top + 0.16, hz + d * 0.3, ctx.scheme.trim);
    for (const dx of [-0.12, 0.12]) antenna(ctx, hx + dx, hz, t.top + 0.16, 0.3);
  }
  roofClutter(ctx, x0 + w * 0.6, z0 + 0.06, x0 + w - 0.06, z0 + d - 0.06, t.top, 3);
  for (const x of [0.3, 0.75, 1.25, 1.7]) tree(ctx, x, 0.18, rand(ctx, 0.3, 0.36));
}

function roundTower(ctx: Ctx): void {
  lot(ctx, 'paved');
  const stone = pick(ctx, PALETTES.C.walls);
  const pod = cblock(ctx, { x0: 0.3, z0: 0.3, x1: 1.7, z1: 1.7, floors: 2, floorH: TALL_FLOOR, style: 'grid', wall: stone, shopfront: true, doorX: 0.7, density: 6 });
  flatRoof(ctx, 0.3, 0.3, 1.7, 1.7, pod.top, ctx.scheme.trim, COMMON.lawnDark);
  const budget = floorsThatFit(pod.top, ctx.maxHeight - 0.7, TALL_FLOOR);
  const f1 = Math.min(randInt(ctx, 8, 10), budget - 6);
  const f2 = Math.min(randInt(ctx, 5, 7), budget - f1 - 2);
  const f3 = Math.max(2, Math.min(randInt(ctx, 3, 4), budget - f1 - f2));
  let y = pod.top;
  const sides = style(ctx, 2) === 0 ? 12 : 8;
  for (const [r, f] of [[0.58, f1], [0.47, f2], [0.36, f3]] as const) {
    y = glassDrum(ctx, 1, 1, r, y, f, TALL_FLOOR, sides);
    ctx.b.cylinder(1, 1, r + 0.02, y, y + 0.03, sides, ctx.scheme.trim, { top: COMMON.concreteDark, startAngle: Math.PI / sides });
    y += 0.03;
  }
  ctx.b.cone(1, 1, 0.3, y, Math.min(y + 0.55, ctx.maxHeight - 0.02), sides, ctx.scheme.trim, Math.PI / sides);
  for (const x of [0.2, 0.6, 1.4, 1.8]) tree(ctx, x, 0.16, rand(ctx, 0.3, 0.36));
}

export const COMMERCIAL_TALL: { 3: readonly Archetype[]; large: readonly Archetype[] } = {
  3: [
    { name: 'glass office', build: glassOffice },
    { name: 'set-back office', build: setbackOffice },
    { name: 'octagon tower', build: octagonTower },
  ],
  large: [
    { name: 'stepped skyscraper', build: steppedSkyscraper },
    { name: 'slab tower', build: slabTower },
    { name: 'round tower', build: roundTower },
  ],
};
