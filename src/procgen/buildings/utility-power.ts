// Power plants of proto-3 (specs/proto-3/art/power-water-waste.png): a wind turbine on a 2×1 pad and
// three 4×4 thermal plants told apart by silhouette — the gas plant by its white twin stacks, a raised
// air-cooled condenser and two spherical tanks; the coal plant (the proto-2 power plant grown) by a
// tall striped stack, hyperbolic cooling towers and a coal heap with a conveyor; the oil plant by a
// tank farm in a bund and a plain stack. Each thermal plant has a transformer yard at the front.
//
// The stacks' heights are pure functions of the variant (`powerPlantStackTops`, P3-12): the renderer lets
// smoke out of their tops while a plant works. The RNG draw each height once took is still made (and
// dropped), so every other part of the models stays as it was.

import { hash32 } from '../../core/rng.ts';
import { boxWalls, type Rgb, type Vec3 } from '../mesh-data.ts';
import { COMMON, hex, PALETTES, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { railing, sphere } from './civic-parts.ts';
import { chainFence, highWindows, ribs, rollDoor, shed, truck } from './industrial-parts.ts';
import { door, facade, flatRoof, lot, patch, pipe, roofClutter, stack, tank, tree } from './parts.ts';

const GAS_GREY = hex(0xd2d5d8);
const OIL_BEIGE = hex(0xcdbb98);
const COAL = hex(0x2e2c2a);

/**
 * Transformer yard: gravel inside a chain fence, a row of transformers with insulators and a portal
 * of two poles and a beam carrying the lines out.
 */
export function transformerYard(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  patch(ctx, x0, z0, x1, z1, shade(COMMON.concrete, 0.92));
  chainFence(ctx, x0, z0, x1, z1, null);
  const n = Math.max(2, Math.floor((x1 - x0 - 0.1) / 0.24));
  const step = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const x = x0 + step * (i + 0.5);
    const z = z0 + (z1 - z0) * 0.38;
    ctx.b.box(x - 0.06, LOT_TOP, z - 0.07, x + 0.06, LOT_TOP + 0.1, z + 0.07, COMMON.metalDark, { top: COMMON.metal });
    for (const dx of [-0.03, 0.03]) ctx.b.box(x + dx - 0.006, LOT_TOP + 0.1, z - 0.006, x + dx + 0.006, LOT_TOP + 0.16, z + 0.006, hex(0x8c6f5a));
  }
  const pz = z0 + (z1 - z0) * 0.78;
  const ph = 0.42;
  for (const x of [x0 + 0.08, x1 - 0.08]) ctx.b.box(x - 0.012, LOT_TOP, pz - 0.012, x + 0.012, LOT_TOP + ph, pz + 0.012, COMMON.metal);
  ctx.b.box(x0 + 0.06, LOT_TOP + ph - 0.03, pz - 0.01, x1 - 0.06, LOT_TOP + ph, pz + 0.01, COMMON.metal);
  for (let i = 1; i < n + 1; i++) {
    const x = x0 + ((x1 - x0) * i) / (n + 1);
    ctx.b.box(x - 0.005, LOT_TOP + ph - 0.07, pz - 0.005, x + 0.005, LOT_TOP + ph - 0.03, pz + 0.005, hex(0x8c6f5a));
  }
}

/** Thermal plants: kinds with stacks that smoke while they work. */
export type ThermalPlant = 'gas_plant' | 'coal_plant' | 'oil_plant';

/** Stack feet in the local frame (footprint [0, 4]², front −Z) and the range of their heights above the lot. */
const STACKS: Readonly<Record<ThermalPlant, readonly { x: number; z: number; low: number; high: number }[]>> = {
  gas_plant: [
    { x: 0.76, z: 2.38, low: 2.5, high: 2.7 },
    { x: 1.68, z: 2.38, low: 2.5, high: 2.7 },
  ],
  coal_plant: [{ x: 0.83, z: 2.03, low: 5.1, high: 5.6 }],
  oil_plant: [{ x: 0.78, z: 2.6, low: 3.3, high: 3.7 }],
};
const STACK_SALT = 0x57ac;

/** Height of stack `k` of a plant above the lot: within its range by the variant alone (no RNG). */
function stackRise(kind: ThermalPlant, variant: number, k: number): number {
  const s = STACKS[kind][k]!;
  return s.low + (s.high - s.low) * (hash32(STACK_SALT, variant >>> 0, k) / 0x1_0000_0000);
}

