// Parts shared by the public buildings (parks, services, waste plants; proto-2, sizes of proto-3):
// mirrored layouts, signs with simple emblems, benches, flower beds, hedges, railings, a play set and a
// sports court, a low-poly sphere, and the decor templates of the map (trees, bushes, street lamps —
// T10) merged into the building mesh, so a park uses the same trees as the forest around it
// (art/README: reuse the existing trees, bushes and lamps).

import { decorTemplate, type DecorId } from '../decor/templates.ts';
import { subWall, wallNormal, type Rgb, type Vec3, type Wall } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, pick, type Ctx } from './context.ts';
import { boxOnWall, patch } from './parts.ts';

export const FLOWERS: readonly Rgb[] = [hex(0xe8566b), hex(0xf2c94c), hex(0xf08ab0), hex(0xffffff), hex(0xb07ad8)];
export const SOIL = hex(0x6b4f36);
export const BENCH_WOOD = hex(0xb9824e);

/**
 * Runs `fn` mirrored across the footprint's vertical centre line when `flip` is set: the front stays at
 * −Z, left and right swap (MeshBuilder reverses the winding of mirrored faces).
 */
export function mirrored(ctx: Ctx, flip: boolean, fn: () => void): void {
  if (!flip) {
    fn();
    return;
  }
  ctx.b.group(() => {
    ctx.b.translate(ctx.w, 0, 0).scale(-1, 1, 1);
    fn();
  });
}

/**
 * A decor template (tree, bush, lamp) standing on the lot at (x, z), scaled and turned by quarter
 * turns. Its colours are the template's own (no building AO on top).
 */
export function decor(ctx: Ctx, id: DecorId, x: number, z: number, scale = 1, turns = 0): void {
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns).scale(scale);
    ctx.b.merge(decorTemplate(id).meshData);
  });
}

/** Horizontal reach of a decor template at `scale` (to keep it inside the lot). */
export function decorReach(id: DecorId, scale = 1): number {
  return decorTemplate(id).footprintRadius * scale;
}

/** Park bench along X (seat facing −Z when `turns` is 0), centred at (x, z). */
export function bench(ctx: Ctx, x: number, z: number, turns = 0): void {
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    const legs = COMMON.frameDark;
    ctx.b.box(-0.07, 0, -0.018, -0.062, 0.03, 0.018, legs);
    ctx.b.box(0.062, 0, -0.018, 0.07, 0.03, 0.018, legs);
    ctx.b.box(-0.075, 0.03, -0.02, 0.075, 0.038, 0.016, BENCH_WOOD);
    ctx.b.box(-0.075, 0.038, 0.014, 0.075, 0.07, 0.02, shade(BENCH_WOOD, 0.92));
  });
}

/** Flower bed: a soil rectangle with a curb and small blooms in rows. */
export function flowerBed(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + 0.02, z1, COMMON.curb, { top: SOIL });
  const cols = Math.max(1, Math.round((x1 - x0) / 0.05));
  const rows = Math.max(1, Math.round((z1 - z0) / 0.05));
  const sx = (x1 - x0) / cols;
  const sz = (z1 - z0) / rows;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const cx = x0 + sx * (i + 0.5);
      const cz = z0 + sz * (j + 0.5);
      const r = Math.min(sx, sz) * 0.3;
      const color = pick(ctx, FLOWERS);
      ctx.b.cone(cx, cz, r, LOT_TOP + 0.02, LOT_TOP + 0.02 + r * 1.6, 4, color, 0.4);
    }
  }
}

/** Clipped hedge along X or Z: a dark-green box with a lighter top. */
export function hedge(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h = 0.045): void {
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, COMMON.hedge, { top: shade(COMMON.hedge, 1.15) });
}

/** Square sign plate on a wall with an inner emblem drawn by `emblem` on the plate's front face. */
export function plate(ctx: Ctx, wall: Wall, cx: number, y: number, size: number, color: Rgb, emblem: (face: Wall) => void): void {
  const depth = 0.012;
  boxOnWall(ctx, wall, cx - size / 2, cx + size / 2, y, y + size, depth, color);
  emblem(subWall(wall, cx - size / 2, y, cx + size / 2, y + size, depth + 0.002));
}

/**
 * Point (u, v) of a wall face in fractions of its width and height, pushed `out` world units along
 * its outward normal (layers of an emblem stack outwards so they never z-fight).
 */
function facePoint(f: Wall, u: number, v: number, out: number): Vec3 {
  const n = wallNormal(f);
  return [
    f.o[0] + f.u[0] * u + f.v[0] * v + n[0] * out,
    f.o[1] + f.u[1] * u + f.v[1] * v + n[1] * out,
    f.o[2] + f.u[2] * u + f.v[2] * v + n[2] * out,
  ];
}

/** Convex polygon on a face from (u, v) fractions, counter-clockwise as seen from the front. */
function facePolygon(ctx: Ctx, f: Wall, points: readonly (readonly [number, number])[], out: number, color: Rgb): void {
  ctx.b.polygon(points.map(([u, v]) => facePoint(f, u, v, out)), color);
}

/** A cross (hospital) on a wall face: two bars, `t` of the face thick. */
export function crossEmblem(ctx: Ctx, color: Rgb, t = 0.28): (f: Wall) => void {
  return (f) => {
    const [a, b] = [0.5 - t / 2, 0.5 + t / 2];
    facePolygon(ctx, f, [[a, 0.14], [b, 0.14], [b, 0.86], [a, 0.86]], 0.001, color);
    facePolygon(ctx, f, [[0.14, a], [0.86, a], [0.86, b], [0.14, b]], 0.002, color);
  };
}

