// Reusable building parts: lots, facades, doors, roof clutter, yard props.

import { subWall, wallNormal, wallSize, type Rgb, type Vec3, type Wall } from '../mesh-data.ts';
import { COMMON, shade } from '../palette.ts';
import { chance, glassFn, inLot, LOT_TOP, MARGIN, pick, rand, randInt, type Ctx } from './context.ts';

export type LotSurface = 'lawn' | 'paved' | 'gravel';

/** Lot slab over the whole footprint minus the sidewalk margin. */
export function lot(ctx: Ctx, surface: LotSurface): void {
  const s = ctx.size;
  const top = surface === 'lawn' ? COMMON.lawn : surface === 'paved' ? COMMON.paving : COMMON.concrete;
  ctx.b.box(MARGIN, 0, MARGIN, s - MARGIN, LOT_TOP, s - MARGIN, COMMON.curb, { top });
}

/** Flat patch lying on the lot (paths, parking, courtyards). */
export function patch(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, color: Rgb, lift = 0.002): void {
  ctx.b.rect({ o: [x0, LOT_TOP + lift, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, color);
}

/** Box sticking out of an axis-aligned wall: [x0, x1] along it, [y0, y1] up, `depth` outwards. */
export function boxOnWall(
  ctx: Ctx, wall: Wall, x0: number, x1: number, y0: number, y1: number, depth: number,
  color: Rgb, top: Rgb | null = color,
): void {
  const a = subWall(wall, x0, y0, x1, y1, 0);
  const n = wallNormal(wall);
  const p: Vec3 = a.o;
  const q: Vec3 = [
    a.o[0] + a.u[0] + a.v[0] + n[0] * depth,
    a.o[1] + a.u[1] + a.v[1] + n[1] * depth,
    a.o[2] + a.u[2] + a.v[2] + n[2] * depth,
  ];
  ctx.b.box(
    Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2]),
    Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2]),
    color, { top },
  );
}

export interface FacadeOptions {
  floors: number;
  floorH: number;
  /** Windows per world unit of wall width. */
  density: number;
  fillX?: number;
  fillY?: number;
  frame?: Rgb;
  /** Skip windows of the first `skipRows` floors (shopfronts, lobbies). */
  skipRows?: number;
  /** Leave a gap for a door: [x0, x1] along the wall on the ground floor. */
  door?: [number, number];
  glass?: Rgb;
}

/** Window grid sized by floors and density. The wall must start at the first floor level. */
export function facade(ctx: Ctx, wall: Wall, o: FacadeOptions): void {
  const [w] = wallSize(wall);
  const cols = Math.max(1, Math.round(w * o.density));
  const margin = Math.min(0.03, w * 0.08);
  const cellW = (w - 2 * margin) / cols;
  const sub = subWall(wall, 0, 0, w, o.floors * o.floorH);
  ctx.b.windowGrid(sub, {
    cols,
    rows: o.floors,
    marginX: margin,
    fillX: o.fillX ?? 0.5,
    fillY: o.fillY ?? 0.5,
    glass: glassFn(ctx, o.glass),
    ...(o.frame ? { frame: o.frame } : {}),
    include: (col, row) => {
      if (row < (o.skipRows ?? 0)) return false;
      if (row === 0 && o.door) {
        const c0 = margin + cellW * col;
        return c0 + cellW <= o.door[0] || c0 >= o.door[1];
      }
      return true;
    },
  });
}

/** Door with a frame at the bottom of a wall, centred at `cx`; returns its span along the wall. */
export function door(ctx: Ctx, wall: Wall, cx: number, width: number, height: number, color: Rgb, frame: Rgb = ctx.scheme.trim): [number, number] {
  const f = 0.008;
  ctx.b.rect(subWall(wall, cx - width / 2 - f, 0, cx + width / 2 + f, height + f, 0.004), frame);
  ctx.b.rect(subWall(wall, cx - width / 2, 0, cx + width / 2, height, 0.008), ctx.abandoned ? COMMON.boarded[0] : color);
  return [cx - width / 2 - f, cx + width / 2 + f];
}