/**
 * Top centres of a thermal plant's stacks in the building's local frame (footprint [0, 4]², front −Z): where
 * smoke leaves them. The renderer turns them with the building.
 */
export function powerPlantStackTops(kind: ThermalPlant, variant: number): Vec3[] {
  return STACKS[kind].map((s, k) => [s.x, LOT_TOP + stackRise(kind, variant, k), s.z] as Vec3);
}

/** Hyperbolic cooling tower approximated by two frustums, with a dark inside. */
function coolingTower(ctx: Ctx, x: number, z: number, r: number, h: number): void {
  const waist = LOT_TOP + h * 0.68;
  const top = LOT_TOP + h;
  ctx.b.cylinder(x, z, r, LOT_TOP, waist, 12, COMMON.concrete, { topRadius: r * 0.64, top: null });
  ctx.b.cylinder(x, z, r * 0.64, waist, top, 12, shade(COMMON.concrete, 1.05), { topRadius: r * 0.72, top: null });
  ctx.b.polygon(
    Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return [x + Math.cos(a) * r * 0.7, top - 0.02, z + Math.sin(a) * r * 0.7] as const;
    }),
    COMMON.frameDark,
  );
  ctx.b.cylinder(x, z, r * 1.01, LOT_TOP, LOT_TOP + 0.06, 12, COMMON.concreteDark, { top: null });
}

/** Small office with a door and a band of windows at the front edge of a plant. */
function plantOffice(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): void {
  const h = 0.2;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, ctx.scheme.wall, { top: null });
  const office = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1);
  const gap = door(ctx, office[0], 0.16, 0.07, 0.13, ctx.scheme.door);
  facade(ctx, office[0], { floors: 1, floorH: h, density: 9, door: gap });
  facade(ctx, office[1], { floors: 1, floorH: h, density: 9 });
  flatRoof(ctx, x0, z0, x1, z1, LOT_TOP + h, ctx.scheme.trim);
}

/**
 * One rotor blade from `hub` at `angle` (radians in the XY plane, the rotor faces −Z), from `from` to
 * `to` along it, tapering from `root` to `tip` half-width, `t` half-thick.
 */
function blade(ctx: Ctx, hub: Vec3, angle: number, from: number, to: number, root: number, tip: number, t: number, color: Rgb): void {
  const d: Vec3 = [Math.cos(angle), Math.sin(angle), 0];
  const p: Vec3 = [-Math.sin(angle), Math.cos(angle), 0];
  const at = (u: number, v: number, w: number): Vec3 => [hub[0] + d[0] * u + p[0] * v, hub[1] + d[1] * u + p[1] * v, hub[2] + w];
  // A proper rotation of the box frame (d, p, +Z), so the hexahedron keeps its winding.
  const b0 = at(from, -root, -t);
  const b1 = at(to, -tip, -t);
  const b2 = at(to, -tip, t);
  const b3 = at(from, -root, t);
  const t0 = at(from, root, -t);
  const t1 = at(to, tip, -t);
  const t2 = at(to, tip, t);
  const t3 = at(from, root, t);
  ctx.b.hexahedron([b0, b1, b2, b3, t0, t1, t2, t3], color);
  ctx.b.quad(b3, b2, b1, b0, shade(color, 0.92));
}