/** Shield badge with a gold star (police) on a wall face. */
export function shieldEmblem(ctx: Ctx): (f: Wall) => void {
  const blue = hex(0x2f5f9e);
  const gold = hex(0xf2c230);
  return (f) => {
    facePolygon(ctx, f, [[0.2, 0.34], [0.5, 0.08], [0.8, 0.34], [0.8, 0.9], [0.2, 0.9]], 0.001, blue);
    facePolygon(ctx, f, [[0.5, 0.32], [0.62, 0.55], [0.5, 0.78], [0.38, 0.55]], 0.002, gold);
    facePolygon(ctx, f, [[0.3, 0.5], [0.7, 0.5], [0.7, 0.6], [0.3, 0.6]], 0.003, gold);
  };
}

/** Flame (fire station) on a wall face: a red tongue with a yellow core. */
export function flameEmblem(ctx: Ctx): (f: Wall) => void {
  return (f) => {
    facePolygon(ctx, f, [[0.3, 0.14], [0.7, 0.14], [0.74, 0.46], [0.5, 0.9], [0.26, 0.46]], 0.001, hex(0xe0442f));
    facePolygon(ctx, f, [[0.4, 0.2], [0.6, 0.2], [0.62, 0.4], [0.5, 0.64], [0.38, 0.4]], 0.002, hex(0xf6c445));
  };
}

/** Recycling sign: three white arrowheads in a ring, on a green plate face. */
export function recycleEmblem(ctx: Ctx): (f: Wall) => void {
  const white = COMMON.white;
  return (f) => {
    facePolygon(ctx, f, [[0.36, 0.56], [0.64, 0.56], [0.5, 0.84]], 0.001, white);
    facePolygon(ctx, f, [[0.16, 0.2], [0.42, 0.2], [0.29, 0.44]], 0.001, white);
    facePolygon(ctx, f, [[0.58, 0.2], [0.84, 0.2], [0.71, 0.44]], 0.001, white);
  };
}

/** Low concrete planter box with a bush on it. */
export function planter(ctx: Ctx, x: number, z: number, s: number): void {
  ctx.b.box(x - s, LOT_TOP, z - s, x + s, LOT_TOP + 0.04, z + s, COMMON.concrete, { top: SOIL });
  decor(ctx, 'bush-round', x, z, Math.min(1, (s * 1.6) / decorReach('bush-round')));
}

/** Flag pole with a small flag in the accent colour. */
export function flagPole(ctx: Ctx, x: number, z: number, h: number, color: Rgb): void {
  ctx.b.box(x - 0.006, LOT_TOP, z - 0.006, x + 0.006, LOT_TOP + h, z + 0.006, COMMON.metal);
  ctx.b.box(x + 0.006, LOT_TOP + h - 0.08, z - 0.002, x + 0.1, LOT_TOP + h - 0.02, z + 0.002, color);
}

/** Roof railing: posts at the corners and a top rail around [x0, x1] × [z0, z1] at height y. */
export function railing(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, h: number, color: Rgb): void {
  const t = 0.008;
  for (const [x, z] of [[x0, z0], [x1 - t, z0], [x1 - t, z1 - t], [x0, z1 - t]] as const) ctx.b.box(x, y, z, x + t, y + h, z + t, color);
  ctx.b.box(x0, y + h - t, z0, x1, y + h, z0 + t, color);
  ctx.b.box(x0, y + h - t, z1 - t, x1, y + h, z1, color);
  ctx.b.box(x0, y + h - t, z0 + t, x0 + t, y + h, z1 - t, color);
  ctx.b.box(x1 - t, y + h - t, z0 + t, x1, y + h, z1 - t, color);
}

export const COURT = hex(0xb5654a);
export const SAND = hex(0xe3cc94);

/** Basketball court: a red-brown pad with white lines and a hoop at the back. */
export function court(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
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

/** Play set on a sand pit: a slide tower and a swing frame (school yards and the playground). */
export function playSet(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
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

/**
 * Low-poly sphere centred at (x, y, z): a cone cap at each pole and frustum bands between, `bands`
 * latitude steps and `segments` around (gas tanks, a water-tower globe).
 */
export function sphere(ctx: Ctx, x: number, y: number, z: number, r: number, segments: number, bands: number, color: Rgb, top: Rgb = color): void {
  const lat = (i: number): number => -Math.PI / 2 + (Math.PI * i) / bands;
  for (let i = 1; i < bands - 1; i++) {
    const a = lat(i);
    const b = lat(i + 1);
    ctx.b.cylinder(x, z, r * Math.cos(a), y + r * Math.sin(a), y + r * Math.sin(b), segments, i >= bands / 2 ? top : color, { topRadius: r * Math.cos(b), top: null });
  }
  const capR = r * Math.cos(lat(1));
  const capY = r * Math.sin(lat(bands - 1));
  ctx.b.cone(x, z, capR, y + capY, y + r, segments, top);
  ctx.b.group(() => {
    ctx.b.translate(x, y, z).scale(1, -1, 1);
    ctx.b.cone(0, 0, capR, capY, r, segments, color);
  });
}

/** White stripes of a pedestrian crossing across X from `x0`, `n` of them, on the lot. */
export function crossing(ctx: Ctx, x0: number, z0: number, z1: number, n: number): void {
  for (let i = 0; i < n; i++) patch(ctx, x0 + i * 0.07, z0, x0 + i * 0.07 + 0.03, z1, COMMON.paint, 0.004);
}
