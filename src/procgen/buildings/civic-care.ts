// School and hospital (2×2, art/services.png). The school: a brick block with terracotta roofs, a
// central gable with a clock, a sports court and a playground in front. The hospital: a white
// multi-storey block with blue glass, a tall slab carrying the cross, an entrance canopy, an
// ambulance bay and, on some variants, a helipad on the roof.

import { boxWalls, wallNormal, type Rgb, type Wall } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { crossEmblem, flagPole, hedge, mirrored, plate } from './civic-parts.ts';
import { bush, door, facade, flatRoof, lot, patch, roofClutter, stoop, tree } from './parts.ts';

const COURT = hex(0xb5654a);
const SAND = hex(0xe3cc94);
const HOSPITAL_WHITE = hex(0xeceae4);
const HOSPITAL_GLASS = hex(0x5d9cc4);

/**
 * Clock face on a vertical wall: a white disc with two dark hands, centred `cx` along the wall and
 * `cy` above its foot, `out` in front of it (the gable above a wall stands a little proud of it).
 */
function clock(ctx: Ctx, wall: Wall, cx: number, cy: number, r: number, out: number): void {
  const n = wallNormal(wall);
  const len = Math.hypot(...wall.u);
  const at = (dx: number, dy: number, o: number): [number, number, number] => [
    wall.o[0] + (wall.u[0] / len) * (cx + dx) + n[0] * (out + o),
    wall.o[1] + cy + dy,
    wall.o[2] + (wall.u[2] / len) * (cx + dx) + n[2] * (out + o),
  ];
  // Counter-clockwise as seen from the front (u to the right, up is +y).
  const ring = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return at(Math.cos(a) * r, Math.sin(a) * r, 0);
  });
  ctx.b.polygon(ring, COMMON.white);
  ctx.b.quad(at(-0.004, 0, 0.003), at(0.004, 0, 0.003), at(0.004, r * 0.75, 0.003), at(-0.004, r * 0.75, 0.003), COMMON.frameDark);
  ctx.b.quad(at(0, -0.004, 0.004), at(r * 0.55, -0.004, 0.004), at(r * 0.55, 0.004, 0.004), at(0, 0.004, 0.004), COMMON.frameDark);
}

/** Basketball court: a red-brown pad with white lines and a hoop at the back. */
function court(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  patch(ctx, x0, z0, x1, z1, COURT);
  const w = 0.008;
  const y = 0.004;
  patch(ctx, x0 + 0.03, z0 + 0.03, x1 - 0.03, z0 + 0.03 + w, COMMON.paint, y);
  patch(ctx, x0 + 0.03, z1 - 0.03 - w, x1 - 0.03, z1 - 0.03, COMMON.paint, y);
  patch(ctx, x0 + 0.03, z0 + 0.03, x0 + 0.03 + w, z1 - 0.03, COMMON.paint, y);
  patch(ctx, x1 - 0.03 - w, z0 + 0.03, x1 - 0.03, z1 - 0.03, COMMON.paint, y);
  const mx = (x0 + x1) / 2;
  patch(ctx, mx - w / 2, z0 + 0.03, mx + w / 2, z1 - 0.03, COMMON.paint, y);
  const hz = (z0 + z1) / 2;
  ctx.b.box(x0 + 0.05, LOT_TOP, hz - 0.006, x0 + 0.062, LOT_TOP + 0.16, hz + 0.006, COMMON.metalDark);
  ctx.b.box(x0 + 0.062, LOT_TOP + 0.13, hz - 0.04, x0 + 0.07, LOT_TOP + 0.18, hz + 0.04, COMMON.white);
}

/** Playground: a sand pit with a slide and a swing frame. */
function playground(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  patch(ctx, x0, z0, x1, z1, SAND);
  const sx = x0 + (x1 - x0) * 0.3;
  const sz = (z0 + z1) / 2;
  ctx.b.box(sx - 0.035, LOT_TOP, sz - 0.035, sx + 0.035, LOT_TOP + 0.12, sz + 0.035, hex(0xe0b33a), { top: hex(0xd8473f) });
  ctx.b.hexahedron(
    [
      [sx + 0.035, LOT_TOP + 0.11, sz - 0.025], [sx + 0.2, LOT_TOP, sz - 0.025], [sx + 0.2, LOT_TOP, sz + 0.025], [sx + 0.035, LOT_TOP + 0.11, sz + 0.025],
      [sx + 0.035, LOT_TOP + 0.125, sz - 0.025], [sx + 0.2, LOT_TOP + 0.015, sz - 0.025], [sx + 0.2, LOT_TOP + 0.015, sz + 0.025], [sx + 0.035, LOT_TOP + 0.125, sz + 0.025],
    ],
    hex(0x3f7fbf),
  );
  const wx = x0 + (x1 - x0) * 0.78;
  for (const dz of [-0.09, 0.09]) ctx.b.box(wx - 0.006, LOT_TOP, sz + dz - 0.006, wx + 0.006, LOT_TOP + 0.15, sz + dz + 0.006, hex(0xc4553b));
  ctx.b.box(wx - 0.006, LOT_TOP + 0.15, sz - 0.096, wx + 0.006, LOT_TOP + 0.162, sz + 0.096, hex(0xc4553b));
  for (const dz of [-0.04, 0.04]) ctx.b.box(wx - 0.02, LOT_TOP + 0.05, sz + dz - 0.012, wx + 0.02, LOT_TOP + 0.058, sz + dz + 0.012, COMMON.frameDark);
}