function windTurbine(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const white = hex(0xf1f1ee);
  // Concrete pad, the tower on its foundation with a door.
  patch(ctx, 0.66, 0.24, 1.34, 0.86, COMMON.concrete);
  const tx = 1.0;
  const tz = 0.58;
  const towerTop = LOT_TOP + rand(ctx, 1.92, 2.02);
  const octagon = Math.PI / 8;
  ctx.b.cylinder(tx, tz, 0.12, LOT_TOP, LOT_TOP + 0.04, 8, COMMON.concreteDark, { top: COMMON.concrete, startAngle: octagon });
  ctx.b.cylinder(tx, tz, 0.065, LOT_TOP + 0.04, towerTop, 8, white, { topRadius: 0.038, top: null, startAngle: octagon });
  ctx.b.rect({ o: [tx - 0.022, LOT_TOP + 0.04, tz - 0.0615], u: [0.044, 0, 0], v: [0, 0.09, 0] }, COMMON.frameDark);
  // Nacelle along Z, the spinner and the rotor in front of it (towards −Z, the camera side).
  ctx.b.box(tx - 0.045, towerTop, tz - 0.12, tx + 0.045, towerTop + 0.09, tz + 0.14, white, { top: shade(white, 1.02) });
  const hubY = towerTop + 0.045;
  ctx.b.box(tx - 0.03, hubY - 0.03, tz - 0.18, tx + 0.03, hubY + 0.03, tz - 0.12, shade(white, 0.96));
  const hub: Vec3 = [tx, hubY, tz - 0.16];
  const reach = Math.min(0.86, hubY - LOT_TOP - 0.3, ctx.maxHeight - hubY - 0.03, tx - MARGIN - 0.06);
  // The rotor angle carries the variety (the turbine is symmetric); some blades have red tips.
  const spin = (style(ctx, 6) / 6) * ((Math.PI * 2) / 3) + 0.2;
  const redTips = style(ctx, 12) >= 6;
  for (let i = 0; i < 3; i++) {
    const a = spin + (i * Math.PI * 2) / 3;
    blade(ctx, hub, a, 0.03, reach, 0.034, 0.012, 0.008, white);
    if (redTips) blade(ctx, hub, a, reach - 0.1, reach + 0.001, 0.0175, 0.0135, 0.0095, hex(0xd8473f));
  }
  // Service hut and a transformer box.
  const hx0 = 0.2;
  const hx1 = 0.5;
  ctx.b.box(hx0, LOT_TOP, 0.34, hx1, LOT_TOP + 0.14, 0.62, ctx.scheme.wall, { top: null });
  const hut = boxWalls(hx0, LOT_TOP, 0.34, hx1, LOT_TOP + 0.14, 0.62);
  door(ctx, hut[0], 0.08, 0.06, 0.1, ctx.scheme.door);
  ctx.b.hipRoof(hx0 - 0.015, 0.325, hx1 + 0.015, 0.635, LOT_TOP + 0.14, 0.06, ctx.scheme.roof);
  ctx.b.box(1.5, LOT_TOP, 0.42, 1.66, LOT_TOP + 0.1, 0.56, COMMON.metalDark, { top: COMMON.metal });
  patch(ctx, 0.3, MARGIN, 0.4, 0.34, COMMON.path);
  tree(ctx, 1.78, 0.78, rand(ctx, 0.36, 0.44));
}

/** Raised air-cooled condenser: a box on legs with fan discs on top. */
function airCondenser(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number): void {
  const legs = 4;
  for (let i = 0; i < legs; i++) {
    const x = x0 + 0.05 + ((x1 - x0 - 0.1) * i) / (legs - 1);
    for (const z of [z0 + 0.05, z1 - 0.05]) ctx.b.box(x - 0.015, LOT_TOP, z - 0.015, x + 0.015, LOT_TOP + y, z + 0.015, COMMON.metalDark);
  }
  ctx.b.box(x0, LOT_TOP + y, z0, x1, LOT_TOP + y + 0.16, z1, COMMON.metal, { top: shade(COMMON.metal, 0.9) });
  const nx = Math.max(2, Math.round((x1 - x0) / 0.34));
  const nz = Math.max(1, Math.round((z1 - z0) / 0.34));
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const cx = x0 + ((x1 - x0) * (i + 0.5)) / nx;
      const cz = z0 + ((z1 - z0) * (j + 0.5)) / nz;
      ctx.b.cylinder(cx, cz, 0.12, LOT_TOP + y + 0.16, LOT_TOP + y + 0.17, 8, COMMON.metalDark, { top: COMMON.frameDark });
    }
  }
}

function gasPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const s = ctx.w;
  // Turbine hall with a gable roof, the heat-recovery boilers and two white stacks behind it.
  const hall = shed(ctx, { x0: 0.3, z0: 0.52, x1: 2.3, z1: 1.62, h: rand(ctx, 0.66, 0.74), roof: 'gable-x', roofH: 0.18, wall: GAS_GREY, roofColor: hex(0x9aa3ab), ribs: false });
  rollDoor(ctx, hall.walls[0], 1.6, 0.32, 0.36, ctx.scheme.accent);
  facade(ctx, hall.walls[0], { floors: 1, floorH: 0.5, density: 4, fillY: 0.4, door: [1.4, 1.8] });
  const tops = powerPlantStackTops('gas_plant', ctx.style);
  for (const [k, [x0, x1]] of ([[0.4, 1.12], [1.32, 2.04]] as const).entries()) {
    ctx.b.box(x0, LOT_TOP, 1.62, x1, LOT_TOP + 0.95, 2.22, shade(GAS_GREY, 0.9), { top: COMMON.concreteDark });
    for (const w of boxWalls(x0, LOT_TOP, 1.62, x1, LOT_TOP + 0.95, 2.22).slice(1)) ribs(ctx, w, 0.08, shade(GAS_GREY, 0.8));
    const cx = (x0 + x1) / 2;
    void rand(ctx, 2.5, 2.7); // the height's former draw (see the header)
    const [sx, sy, sz] = tops[k]!;
    stack(ctx, sx, sz, LOT_TOP, Math.min(sy, LOT_TOP + ctx.maxHeight - 0.08), 0.1, false);
    pipe(ctx, [cx, 2.22], [cx, 2.32], LOT_TOP + 0.7, 0.05, COMMON.metal);
  }
  // Air-cooled condenser at the back left.
  airCondenser(ctx, 0.3, 2.66, 2.0, s - 0.26, 0.42);
  // Two spherical gas tanks on legs at the right, with pipes to the hall.
  for (const [x, z] of [[3.2, 2.2], [3.2, 3.24]] as const) {
    const r = 0.4;
    for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      ctx.b.box(x + dx * r * 0.55 - 0.015, LOT_TOP, z + dz * r * 0.55 - 0.015, x + dx * r * 0.55 + 0.015, LOT_TOP + 0.22, z + dz * r * 0.55 + 0.015, COMMON.metalDark);
    }
    sphere(ctx, x, LOT_TOP + 0.18 + r, z, r, 10, 6, GAS_GREY, shade(GAS_GREY, 1.05));
    ctx.b.box(x - 0.012, LOT_TOP, z - r - 0.04, x + 0.012, LOT_TOP + 0.18 + 2 * r, z - r - 0.016, COMMON.metalDark);
  }
  pipe(ctx, [2.3, 1.5], [2.8, 1.5], LOT_TOP + 0.12, 0.03, COMMON.metal);
  pipe(ctx, [2.8, 1.5], [2.8, 3.24], LOT_TOP + 0.12, 0.03, COMMON.metal);
  pipe(ctx, [2.8, 2.2], [2.86, 2.2], LOT_TOP + 0.12, 0.03, COMMON.metal);
  pipe(ctx, [2.8, 3.24], [2.86, 3.24], LOT_TOP + 0.12, 0.03, COMMON.metal);
  // Transformer yard and an office at the front.
  transformerYard(ctx, 2.6, 0.28, s - 0.16, 1.4);
  plantOffice(ctx, 0.3, 0.16, 0.9, 0.4);
  patch(ctx, 1.4, MARGIN, 1.8, 0.52, COMMON.asphalt);
  roofClutter(ctx, 0.5, 0.7, 1.2, 1.4, LOT_TOP + 0.66, 2);
}

function coalPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const s = ctx.w;
  const brick = pick(ctx, PALETTES.utility.wallsAlt);
  // Boiler house (tall, brick) and the turbine hall at the front.
  const bx0 = 0.3;
  const bx1 = 1.36;
  const bz0 = 0.5;
  const bz1 = 1.7;
  const bh = rand(ctx, 1.3, 1.5);
  ctx.b.box(bx0, LOT_TOP, bz0, bx1, LOT_TOP + bh, bz1, brick, { top: null });
  const boiler = boxWalls(bx0, LOT_TOP, bz0, bx1, LOT_TOP + bh, bz1);
  boiler.forEach((w) => highWindows(ctx, w, bh, 6));
  boiler.forEach((w) => ribs(ctx, w, 0.13, shade(brick, 0.85)));
  flatRoof(ctx, bx0, bz0, bx1, bz1, LOT_TOP + bh, shade(brick, 0.8));
  roofClutter(ctx, bx0 + 0.1, bz0 + 0.1, bx1 - 0.1, bz1 - 0.1, LOT_TOP + bh, 3);
  const turbine = shed(ctx, { x0: bx1, z0: 0.6, x1: 2.5, z1: 1.5, h: rand(ctx, 0.56, 0.64), roof: 'gable-x', roofH: 0.14, wall: ctx.scheme.wall });
  rollDoor(ctx, turbine.walls[0], 0.8, 0.22, 0.34, ctx.scheme.accent);
  plantOffice(ctx, 0.3, 0.16, 0.86, 0.5);
  // The striped stack behind the boiler house.
  void rand(ctx, 5.1, 5.6); // the height's former draw (see the header)
  const [cx, cy, cz] = powerPlantStackTops('coal_plant', ctx.style)[0]!;
  ctx.b.box(0.62, LOT_TOP, 1.82, 1.04, LOT_TOP + 0.1, 2.24, COMMON.concreteDark);
  stack(ctx, cx, cz, LOT_TOP + 0.1, Math.min(cy, LOT_TOP + ctx.maxHeight - 0.05), 0.16, true);
  pipe(ctx, [0.83, 1.7], [0.83, 1.86], LOT_TOP + 0.9, 0.06, COMMON.metalDark);
  // Cooling towers at the back right: two, or one larger.
  const h = rand(ctx, 2.2, 2.5);
  if (style(ctx, 2) === 0) {
    coolingTower(ctx, 2.0, 3.12, 0.6, h);
    coolingTower(ctx, 3.26, 2.88, 0.58, h * 0.95);
  } else {
    coolingTower(ctx, 2.82, 2.98, 0.82, h * 1.1);
  }
  pipe(ctx, [2.3, 1.5], [2.3, 2.3], LOT_TOP + 0.2, 0.04, COMMON.metalDark);
  pipe(ctx, [2.3, 2.3], [2.75, 2.3], LOT_TOP + 0.2, 0.04, COMMON.metalDark);
  // Coal heap at the back left with a conveyor up to the boiler house.
  ctx.b.pyramid(0.24, 2.52, 1.4, s - 0.2, LOT_TOP, 0.34, COAL);
  ctx.b.pyramid(0.5, 3.0, 1.1, 3.6, LOT_TOP, 0.24, shade(COAL, 1.1));
  const cy0 = LOT_TOP + 0.12;
  const cy1 = LOT_TOP + bh * 0.7;
  const belt: Vec3[] = [
    [1.1, cy0, 2.7], [1.1, cy1, 1.72], [1.2, cy1, 1.72], [1.2, cy0, 2.7],
    [1.1, cy0 + 0.05, 2.7], [1.1, cy1 + 0.05, 1.72], [1.2, cy1 + 0.05, 1.72], [1.2, cy0 + 0.05, 2.7],
  ];
  ctx.b.hexahedron(belt, COMMON.metal);
  for (const z of [2.4, 2.05]) {
    const y = cy0 + ((cy1 - cy0) * (2.7 - z)) / (2.7 - 1.72);
    ctx.b.box(1.135, LOT_TOP, z - 0.015, 1.165, y, z + 0.015, COMMON.metalDark);
  }
  // Transformer yard at the front right.
  transformerYard(ctx, 2.72, 0.28, s - 0.16, 1.5);
  patch(ctx, 1.6, MARGIN, 2.2, 0.6, COMMON.asphalt);
}

function oilPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const s = ctx.w;
  // Turbine hall and a taller boiler block behind it with a plain stack.
  const hall = shed(ctx, { x0: 0.3, z0: 0.5, x1: 2.1, z1: 1.5, h: rand(ctx, 0.66, 0.74), roof: 'gable-x', roofH: 0.18, wall: OIL_BEIGE, roofColor: hex(0x8a7f70) });
  rollDoor(ctx, hall.walls[0], 1.3, 0.3, 0.34, ctx.scheme.accent);
  const bh = rand(ctx, 1.05, 1.2);
  ctx.b.box(0.36, LOT_TOP, 1.5, 1.24, LOT_TOP + bh, 2.26, shade(OIL_BEIGE, 0.92), { top: null });
  for (const w of boxWalls(0.36, LOT_TOP, 1.5, 1.24, LOT_TOP + bh, 2.26)) highWindows(ctx, w, bh, 5);
  flatRoof(ctx, 0.36, 1.5, 1.24, 2.26, LOT_TOP + bh, shade(OIL_BEIGE, 0.8));
  railing(ctx, 0.4, 1.54, 1.2, 2.22, LOT_TOP + bh, 0.05, COMMON.hazard);
  void rand(ctx, 3.3, 3.7); // the height's former draw (see the header)
  const top = Math.min(powerPlantStackTops('oil_plant', ctx.style)[0]![1], LOT_TOP + ctx.maxHeight - 0.06);
  ctx.b.box(0.6, LOT_TOP, 2.42, 0.96, LOT_TOP + 0.08, 2.78, COMMON.concreteDark);
  ctx.b.cylinder(0.78, 2.6, 0.14, LOT_TOP + 0.08, top, 8, shade(OIL_BEIGE, 0.95), { topRadius: 0.11, top: COMMON.frameDark });
  ctx.b.cylinder(0.78, 2.6, 0.125, top - 0.12, top - 0.06, 8, COMMON.frameDark, { topRadius: 0.122, top: null });
  pipe(ctx, [0.78, 2.26], [0.78, 2.46], LOT_TOP + 0.7, 0.05, COMMON.metalDark);
  // Tank farm inside a low bund at the back right.
  const fx0 = 1.6;
  const fz0 = 1.82;
  const fx1 = s - 0.14;
  const fz1 = s - 0.14;
  ctx.b.box(fx0, LOT_TOP, fz0, fx1, LOT_TOP + 0.05, fz0 + 0.03, COMMON.concrete);
  ctx.b.box(fx0, LOT_TOP, fz1 - 0.03, fx1, LOT_TOP + 0.05, fz1, COMMON.concrete);
  ctx.b.box(fx0, LOT_TOP, fz0 + 0.03, fx0 + 0.03, LOT_TOP + 0.05, fz1 - 0.03, COMMON.concrete);
  ctx.b.box(fx1 - 0.03, LOT_TOP, fz0 + 0.03, fx1, LOT_TOP + 0.05, fz1 - 0.03, COMMON.concrete);
  const tanks: readonly (readonly [number, number, number])[] =
    style(ctx, 2) === 0
      ? [[2.12, 2.36, 0.42], [3.12, 2.36, 0.42], [2.62, 3.24, 0.44]]
      : [[2.16, 2.4, 0.46], [3.16, 2.4, 0.46], [2.16, 3.28, 0.38], [3.16, 3.28, 0.38]];
  for (const [x, z, r] of tanks) {
    tank(ctx, x, z, r, LOT_TOP, rand(ctx, 0.42, 0.52), shade(OIL_BEIGE, 1.06));
    ctx.b.box(x + r * 0.7 - 0.006, LOT_TOP, z - r * 0.7 - 0.006, x + r * 0.7 + 0.006, LOT_TOP + 0.5, z - r * 0.7 + 0.006, COMMON.metalDark);
  }
  pipe(ctx, [1.24, 1.9], [fx0 + 0.1, 1.9], LOT_TOP + 0.14, 0.035, COMMON.metal);
  pipe(ctx, [1.24, 1.98], [fx0 + 0.1, 1.98], LOT_TOP + 0.14, 0.035, COMMON.metal);
  // Tanker unloading and the transformer yard at the front right.
  patch(ctx, 2.2, 1.56, s - 0.14, 1.78, COMMON.asphalt);
  truck(ctx, 2.9, 1.67, 0, shade(COMMON.metal, 1.1));
  transformerYard(ctx, 2.4, 0.28, s - 0.16, 1.36);
  plantOffice(ctx, 0.3, 0.16, 0.86, 0.42);
  patch(ctx, 1.1, MARGIN, 1.5, 0.5, COMMON.asphalt);
  if (chance(ctx, 0.5)) tree(ctx, 1.95, 0.3, rand(ctx, 0.34, 0.4));
}

export const POWER_PLANTS: { wind_turbine: Archetype; gas_plant: Archetype; coal_plant: Archetype; oil_plant: Archetype } = {
  wind_turbine: { name: 'wind turbine', build: windTurbine },
  gas_plant: { name: 'gas power plant', build: gasPlant },
  coal_plant: { name: 'coal power plant', build: coalPlant },
  oil_plant: { name: 'oil power plant', build: oilPlant },
};
