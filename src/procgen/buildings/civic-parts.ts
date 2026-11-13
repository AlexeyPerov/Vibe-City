// Parts shared by the public buildings of proto-2 (parks, services, waste plants): mirrored layouts,
// signs with simple emblems, benches, flower beds, hedges and the decor templates of the map (trees,
// bushes, street lamps — T10) merged into the building mesh, so a park uses the same trees as the
// forest around it (art/README: reuse the existing trees, bushes and lamps).

import { decorTemplate, type DecorId } from '../decor/templates.ts';
import { subWall, wallNormal, type Rgb, type Vec3, type Wall } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, pick, type Ctx } from './context.ts';
import { boxOnWall } from './parts.ts';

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
    ctx.b.translate(ctx.size, 0, 0).scale(-1, 1, 1);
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
