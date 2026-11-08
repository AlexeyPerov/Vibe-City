// Industrial stage 3 (silos, tanks, process plants) and 2x2 complexes.

import type { Rgb, Vec3 } from '../mesh-data.ts';
import { COMMON, PALETTES, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { highWindows, rollDoor, sawtoothRoof, shed, truck } from './industrial-parts.ts';
import { crates, flatRoof, lot, patch, pipe, stack, tank } from './parts.ts';

/** Silo with a conical cap. */
function silo(ctx: Ctx, x: number, z: number, r: number, h: number, color: Rgb): number {
  ctx.b.cylinder(x, z, r, LOT_TOP, LOT_TOP + h, 10, color, { top: null });
  ctx.b.cone(x, z, r, LOT_TOP + h, LOT_TOP + h + r * 0.6, 10, shade(color, 0.85));
  return LOT_TOP + h + r * 0.6;
}

/** Slim process column with platform rings. */
function column(ctx: Ctx, x: number, z: number, r: number, h: number, color: Rgb): void {
  ctx.b.cylinder(x, z, r, LOT_TOP, LOT_TOP + h, 8, color, { top: COMMON.metalDark });
  for (let y = 0.35; y < h - 0.1; y += 0.4) {
    ctx.b.cylinder(x, z, r + 0.018, LOT_TOP + y, LOT_TOP + y + 0.012, 8, ctx.scheme.accent);
  }
}

/** Sloped conveyor gallery from `a` (low) to `b` (high), both on the same z. */
function conveyor(ctx: Ctx, from: Vec3, to: Vec3, w: number, color: Rgb): void {
  // Corners must run from low x to high x to keep the winding outward.
  const [a, b] = from[0] <= to[0] ? [from, to] : [to, from];
  const t = 0.04;
  const z0 = a[2] - w / 2;
  const z1 = a[2] + w / 2;
  ctx.b.hexahedron(
    [
      [a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1],
      [a[0], a[1] + t, z0], [b[0], b[1] + t, z0], [b[0], b[1] + t, z1], [a[0], a[1] + t, z1],
    ],
    color,
  );
  // Trestle under the middle.
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  ctx.b.box(mx - 0.008, LOT_TOP, a[2] - 0.008, mx + 0.008, my, a[2] + 0.008, COMMON.metalDark);
}

/** Pipe rack: posts with a bundle of pipes along x. */
function pipeRack(ctx: Ctx, x0: number, x1: number, z: number, y: number): void {
  for (let x = x0; x <= x1 + 1e-6; x += 0.2) ctx.b.box(x - 0.008, LOT_TOP, z - 0.03, x + 0.008, y, z + 0.03, COMMON.metalDark, { top: null });
  pipe(ctx, [x0, z - 0.016], [x1, z - 0.016], y + 0.01, 0.01, COMMON.metal);
  pipe(ctx, [x0, z + 0.016], [x1, z + 0.016], y + 0.01, 0.01, ctx.scheme.accent);
}

function siloPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const hall = shed(ctx, { x0: 0.1, z0: 0.56, x1: 0.48, z1: 0.9, h: rand(ctx, 0.34, 0.42), roof: 'gable-x', roofH: 0.09 });
  rollDoor(ctx, hall.walls[0], 0.19, 0.14, 0.2, ctx.scheme.accent);
  const n = 3 + style(ctx, 2);
  const r = rand(ctx, 0.06, 0.075);
  const h = rand(ctx, 1.1, 1.5);
  const color = pick(ctx, [COMMON.concrete, COMMON.white, COMMON.metal]);
  let siloTop = 0;
  for (let i = 0; i < n; i++) siloTop = silo(ctx, 0.88 - r - i * (2 * r + 0.012), 0.24, r, h, color);
  // Elevator tower and the gallery over the silos.
  const tx = 0.88 - n * (2 * r + 0.012) - 0.06;
  const towerTop = Math.min(siloTop + 0.3, ctx.maxHeight - 0.05);
  ctx.b.box(tx - 0.05, LOT_TOP, 0.19, tx + 0.05, towerTop, 0.29, pick(ctx, PALETTES.I.wallsAlt), { top: ctx.scheme.roof });
  ctx.b.box(tx, siloTop - 0.02, 0.215, 0.88, siloTop + 0.04, 0.265, ctx.scheme.wall);
  conveyor(ctx, [0.3, hall.top - 0.04, 0.24], [tx - 0.05, towerTop - 0.2, 0.24], 0.04, COMMON.metal);
  truck(ctx, 0.3, 0.16, 0);
  crates(ctx, 0.62, 0.64, 2);
}