/** A wing: brick walls, two floors of windows and a hip roof. */
function wing(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floorH: number, roof: Rgb, doorAt: number | null): void {
  const top = LOT_TOP + floorH * 2;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, ctx.scheme.wall, { top: null });
  boxWalls(x0, LOT_TOP, z0, x1, top, z1).forEach((w, i) => {
    const gap = i === 0 && doorAt !== null ? door(ctx, w, doorAt, 0.12, 0.17, ctx.scheme.door) : undefined;
    facade(ctx, w, { floors: 2, floorH, density: 6, fillY: 0.55, frame: ctx.scheme.trim, ...(gap ? { door: gap } : {}) });
  });
  ctx.b.box(x0 - 0.015, top - 0.012, z0 - 0.015, x1 + 0.015, top, z1 + 0.015, ctx.scheme.trim, { top: null });
  ctx.b.hipRoof(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, top, 0.26, roof);
}

function school(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const floorH = 0.25;
  const roof = ctx.scheme.roof;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Side wings and the central block with a front gable and a clock.
    wing(ctx, 0.14, 1.06, 0.72, 1.74, floorH, roof, null);
    wing(ctx, 1.28, 1.06, 1.86, 1.74, floorH, roof, null);
    const cx0 = 0.72;
    const cx1 = 1.28;
    const cz0 = 0.9;
    const cz1 = 1.8;
    const top = LOT_TOP + floorH * 2;
    ctx.b.box(cx0, LOT_TOP, cz0, cx1, top, cz1, shade(ctx.scheme.wall, 1.04), { top: null });
    const walls = boxWalls(cx0, LOT_TOP, cz0, cx1, top, cz1);
    const gap = door(ctx, walls[0], 0.28, 0.14, 0.18, ctx.scheme.door);
    facade(ctx, walls[0], { floors: 2, floorH, density: 6, door: gap, frame: ctx.scheme.trim });
    ctx.b.prism(cx0 - 0.02, cz0 - 0.02, cx1 + 0.02, cz1 + 0.02, top, 0.34, roof, 'z', shade(ctx.scheme.wall, 1.04));
    clock(ctx, walls[0], 0.28, floorH * 2 + 0.12, 0.06, 0.026);
    // Portico: a flat roof on two columns, steps.
    ctx.b.box(cx0 + 0.1, LOT_TOP + 0.2, cz0 - 0.14, cx1 - 0.1, LOT_TOP + 0.225, cz0, ctx.scheme.trim);
    for (const x of [cx0 + 0.11, cx1 - 0.125]) ctx.b.box(x, LOT_TOP, cz0 - 0.13, x + 0.016, LOT_TOP + 0.2, cz0 - 0.114, ctx.scheme.trim);
    stoop(ctx, walls[0], 0.28, 0.2, 0.18);
    patch(ctx, 0.9, MARGIN, 1.1, cz0 - 0.14, COMMON.paving);
    // Front yard: court and playground behind a hedge with a gate.
    court(ctx, 0.14, 0.14, 0.8, 0.78);
    playground(ctx, 1.2, 0.16, 1.86, 0.72);
    hedge(ctx, 0.1, 0.07, 0.86, 0.11);
    hedge(ctx, 1.14, 0.07, 1.9, 0.11);
    flagPole(ctx, 1.05, 0.86, 0.48, ctx.scheme.accent);
    tree(ctx, 0.14, 0.95, rand(ctx, 0.36, 0.42));
    tree(ctx, 1.86, 0.92, rand(ctx, 0.34, 0.42));
  });
}

/** Helipad: a dark square with a white ring and an H. */
function helipad(ctx: Ctx, x: number, z: number, r: number, y: number): void {
  ctx.b.box(x - r, y, z - r, x + r, y + 0.012, z + r, hex(0x4f5459), { top: hex(0x5a6066) });
  const t = r * 0.12;
  const yy = y + 0.013;
  const bar = (x0: number, z0: number, x1: number, z1: number): void => {
    ctx.b.rect({ o: [x0, yy, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, COMMON.white);
  };
  bar(x - r * 0.4, z - r * 0.45, x - r * 0.4 + t, z + r * 0.45);
  bar(x + r * 0.4 - t, z - r * 0.45, x + r * 0.4, z + r * 0.45);
  bar(x - r * 0.4, z - t / 2, x + r * 0.4, z + t / 2);
}

/** Ambulance: a white van with a red stripe; faces +X turned by `turns`. */
function ambulance(ctx: Ctx, x: number, z: number, turns: number): void {
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.07, 0.008, -0.03, 0.05, 0.075, 0.03, COMMON.white);
    ctx.b.box(0.05, 0.008, -0.028, 0.08, 0.055, 0.028, COMMON.white, { top: COMMON.frameDark });
    ctx.b.box(-0.071, 0.035, -0.031, 0.051, 0.047, 0.031, hex(0xd8343c), { top: null });
  });
}