/** Steps or a stoop in front of a door. */
export function stoop(ctx: Ctx, wall: Wall, cx: number, width: number, depth = 0.05): void {
  boxOnWall(ctx, wall, cx - width / 2, cx + width / 2, -0.001, 0.025, depth, COMMON.concrete);
}

export function chimney(ctx: Ctx, x: number, z: number, y0: number, y1: number, s: number, color: Rgb): void {
  ctx.b.box(x - s / 2, y0, z - s / 2, x + s / 2, y1, z + s / 2, color);
  ctx.b.box(x - s / 2 - 0.008, y1, z - s / 2 - 0.008, x + s / 2 + 0.008, y1 + 0.015, z + s / 2 + 0.008, COMMON.concreteDark);
}

/** Low wall around a flat roof. */
export function parapet(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, h: number, color: Rgb, t = 0.02): void {
  const b = ctx.b;
  b.box(x0, y, z0, x1, y + h, z0 + t, color);
  b.box(x0, y, z1 - t, x1, y + h, z1, color);
  b.box(x0, y, z0 + t, x0 + t, y + h, z1 - t, color);
  b.box(x1 - t, y, z0 + t, x1, y + h, z1 - t, color);
}

/** Flat roof membrane plus parapet. */
export function flatRoof(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, edge: Rgb, membrane: Rgb = COMMON.concreteDark): void {
  ctx.b.rect({ o: [x0, y + 0.001, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, membrane);
  parapet(ctx, x0, z0, x1, z1, y, 0.035, edge);
}

/** Air-con boxes, vents and an occasional tank on a flat roof. */
export function roofClutter(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, count: number): void {
  const b = ctx.b;
  for (let i = 0; i < count; i++) {
    const s = rand(ctx, 0.04, 0.08);
    const x = rand(ctx, x0 + s, x1 - s);
    const z = rand(ctx, z0 + s, z1 - s);
    const kind = randInt(ctx, 0, 2);
    if (kind === 0) b.box(x - s / 2, y, z - s / 2, x + s / 2, y + s * 0.6, z + s / 2, COMMON.metal);
    else if (kind === 1) b.cylinder(x, z, s * 0.35, y, y + s * 0.8, 6, COMMON.metalDark);
    else b.box(x - s * 0.7, y, z - s / 3, x + s * 0.7, y + s * 0.45, z + s / 3, shade(COMMON.metal, 0.9));
  }
}

export function antenna(ctx: Ctx, x: number, z: number, y: number, h: number): void {
  ctx.b.box(x - 0.006, y, z - 0.006, x + 0.006, y + h, z + 0.006, COMMON.metalDark);
}

/** Rooftop water tank on short legs. */
export function waterTank(ctx: Ctx, x: number, z: number, y: number, r: number, h: number): void {
  ctx.b.box(x - r * 0.8, y, z - r * 0.8, x + r * 0.8, y + h * 0.3, z + r * 0.8, COMMON.metalDark, { top: null });
  ctx.b.cylinder(x, z, r, y + h * 0.3, y + h, 8, COMMON.woodDark);
  ctx.b.cone(x, z, r * 1.05, y + h, y + h * 1.25, 8, COMMON.frameDark);
}

/** Sloped fabric awning along a wall at height `y`, optionally striped. */
export function awning(ctx: Ctx, wall: Wall, x0: number, x1: number, y: number, depth: number, a: Rgb, b: Rgb | null = null): void {
  const n = wallNormal(wall);
  const drop = depth * 0.55;
  const stripes = b ? Math.max(2, Math.round((x1 - x0) / 0.05)) : 1;
  const step = (x1 - x0) / stripes;
  for (let i = 0; i < stripes; i++) {
    const s = subWall(wall, x0 + i * step, y - drop, x0 + (i + 1) * step, y - drop, depth);
    const color = b && i % 2 === 1 ? b : a;
    const o = s.o;
    // Slope: from the outer low edge back up to the wall.
    ctx.b.rect({ o, u: s.u, v: [-n[0] * depth, drop, -n[2] * depth] }, color);
    // Valance hanging from the outer edge.
    ctx.b.rect({ o: [o[0], o[1] - 0.025, o[2]], u: s.u, v: [0, 0.025, 0] }, shade(color, 0.92));
  }
}

/** Box sign on a wall with a few light bars that read as lettering. */
export function sign(ctx: Ctx, wall: Wall, cx: number, y: number, w: number, h: number, color: Rgb, text: Rgb = COMMON.white): void {
  const depth = 0.015;
  boxOnWall(ctx, wall, cx - w / 2, cx + w / 2, y, y + h, depth, color);
  const lines = h > 0.07 ? 2 : 1;
  for (let i = 0; i < lines; i++) {
    const lw = w * (i === 0 ? 0.7 : 0.45);
    const ly = y + h * ((i + 1) / (lines + 1)) - h * 0.1;
    ctx.b.rect(subWall(wall, cx - lw / 2, ly, cx + lw / 2, ly + h * 0.2, depth + 0.003), text);
  }
}

/** Solid-parapet balcony: one box sticking out of the wall. */
export function balcony(ctx: Ctx, wall: Wall, cx: number, y: number, w: number, depth: number, color: Rgb): void {
  boxOnWall(ctx, wall, cx - w / 2, cx + w / 2, y, y + 0.06, depth, color);
}

/** Simple yard tree: trunk and a faceted crown; kept inside the lot. */
export function tree(ctx: Ctx, cx: number, cz: number, h: number): void {
  const b = ctx.b;
  const leaves = pick(ctx, COMMON.leaves);
  const x = inLot(ctx, cx, h * 0.33);
  const z = inLot(ctx, cz, h * 0.33);
  b.box(x - 0.012, LOT_TOP, z - 0.012, x + 0.012, LOT_TOP + h * 0.4, z + 0.012, COMMON.trunk, { top: null });
  const r = h * 0.32;
  b.cylinder(x, z, r * 0.7, LOT_TOP + h * 0.3, LOT_TOP + h * 0.62, 6, leaves, { topRadius: r, top: null, startAngle: 0.3 });
  b.cone(x, z, r, LOT_TOP + h * 0.62, LOT_TOP + h, 6, shade(leaves, 1.08), 0.3);
}

export function bush(ctx: Ctx, cx: number, cz: number, r: number): void {
  const color = pick(ctx, COMMON.leaves);
  const x = inLot(ctx, cx, r + 0.005);
  const z = inLot(ctx, cz, r + 0.005);
  ctx.b.cylinder(x, z, r, LOT_TOP, LOT_TOP + r * 0.8, 5, shade(color, 0.92), { topRadius: r * 0.8, top: null });
  ctx.b.cone(x, z, r * 0.8, LOT_TOP + r * 0.8, LOT_TOP + r * 1.5, 5, color);
}

/** Fence or hedge along the lot edges with a gap on the front side between gx0 and gx1. */
export function fence(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h: number, color: Rgb, gap: [number, number] | null, t = 0.012): void {
  const b = ctx.b;
  const y0 = LOT_TOP;
  if (gap) {
    if (gap[0] > x0) b.box(x0, y0, z0, gap[0], y0 + h, z0 + t, color);
    if (gap[1] < x1) b.box(gap[1], y0, z0, x1, y0 + h, z0 + t, color);
  } else {
    b.box(x0, y0, z0, x1, y0 + h, z0 + t, color);
  }
  b.box(x0, y0, z1 - t, x1, y0 + h, z1, color);
  b.box(x0, y0, z0 + t, x0 + t, y0 + h, z1 - t, color);
  b.box(x1 - t, y0, z0 + t, x1, y0 + h, z1 - t, color);
}

/** Small car facing along `axis`. */
export function car(ctx: Ctx, x: number, z: number, axis: 'x' | 'z'): void {
  const color = pick(ctx, COMMON.cars);
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z);
    if (axis === 'z') ctx.b.rotateY(1);
    ctx.b.box(-0.055, 0.008, -0.027, 0.055, 0.035, 0.027, color);
    ctx.b.box(-0.03, 0.035, -0.024, 0.025, 0.058, 0.024, COMMON.frameDark, { top: color });
  });
}