function tankFarm(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const n = 2 + style(ctx, 2);
  const r = n === 2 ? rand(ctx, 0.15, 0.17) : rand(ctx, 0.11, 0.13);
  const colors = [COMMON.white, COMMON.metal, ctx.scheme.wall];
  for (let i = 0; i < n; i++) tank(ctx, 0.1 + r + i * (2 * r + 0.04), 0.86 - r, r, LOT_TOP, rand(ctx, 0.3, 0.45), pick(ctx, colors));
  // Bund wall around the tanks.
  const bz = 0.86 - 2 * r - 0.04;
  ctx.b.box(MARGIN + 0.02, LOT_TOP, bz, 0.92, LOT_TOP + 0.03, bz + 0.015, COMMON.concrete);
  const proc = shed(ctx, { x0: 0.5, z0: 0.12, x1: 0.84, z1: 0.36, h: rand(ctx, 0.46, 0.56), roof: 'flat', wall: pick(ctx, PALETTES.I.wallsAlt) });
  rollDoor(ctx, proc.walls[0], 0.1, 0.1, 0.16, ctx.scheme.accent);
  pipeRack(ctx, 0.14, 0.5, 0.42, 0.18);
  const fx = 0.18;
  const fh = rand(ctx, 1.6, 2.2);
  ctx.b.cylinder(fx, 0.2, 0.025, LOT_TOP, LOT_TOP + fh, 6, COMMON.metal, { topRadius: 0.018, top: null });
  ctx.b.cylinder(fx, 0.2, 0.03, LOT_TOP + fh, LOT_TOP + fh + 0.08, 6, COMMON.orange, { topRadius: 0.035 });
  for (const y of [0.5, 1.0, 1.5]) if (y < fh) ctx.b.box(fx - 0.04, LOT_TOP + y, 0.16, fx + 0.04, LOT_TOP + y + 0.01, 0.24, COMMON.metalDark);
}

function processPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  // Open steel frame with floors.
  const fx0 = 0.14;
  const fz0 = 0.4;
  const s = 0.24;
  const fh = rand(ctx, 0.9, 1.2);
  for (const [x, z] of [[fx0, fz0], [fx0 + s, fz0], [fx0, fz0 + s], [fx0 + s, fz0 + s]] as const) {
    ctx.b.box(x - 0.01, LOT_TOP, z - 0.01, x + 0.01, LOT_TOP + fh, z + 0.01, ctx.scheme.accent, { top: null });
  }
  for (let y = 0.25; y <= fh + 1e-6; y += 0.25) ctx.b.box(fx0 - 0.02, LOT_TOP + y - 0.015, fz0 - 0.02, fx0 + s + 0.02, LOT_TOP + y, fz0 + s + 0.02, COMMON.metalDark);
  ctx.b.box(fx0 + 0.04, LOT_TOP, fz0 + 0.04, fx0 + s - 0.04, LOT_TOP + fh * 0.7, fz0 + s - 0.04, COMMON.metal);
  const colH = Math.min(rand(ctx, 1.7, 2.3), ctx.maxHeight - 0.1);
  column(ctx, 0.56, 0.62, rand(ctx, 0.05, 0.065), colH, COMMON.white);
  const second = rand(ctx, 0.04, 0.055);
  const secondH = colH * rand(ctx, 0.7, 0.85);
  if (style(ctx, 2) === 0) column(ctx, 0.7, 0.7, second, secondH, COMMON.metal);
  else tank(ctx, 0.78, 0.62, 0.09, LOT_TOP, 0.3, COMMON.white);
  stack(ctx, 0.82, 0.3, LOT_TOP, Math.min(LOT_TOP + rand(ctx, 2.4, 2.9), ctx.maxHeight - 0.02), 0.05, true);
  const hall = shed(ctx, { x0: 0.46, z0: 0.12, x1: 0.74, z1: 0.32, h: 0.3, roof: 'flat' });
  highWindows(ctx, hall.walls[0], 0.3);
  pipeRack(ctx, 0.16, 0.76, 0.82, 0.22);
  pipe(ctx, [fx0 + s, 0.52], [0.56, 0.52], LOT_TOP + 0.5, 0.012, COMMON.metal);
}