/** A block of `floors` storeys with banded blue windows on every side. */
function block(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number, floorH: number, wall: Rgb): number {
  const top = LOT_TOP + floors * floorH;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, wall, { top: null });
  boxWalls(x0, LOT_TOP, z0, x1, top, z1).forEach((w) => facade(ctx, w, { floors, floorH, density: 7, fillX: 0.7, fillY: 0.5, glass: HOSPITAL_GLASS }));
  flatRoof(ctx, x0, z0, x1, z1, top, shade(wall, 0.92));
  return top;
}

function hospital(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const wall = HOSPITAL_WHITE;
  const floorH = 0.24;
  const cross = style(ctx, 2) === 0 ? hex(0xd8343c) : hex(0x2f6db5);
  mirrored(ctx, style(ctx, 4) >= 2, () => {
    // Driveway and the crossing in front of the entrance.
    patch(ctx, 0.6, MARGIN, 2 - MARGIN, 0.34, COMMON.asphalt);
    for (let i = 0; i < 5; i++) patch(ctx, 0.84 + i * 0.07, 0.1, 0.87 + i * 0.07, 0.3, COMMON.paint, 0.004);
    // Wings and the main block; the cross slab in front of the main block.
    const left = block(ctx, 0.14, 0.72, 0.62, 1.5, 3, floorH, shade(wall, 0.97));
    block(ctx, 1.38, 0.96, 1.86, 1.82, 4, floorH, shade(wall, 0.98));
    const top = block(ctx, 0.62, 0.84, 1.38, 1.62, 5, floorH, wall);
    roofClutter(ctx, 0.2, 0.8, 0.56, 1.4, left, 2);
    if (chance(ctx, 0.5)) helipad(ctx, 1.0, 1.24, 0.24, top);
    else roofClutter(ctx, 0.7, 0.95, 1.3, 1.5, top, 3);
    const sx0 = 0.9;
    const sx1 = 1.1;
    ctx.b.box(sx0, LOT_TOP, 0.78, sx1, top + 0.1, 0.84, wall, { top: shade(wall, 0.9) });
    const slab = boxWalls(sx0, LOT_TOP, 0.78, sx1, top + 0.1, 0.84)[0];
    plate(ctx, slab, 0.1, top - 0.2, 0.16, COMMON.white, crossEmblem(ctx, cross));
    // Glass entrance with a canopy on four columns.
    ctx.b.box(0.72, LOT_TOP, 0.62, 1.28, LOT_TOP + 0.22, 0.84, shade(wall, 0.95), { top: shade(wall, 0.88) });
    const hall = boxWalls(0.72, LOT_TOP, 0.62, 1.28, LOT_TOP + 0.22, 0.84)[0];
    ctx.b.rect({ o: [0.75, LOT_TOP + 0.01, 0.612], u: [0.5, 0, 0], v: [0, 0.17, 0] }, HOSPITAL_GLASS);
    door(ctx, hall, 0.28, 0.12, 0.16, shade(HOSPITAL_GLASS, 0.8));
    ctx.b.box(0.66, LOT_TOP + 0.2, 0.34, 1.34, LOT_TOP + 0.225, 0.64, hex(0x3f78b8));
    for (const [x, z] of [[0.68, 0.36], [1.31, 0.36]] as const) ctx.b.box(x, LOT_TOP, z, x + 0.016, LOT_TOP + 0.2, z + 0.016, COMMON.white);
    // Ambulance bay at the side.
    ctx.b.box(1.42, LOT_TOP + 0.2, 0.38, 1.9, LOT_TOP + 0.22, 0.92, shade(wall, 0.9));
    for (const z of [0.4, 0.88]) ctx.b.box(1.86, LOT_TOP, z, 1.876, LOT_TOP + 0.2, z + 0.016, COMMON.white);
    ambulance(ctx, 1.64, 0.62, 1);
    // Green at the left front.
    tree(ctx, 0.3, 0.38, rand(ctx, 0.4, 0.48));
    bush(ctx, 0.14, 0.62, 0.06);
    hedge(ctx, 0.12, 0.6, 0.56, 0.66);
    flagPole(ctx, 0.52, 0.18, 0.4, cross);
  });
}

export const CIVIC_CARE: { school: Archetype; hospital: Archetype } = {
  school: { name: 'school', build: school },
  hospital: { name: 'hospital', build: hospital },
};