/** Asphalt parking with stall lines and a few cars; stalls run along x. */
export function parking(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  patch(ctx, x0, z0, x1, z1, COMMON.asphalt);
  const stalls = Math.max(1, Math.floor((x1 - x0) / 0.075));
  const step = (x1 - x0) / stalls;
  for (let i = 1; i < stalls; i++) {
    const x = x0 + i * step;
    patch(ctx, x - 0.004, z0 + 0.01, x + 0.004, z0 + (z1 - z0) * 0.55, COMMON.paint, 0.004);
  }
  if (z1 - z0 < 0.125) return;
  for (let i = 0; i < stalls; i++) {
    if (chance(ctx, 0.5)) car(ctx, x0 + (i + 0.5) * step, z0 + 0.062, 'z');
  }
}

/** Crates or pallets stacked in a yard. */
export function crates(ctx: Ctx, x: number, z: number, n: number): void {
  for (let i = 0; i < n; i++) {
    const s = rand(ctx, 0.035, 0.055);
    const px = x + rand(ctx, -0.05, 0.05);
    const pz = z + rand(ctx, -0.05, 0.05);
    const h = s * randInt(ctx, 1, 2);
    ctx.b.box(px - s / 2, LOT_TOP, pz - s / 2, px + s / 2, LOT_TOP + h, pz + s / 2, pick(ctx, COMMON.crates));
  }
}

