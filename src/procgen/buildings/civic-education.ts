// Schools of proto-3 (specs/proto-3/art/schools-health-parks.png). The primary school (2×2) is the
// proto-2 school: a brick block with terracotta roofs, a central gable with a clock, a sports court
// and a playground in front. The secondary school (4×4) is a campus: an L of three-storey brick wings
// with the clock gable, a gym under a barrel vault, a running track around a football field, and a
// bus bay with yellow school buses.

import { boxWalls, wallNormal, type Rgb, type Vec3, type Wall } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { court, flagPole, hedge, mirrored, playSet } from './civic-parts.ts';
import { highWindows, vault } from './industrial-parts.ts';
import { bush, car, door, facade, lot, patch, stoop, tree } from './parts.ts';

const TRACK = hex(0xb9553f);
const FIELD = hex(0x6fa457);
const BUS_YELLOW = hex(0xe9b631);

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

/** A wing: brick walls, `floors` floors of windows and a hip roof. */
function wing(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number, floorH: number, roof: Rgb, doorAt: number | null): void {
  const top = LOT_TOP + floorH * floors;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, ctx.scheme.wall, { top: null });
  boxWalls(x0, LOT_TOP, z0, x1, top, z1).forEach((w, i) => {
    const gap = i === 0 && doorAt !== null ? door(ctx, w, doorAt, 0.12, 0.17, ctx.scheme.door) : undefined;
    facade(ctx, w, { floors, floorH, density: 6, fillY: 0.55, frame: ctx.scheme.trim, ...(gap ? { door: gap } : {}) });
  });
  ctx.b.box(x0 - 0.015, top - 0.012, z0 - 0.015, x1 + 0.015, top, z1 + 0.015, ctx.scheme.trim, { top: null });
  ctx.b.hipRoof(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, top, 0.26, roof);
}

/** Entrance block: a front gable with a clock, a portico on two columns, steps; returns its front wall. */
function entrance(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number, floorH: number, roof: Rgb): Wall {
  const top = LOT_TOP + floorH * floors;
  const wall = shade(ctx.scheme.wall, 1.04);
  const cx = (x1 - x0) / 2;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, wall, { top: null });
  const walls = boxWalls(x0, LOT_TOP, z0, x1, top, z1);
  const gap = door(ctx, walls[0], cx, 0.14, 0.18, ctx.scheme.door);
  facade(ctx, walls[0], { floors, floorH, density: 6, door: gap, frame: ctx.scheme.trim });
  ctx.b.prism(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, top, 0.34, roof, 'z', wall);
  clock(ctx, walls[0], cx, floorH * floors + 0.12, 0.06, 0.026);
  ctx.b.box(x0 + 0.1, LOT_TOP + 0.2, z0 - 0.14, x1 - 0.1, LOT_TOP + 0.225, z0, ctx.scheme.trim);
  for (const x of [x0 + 0.11, x1 - 0.125]) ctx.b.box(x, LOT_TOP, z0 - 0.13, x + 0.016, LOT_TOP + 0.2, z0 - 0.114, ctx.scheme.trim);
  stoop(ctx, walls[0], cx, 0.2, 0.18);
  return walls[0];
}

function primarySchool(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const floorH = 0.25;
  const roof = ctx.scheme.roof;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Side wings and the central block with a front gable and a clock.
    wing(ctx, 0.14, 1.06, 0.72, 1.74, 2, floorH, roof, null);
    wing(ctx, 1.28, 1.06, 1.86, 1.74, 2, floorH, roof, null);
    entrance(ctx, 0.72, 0.9, 1.28, 1.8, 2, floorH, roof);
    patch(ctx, 0.9, MARGIN, 1.1, 0.76, COMMON.paving);
    // Front yard: court and playground behind a hedge with a gate.
    court(ctx, 0.14, 0.14, 0.8, 0.78);
    playSet(ctx, 1.2, 0.16, 1.86, 0.72);
    hedge(ctx, 0.1, 0.07, 0.86, 0.11);
    hedge(ctx, 1.14, 0.07, 1.9, 0.11);
    flagPole(ctx, 1.05, 0.86, 0.48, ctx.scheme.accent);
    tree(ctx, 0.14, 0.95, rand(ctx, 0.36, 0.42));
    tree(ctx, 1.86, 0.92, rand(ctx, 0.34, 0.42));
  });
}

/** School bus: a yellow box with a window band and a black bumper; faces +X turned by `turns`. */
function schoolBus(ctx: Ctx, x: number, z: number, turns: number): void {
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.16, 0.012, -0.036, 0.16, 0.085, 0.036, BUS_YELLOW, { top: shade(BUS_YELLOW, 1.06) });
    ctx.b.box(-0.15, 0.05, -0.0365, 0.13, 0.072, 0.0365, COMMON.frameDark, { top: null });
    ctx.b.box(0.16, 0.012, -0.034, 0.175, 0.05, 0.034, BUS_YELLOW, { top: COMMON.frameDark });
    ctx.b.rect({ o: [0.1601, 0.05, -0.03], u: [0, 0, 0.06], v: [0, 0.028, 0] }, COMMON.frameDark);
  });
}

/** Points of a stadium (a rectangle with round ends) around (cx, cz), counter-clockwise seen from above. */
function stadium(cx: number, cz: number, a: number, b: number, y: number, segments = 8): Vec3[] {
  const out: Vec3[] = [];
  const straight = a - b;
  for (let i = 0; i <= segments; i++) {
    const t = -Math.PI / 2 + (Math.PI * i) / segments;
    out.push([cx + straight + Math.cos(t) * b, y, cz + Math.sin(t) * b]);
  }
  for (let i = 0; i <= segments; i++) {
    const t = Math.PI / 2 + (Math.PI * i) / segments;
    out.push([cx - straight + Math.cos(t) * b, y, cz + Math.sin(t) * b]);
  }
  return out;
}

