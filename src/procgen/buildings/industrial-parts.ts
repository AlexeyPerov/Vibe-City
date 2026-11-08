// Industrial building parts: sheds, corrugation, roll-up doors, sawtooth roofs, trucks.

import { boxWalls, subWall, wallSize, type Rgb, type Vec3, type Wall } from '../mesh-data.ts';
import { COMMON, shade } from '../palette.ts';
import { glassFn, LOT_TOP, pick, type Ctx } from './context.ts';

/** Vertical corrugation ribs on a wall. */
export function ribs(ctx: Ctx, wall: Wall, step: number, color: Rgb): void {
  const [w, h] = wallSize(wall);
  const n = Math.floor(w / step);
  for (let i = 1; i < n; i++) {
    const x = (w * i) / n;
    ctx.b.rect(subWall(wall, x - 0.003, 0, x + 0.003, h, 0.002), color);
  }
}

/** Roll-up door with slats, centred at `cx` at the bottom of the wall. */
export function rollDoor(ctx: Ctx, wall: Wall, cx: number, w: number, h: number, color: Rgb): void {
  ctx.b.rect(subWall(wall, cx - w / 2 - 0.01, 0, cx + w / 2 + 0.01, h + 0.01, 0.004), COMMON.frameDark);
  ctx.b.rect(subWall(wall, cx - w / 2, 0, cx + w / 2, h, 0.008), color);
  for (let i = 1; i <= 3; i++) {
    const y = (h * i) / 4;
    ctx.b.rect(subWall(wall, cx - w / 2, y - 0.003, cx + w / 2, y + 0.003, 0.011), shade(color, 0.78));
  }
}

/** Band of high windows along a wall. */
export function highWindows(ctx: Ctx, wall: Wall, h: number, density = 8): void {
  const [w] = wallSize(wall);
  const sub = subWall(wall, 0, h * 0.62, w, h * 0.9);
  ctx.b.windowGrid(sub, { cols: Math.max(1, Math.round(w * density)), rows: 1, marginX: 0.03, fillX: 0.62, fillY: 0.8, glass: glassFn(ctx) });
}

export interface ShedSpec {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  h: number;
  roof: 'gable-x' | 'gable-z' | 'flat';
  roofH?: number;
  wall?: Rgb;
  roofColor?: Rgb;
  ribs?: boolean;
  windows?: boolean;
}

/** Industrial shed with corrugated walls; returns walls and eaves height. */
export function shed(ctx: Ctx, s: ShedSpec): { walls: [Wall, Wall, Wall, Wall]; top: number } {
  const wall = s.wall ?? ctx.scheme.wall;
  const top = LOT_TOP + s.h;
  ctx.b.box(s.x0, LOT_TOP, s.z0, s.x1, top, s.z1, wall, { top: s.roof === 'flat' ? (s.roofColor ?? ctx.scheme.roof) : null });
  const walls = boxWalls(s.x0, LOT_TOP, s.z0, s.x1, top, s.z1);
  const roofColor = s.roofColor ?? ctx.scheme.roof;
  const o = 0.015;
  if (s.roof === 'gable-x' || s.roof === 'gable-z') {
    ctx.b.prism(s.x0 - o, s.z0 - o, s.x1 + o, s.z1 + o, top, s.roofH ?? 0.08, roofColor, s.roof === 'gable-x' ? 'x' : 'z', wall);
  } else {
    ctx.b.box(s.x0 - 0.008, top - 0.02, s.z0 - 0.008, s.x1 + 0.008, top + 0.012, s.z1 + 0.008, shade(wall, 0.8), { top: null });
  }
  walls.forEach((w, i) => {
    if (s.ribs !== false) ribs(ctx, w, 0.07, shade(wall, 0.86));
    if (s.windows !== false && i % 2 === 1) highWindows(ctx, w, s.h);
  });
  return { walls, top };
}

/** Sawtooth roof over [x0, x1] x [z0, z1] at height y: glazed faces look to the front (-Z). */
export function sawtoothRoof(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, teeth: number, th: number, color: Rgb): void {
  const p = (z1 - z0) / teeth;
  const glass = glassFn(ctx);
  for (let i = 0; i < teeth; i++) {
    const za = z0 + i * p;
    const zb = za + p;
    ctx.b.rect({ o: [x0, y, za], u: [x1 - x0, 0, 0], v: [0, th, 0] }, glass());
    ctx.b.rect({ o: [x1, y, zb], u: [x0 - x1, 0, 0], v: [0, th, -p] }, color);
    ctx.b.tri([x0, y, zb], [x0, y, za], [x0, y + th, za], color);
    ctx.b.tri([x1, y, za], [x1, y, zb], [x1, y + th, za], color);
  }
}

/** Barrel vault along X with flat end walls; the +X end carries a door. */
export function vault(ctx: Ctx, x0: number, x1: number, zc: number, r: number, y0: number, segments: number, color: Rgb, end: Rgb): Vec3[] {
  const arc: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = (Math.PI * i) / segments;
    arc.push([0, y0 + r * Math.sin(t), zc - r * Math.cos(t)]);
  }
  for (let i = 0; i < segments; i++) {
    const a = arc[i]!;
    const b = arc[i + 1]!;
    ctx.b.quad([x0, a[1], a[2]], [x1, a[1], a[2]], [x1, b[1], b[2]], [x0, b[1], b[2]], color);
  }
  ctx.b.polygon(arc.map((p) => [x0, p[1], p[2]] as Vec3), end);
  ctx.b.polygon([arc[0]!, ...arc.slice(1).reverse()].map((p) => [x1, p[1], p[2]] as Vec3), end);
  return arc;
}

/**
 * Truck 0.26 long: cab plus trailer, facing +X turned by `turns` quarter turns
 * (1 faces -Z, the usual pose for backing onto a dock on a front wall).
 */
export function truck(ctx: Ctx, x: number, z: number, turns: number, trailer: Rgb = COMMON.white): void {
  const cab = pick(ctx, COMMON.cars);
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.13, 0.012, -0.034, 0.07, 0.08, 0.034, trailer);
    ctx.b.box(0.075, 0.012, -0.032, 0.13, 0.07, 0.032, cab, { top: shade(cab, 0.9) });
    ctx.b.rect({ o: [0.1301, 0.04, -0.026], u: [0, 0, 0.052], v: [0, 0.024, 0] }, COMMON.frameDark);
  });
}

/** Chain-link fence: thin grey rails. */
export function chainFence(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, gap: [number, number] | null): void {
  const c = COMMON.metal;
  const h = LOT_TOP + 0.06;
  const t = 0.006;
  if (gap) {
    ctx.b.box(x0, LOT_TOP, z0, gap[0], h, z0 + t, c);
    ctx.b.box(gap[1], LOT_TOP, z0, x1, h, z0 + t, c);
  } else ctx.b.box(x0, LOT_TOP, z0, x1, h, z0 + t, c);
  ctx.b.box(x0, LOT_TOP, z1 - t, x1, h, z1, c);
  ctx.b.box(x0, LOT_TOP, z0, x0 + t, h, z1, c);
  ctx.b.box(x1 - t, LOT_TOP, z0, x1, h, z1, c);
}