function industrialComplex(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const h = rand(ctx, 0.42, 0.5);
  const hall = shed(ctx, { x0: 0.14, z0: 0.6, x1: 1.3, z1: 1.4, h, roof: 'flat', windows: false });
  sawtoothRoof(ctx, 0.14, 0.6, 1.3, 1.4, hall.top, 5, 0.14, ctx.scheme.roof);
  for (const u of [0.25, 0.55, 0.85]) rollDoor(ctx, hall.walls[0], u, 0.18, h * 0.6, ctx.scheme.accent);
  highWindows(ctx, hall.walls[1], h);
  const banded = style(ctx, 2) === 0;
  const sh = Math.min(rand(ctx, 3.6, 4.6), ctx.maxHeight - 0.05);
  stack(ctx, 1.5, 1.5, LOT_TOP, LOT_TOP + sh, 0.08, banded);
  stack(ctx, 1.72, 1.5, LOT_TOP, LOT_TOP + sh * rand(ctx, 0.8, 0.95), 0.07, banded);
  for (const [x, z, r] of [[1.55, 0.3, 0.16], [1.55, 0.7, 0.12], [1.8, 0.95, 0.09]] as const) tank(ctx, x, z, r, LOT_TOP, rand(ctx, 0.4, 0.6), pick(ctx, [COMMON.white, COMMON.metal]));
  for (let i = 0; i < 2; i++) silo(ctx, 0.3 + i * 0.2, 0.28, 0.085, rand(ctx, 1.2, 1.5), COMMON.concrete);
  conveyor(ctx, [0.9, LOT_TOP + 0.05, 0.28], [0.42, LOT_TOP + 1.2, 0.28], 0.05, COMMON.metal);
  pipeRack(ctx, 1.32, 1.86, 1.2, 0.3);
  truck(ctx, 1.05, 0.38, 0);
  truck(ctx, 0.8, 0.12, 0, ctx.scheme.accent);
  crates(ctx, 1.85, 0.3, 3);
}

function steelworks(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const bx = 1.35;
  const bz = 0.85;
  const rust = pick(ctx, [PALETTES.I.roofs[3]!, PALETTES.I.walls[3]!, COMMON.metalDark]);
  // Blast furnace: stacked frustums with platforms.
  ctx.b.cylinder(bx, bz, 0.24, LOT_TOP, LOT_TOP + 0.45, 10, COMMON.concreteDark, { top: null });
  ctx.b.cylinder(bx, bz, 0.24, LOT_TOP + 0.45, LOT_TOP + 1.5, 10, rust, { topRadius: 0.17, top: null });
  ctx.b.cylinder(bx, bz, 0.17, LOT_TOP + 1.5, LOT_TOP + 2.2, 10, shade(rust, 0.9), { topRadius: 0.1, top: COMMON.frameDark });
  for (const y of [0.45, 1.0, 1.5]) ctx.b.box(bx - 0.3, LOT_TOP + y, bz - 0.3, bx + 0.3, LOT_TOP + y + 0.02, bz + 0.3, COMMON.metalDark);
  ctx.b.cylinder(bx + 0.06, bz, 0.03, LOT_TOP + 2.2, Math.min(LOT_TOP + 2.9, ctx.maxHeight - 0.02), 6, rust);
  // Hot stoves.
  const stoves = 3 - style(ctx, 2);
  for (let i = 0; i < stoves; i++) {
    const x = 0.95 + i * 0.25;
    const h = rand(ctx, 1.3, 1.6);
    ctx.b.cylinder(x, 1.55, 0.1, LOT_TOP, LOT_TOP + h, 10, COMMON.metal, { top: null });
    ctx.b.cone(x, 1.55, 0.1, LOT_TOP + h, LOT_TOP + h + 0.1, 10, COMMON.metalDark);
  }
  const cast = shed(ctx, { x0: 0.12, z0: 0.3, x1: 0.95, z1: 0.9, h: rand(ctx, 0.5, 0.6), roof: 'gable-x', roofH: 0.16 });
  for (const u of [0.2, 0.5]) rollDoor(ctx, cast.walls[0], u, 0.18, 0.3, ctx.scheme.accent);
  const sh = Math.min(rand(ctx, 3.2, 4.2), ctx.maxHeight - 0.05);
  stack(ctx, 0.3, 1.5, LOT_TOP, LOT_TOP + sh, 0.08, true);
  // Ore pile and slag cars.
  ctx.b.pyramid(0.15, 1.1, 0.65, 1.45, LOT_TOP, 0.22, pick(ctx, [COMMON.woodDark, COMMON.concreteDark]));
  for (let i = 0; i < 3; i++) ctx.b.box(1.05 + i * 0.14, LOT_TOP, 0.18, 1.17 + i * 0.14, LOT_TOP + 0.06, 0.26, COMMON.metalDark);
  pipe(ctx, [0.95, bz], [bx - 0.24, bz], LOT_TOP + 0.9, 0.025, rust);
}

function chemicalPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const colors = [COMMON.white, COMMON.metal, ctx.scheme.wall];
  const tanks: [number, number, number][] = [[0.35, 1.55, 0.2], [0.8, 1.6, 0.16], [1.2, 1.62, 0.14], [0.35, 1.08, 0.15]];
  for (const [x, z, r] of tanks) tank(ctx, x, z, r, LOT_TOP, rand(ctx, 0.35, 0.6), pick(ctx, colors));
  const cols = 3 + style(ctx, 2);
  for (let i = 0; i < cols; i++) column(ctx, 0.95 + i * 0.18, 0.95, rand(ctx, 0.05, 0.075), Math.min(rand(ctx, 2.2, 3.3), ctx.maxHeight - 0.1), pick(ctx, colors));
  pipeRack(ctx, 0.2, 1.8, 0.72, 0.32);
  pipeRack(ctx, 0.2, 1.4, 1.3, 0.26);
  const ctrl = shed(ctx, { x0: 0.14, z0: 0.14, x1: 0.62, z1: 0.48, h: 0.32, roof: 'flat', wall: pick(ctx, PALETTES.I.wallsAlt) });
  flatRoof(ctx, 0.14, 0.14, 0.62, 0.48, ctrl.top, COMMON.frameDark);
  rollDoor(ctx, ctrl.walls[0], 0.24, 0.12, 0.2, ctx.scheme.accent);
  const fh = Math.min(rand(ctx, 3.5, 4.5), ctx.maxHeight - 0.15);
  ctx.b.cylinder(1.7, 1.6, 0.03, LOT_TOP, LOT_TOP + fh, 6, COMMON.metal, { topRadius: 0.022, top: null });
  ctx.b.cylinder(1.7, 1.6, 0.035, LOT_TOP + fh, LOT_TOP + fh + 0.1, 6, COMMON.orange, { topRadius: 0.04 });
  patch(ctx, 0.7, MARGIN + 0.02, 1.9, 0.5, COMMON.asphalt);
  truck(ctx, 1.0, 0.3, 0, COMMON.white);
  truck(ctx, 1.5, 0.3, 2, ctx.scheme.accent);
}

export const INDUSTRIAL_LARGE: { 3: readonly Archetype[]; large: readonly Archetype[] } = {
  3: [
    { name: 'silo plant', build: siloPlant },
    { name: 'tank farm', build: tankFarm },
    { name: 'process plant', build: processPlant },
  ],
  large: [
    { name: 'industrial complex', build: industrialComplex },
    { name: 'steelworks', build: steelworks },
    { name: 'chemical plant', build: chemicalPlant },
  ],
};