/** Smokestack with red and white bands. */
export function stack(ctx: Ctx, x: number, z: number, y0: number, y1: number, r: number, bands = true): void {
  const b = ctx.b;
  if (!bands) {
    b.cylinder(x, z, r, y0, y1, 8, COMMON.concrete, { topRadius: r * 0.8, top: COMMON.frameDark });
    return;
  }
  const h = y1 - y0;
  const split = y0 + h * 0.72;
  b.cylinder(x, z, r, y0, split, 8, COMMON.concrete, { topRadius: r * 0.86, top: null });
  const seg = (y1 - split) / 3;
  for (let i = 0; i < 3; i++) {
    const ra = r * (0.86 - 0.04 * i);
    const rb = r * (0.86 - 0.04 * (i + 1));
    b.cylinder(x, z, ra, split + seg * i, split + seg * (i + 1), 8, i % 2 === 0 ? COMMON.red : COMMON.white, {
      topRadius: rb,
      top: i === 2 ? COMMON.frameDark : null,
    });
  }
}

/** Storage tank with a shallow conical roof. */
export function tank(ctx: Ctx, x: number, z: number, r: number, y0: number, h: number, color: Rgb): void {
  ctx.b.cylinder(x, z, r, y0, y0 + h, 10, color, { top: null });
  ctx.b.cone(x, z, r, y0 + h, y0 + h + r * 0.25, 10, shade(color, 0.9));
}

/** Pipe as a thin box between two points along x or z at height y. */
export function pipe(ctx: Ctx, a: [number, number], b: [number, number], y: number, t: number, color: Rgb): void {
  ctx.b.box(Math.min(a[0], b[0]) - t, y - t, Math.min(a[1], b[1]) - t, Math.max(a[0], b[0]) + t, y + t, Math.max(a[1], b[1]) + t, color);
}