/** Running track around a football field with white lane lines and two goals. */
function sportsField(ctx: Ctx, cx: number, cz: number, a: number, b: number): void {
  const y = LOT_TOP;
  ctx.b.polygon(stadium(cx, cz, a, b, y + 0.002), TRACK);
  ctx.b.polygon(stadium(cx, cz, a - 0.05, b - 0.05, y + 0.003), COMMON.paint);
  ctx.b.polygon(stadium(cx, cz, a - 0.06, b - 0.06, y + 0.004), TRACK);
  ctx.b.polygon(stadium(cx, cz, a - 0.13, b - 0.13, y + 0.005), FIELD);
  const fx = a - b * 0.62;
  const fz = b - 0.2;
  const line = 0.008;
  patch(ctx, cx - line / 2, cz - fz, cx + line / 2, cz + fz, COMMON.paint, 0.006);
  for (const s of [-1, 1]) {
    const gx = cx + s * fx;
    patch(ctx, gx - line / 2, cz - fz, gx + line / 2, cz + fz, COMMON.paint, 0.006);
    // Goal: two posts and a crossbar, open towards the field.
    for (const dz of [-0.07, 0.07]) ctx.b.box(gx - 0.005, y, cz + dz - 0.005, gx + 0.005, y + 0.07, cz + dz + 0.005, COMMON.white);
    ctx.b.box(gx - 0.005, y + 0.07, cz - 0.075, gx + 0.005, y + 0.08, cz + 0.075, COMMON.white);
  }
}

function secondarySchool(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const floorH = 0.24;
  const roof = ctx.scheme.roof;
  const s = ctx.w;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // An L of three-storey wings: the long one at the back, the short one on the left, the entrance
    // gable where they meet the courtyard.
    wing(ctx, 0.18, 2.92, s - 0.18, s - 0.2, 3, floorH, roof, null);
    wing(ctx, 0.18, 1.86, 1.06, 2.92, 3, floorH, roof, null);
    entrance(ctx, 1.62, 2.72, 2.26, 3.5, 3, floorH, roof);
    patch(ctx, 1.84, 1.72, 2.04, 2.58, COMMON.paving);
    // Gym under a barrel vault at the back right.
    const gx0 = 2.62;
    const gx1 = s - 0.2;
    const gz0 = 1.86;
    const gz1 = 2.78;
    const gh = 0.4;
    const gymWall = shade(ctx.scheme.wallAlt, 0.95);
    ctx.b.box(gx0, LOT_TOP, gz0, gx1, LOT_TOP + gh, gz1, gymWall, { top: null });
    const gym = boxWalls(gx0, LOT_TOP, gz0, gx1, LOT_TOP + gh, gz1);
    for (const w of [gym[0], gym[2]]) highWindows(ctx, w, gh, 6);
    door(ctx, gym[0], 0.3, 0.12, 0.16, ctx.scheme.door);
    vault(ctx, gx0 - 0.01, gx1 + 0.01, (gz0 + gz1) / 2, (gz1 - gz0) / 2 + 0.01, LOT_TOP + gh, 8, shade(roof, 0.95), gymWall);
    // Track and field in front, bleachers on its back side.
    sportsField(ctx, 2.52, 0.94, 1.24, 0.7);
    for (let i = 0; i < 3; i++) ctx.b.box(1.9 + i * 0.03, LOT_TOP, 1.66 + i * 0.03, 3.14 - i * 0.03, LOT_TOP + 0.03 * (i + 1), 1.78, shade(COMMON.concrete, 1 - i * 0.04));
    // Bus bay with buses and cars on the left.
    patch(ctx, 0.18, MARGIN, 1.12, 1.7, COMMON.asphalt);
    for (let i = 0; i < 4; i++) patch(ctx, 0.26 + i * 0.22, 0.14, 0.27 + i * 0.22, 0.9, COMMON.paint, 0.004);
    schoolBus(ctx, 0.37, 0.52, 1);
    schoolBus(ctx, 0.59, 0.52, 1);
    if (chance(ctx, 0.5)) schoolBus(ctx, 0.81, 0.52, 1);
    for (const x of [0.3, 0.5, 0.7, 0.9]) if (chance(ctx, 0.6)) car(ctx, x, 1.3, 'z');
    // Green: trees between the parking and the field, along the front, a flag at the entrance.
    flagPole(ctx, 1.5, 2.5, 0.52, ctx.scheme.accent);
    tree(ctx, 1.2, 1.9, rand(ctx, 0.42, 0.5));
    tree(ctx, 1.2, 0.3, rand(ctx, 0.38, 0.46));
    tree(ctx, 1.22, 1.1, rand(ctx, 0.36, 0.44));
    tree(ctx, 2.4, 1.92, rand(ctx, 0.36, 0.42));
    bush(ctx, 1.4, 2.3, 0.07);
    bush(ctx, 2.42, 2.4, 0.06);
    hedge(ctx, 1.16, MARGIN + 0.02, 1.26, 1.7);
  });
}

export const CIVIC_EDUCATION: { primary_school: Archetype; secondary_school: Archetype } = {
  primary_school: { name: 'primary school', build: primarySchool },
  secondary_school: { name: 'secondary school', build: secondarySchool },
};
