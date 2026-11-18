// Waste plants of proto-3 (specs/proto-3/art/power-water-waste.png; proto-2 art/parks-waste.png).
// Recycling center (3×2): a green sawtooth hall with the recycling sign, a canopy over four coloured
// containers, bales of sorted material, a small office and a truck. Waste-to-energy plant (4×4, the
// proto-2 incinerator grown into a power plant): a brick tipping hall with a waste bunker, a tall
// corrugated boiler house, a turbine annex, a transformer yard and one very tall stack — its top is
// exported, because the renderer puffs smoke out of it while the plant works (P2-08).

import { boxWalls, type Rgb, type Vec3 } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, type Archetype, type Ctx } from './context.ts';
import { hedge, plate, railing, recycleEmblem } from './civic-parts.ts';
import { highWindows, ribs, rollDoor, sawtoothRoof, truck } from './industrial-parts.ts';
import { bush, door, facade, flatRoof, lot, patch, pipe, roofClutter, stack, tree } from './parts.ts';
import { transformerYard } from './utility-power.ts';

const RECYCLE_GREEN = hex(0x8fa88a);
const BIN_COLORS: readonly Rgb[] = [hex(0x3f7fbf), hex(0xe0b33a), hex(0x4f9a5a)];
const GARBAGE: readonly Rgb[] = [hex(0x4a4d52), hex(0x6b5a48), hex(0x8a7b62), hex(0x3d4247), hex(0xa58b72), hex(0x5f6b63)];

/** Open skip: walls in `color`, a dark inside with a little waste showing. */
function container(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h: number, color: Rgb): void {
  const t = 0.012;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, color, { top: null });
  ctx.b.rect({ o: [x0 + t, LOT_TOP + h * 0.6, z0 + t], u: [x1 - x0 - 2 * t, 0, 0], v: [0, 0, z1 - z0 - 2 * t] }, COMMON.frameDark);
  ctx.b.box(x0, LOT_TOP + h - 0.008, z0, x1, LOT_TOP + h, z0 + t, shade(color, 0.85), { top: shade(color, 1.1) });
  ctx.b.box(x0, LOT_TOP + h - 0.008, z1 - t, x1, LOT_TOP + h, z1, shade(color, 0.85), { top: shade(color, 1.1) });
}

/** Bale of sorted material: a strapped cube. */
function bale(ctx: Ctx, x: number, z: number, y: number, s: number, color: Rgb): void {
  ctx.b.box(x - s, y, z - s, x + s, y + s * 1.6, z + s, color, { top: shade(color, 1.08) });
  ctx.b.box(x - s - 0.002, y + s * 0.5, z - s - 0.002, x + s + 0.002, y + s * 0.62, z + s + 0.002, COMMON.frameDark, { top: null });
}

const BALE_COLORS: readonly Rgb[] = [hex(0x8a8f66), hex(0xb9a27a), hex(0x6f8fa8), hex(0xa7a39b), hex(0xc4b56b)];

function recyclingCenter(ctx: Ctx): void {
  lot(ctx, 'paved');
  const { w, h } = ctx;
  // Main hall: green ribbed walls under a sawtooth roof with skylights; the sign on its front.
  const hx0 = 1.02;
  const hx1 = w - MARGIN - 0.06;
  const hz0 = 0.86;
  const hz1 = h - MARGIN - 0.08;
  const hh = 0.52;
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, RECYCLE_GREEN, { top: null });
  const walls = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
  walls.forEach((wall, i) => {
    ribs(ctx, wall, 0.07, shade(RECYCLE_GREEN, 0.86));
    if (i !== 0) highWindows(ctx, wall, hh, 5);
  });
  rollDoor(ctx, walls[0], 0.4, 0.3, 0.3, shade(RECYCLE_GREEN, 0.7));
  sawtoothRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, 3, rand(ctx, 0.16, 0.2), hex(0x7a8288));
  plate(ctx, walls[0], 1.2, 0.3, 0.18, hex(0x3c9a5f), recycleEmblem(ctx));
  // Canopy over the drop-off: four skips in blue, yellow, green and grey.
  const cz0 = 0.4;
  const ch = LOT_TOP + 0.3;
  ctx.b.box(0.16, ch, cz0, 1.92, ch + 0.025, hz0, hex(0xb9bcbf), { top: hex(0x9fa4a8) });
  for (const x of [0.18, 1.04, 1.89]) ctx.b.box(x, LOT_TOP, cz0 + 0.01, x + 0.018, ch, cz0 + 0.028, COMMON.metalDark);
  [...BIN_COLORS, hex(0x8a9096)].forEach((color, i) => container(ctx, 0.24 + i * 0.42, cz0 + 0.12, 0.56 + i * 0.42, hz0 - 0.06, 0.13, color));
  // Bales of sorted material stacked at the back left.
  for (let i = 0; i < 6; i++) {
    const x = 0.24 + (i % 3) * 0.2;
    const z = 1.08 + Math.floor(i / 3) * 0.24;
    bale(ctx, x, z, LOT_TOP, 0.07, pick(ctx, BALE_COLORS));
    if (chance(ctx, 0.5)) bale(ctx, x, z, LOT_TOP + 0.112, 0.07, pick(ctx, BALE_COLORS));
  }
  // Office at the front right.
  const ox0 = 2.12;
  const ox1 = w - MARGIN - 0.04;
  const oz0 = 0.26;
  const oz1 = 0.78;
  const oh = 0.3;
  ctx.b.box(ox0, LOT_TOP, oz0, ox1, LOT_TOP + oh, oz1, COMMON.concrete, { top: null });
  const office = boxWalls(ox0, LOT_TOP, oz0, ox1, LOT_TOP + oh, oz1);
  const gap = door(ctx, office[0], 0.14, 0.08, 0.14, ctx.scheme.door);
  facade(ctx, office[0], { floors: 1, floorH: oh, density: 6, fillY: 0.4, door: gap, frame: ctx.scheme.trim });
  facade(ctx, office[1], { floors: 1, floorH: oh, density: 6, fillY: 0.4, frame: ctx.scheme.trim });
  flatRoof(ctx, ox0, oz0, ox1, oz1, LOT_TOP + oh, COMMON.concreteDark);
  roofClutter(ctx, ox0 + 0.05, oz0 + 0.05, ox1 - 0.05, oz1 - 0.05, LOT_TOP + oh, 1);
  // Yard: an asphalt lane with hatching, a truck, a little green.
  patch(ctx, 0.16, MARGIN, 1.92, cz0, COMMON.asphalt);
  for (let i = 0; i < 4; i++) patch(ctx, 1.5 + i * 0.06, 0.1, 1.53 + i * 0.06, 0.3, COMMON.hazard, 0.004);
  truck(ctx, 0.62, 0.22, 0, hex(0x3c9a5f));
  tree(ctx, 0.2, 1.78, rand(ctx, 0.36, 0.44));
  hedge(ctx, 0.12, 1.66, 0.9, 1.72);
  bush(ctx, 2.0, 0.16, 0.06);
}

/** The stack's foot, radius and height by variant (no RNG: the renderer needs its top). */
const STACK = { x: 3.28, z: 3.24, r: 0.17 } as const;
function stackHeight(variant: number): number {
  return (variant >>> 0) % 2 === 0 ? 4.35 : 4.8;
}

/**
 * Top centre of the waste-to-energy plant's stack in the building's local frame (footprint [0, 4]²,
 * front −Z): where smoke leaves it. The renderer turns it with the building.
 */
export function wasteToEnergyStackTop(variant: number): Vec3 {
  return [STACK.x, LOT_TOP + stackHeight(variant), STACK.z];
}

function wasteToEnergy(ctx: Ctx): void {
  lot(ctx, 'paved');
  const brick = ctx.scheme.wall;
  const metal = hex(0xb7bcc0);
  const s = ctx.w;
  // Apron with guide lines in front of the tipping bays; garbage trucks backing in.
  patch(ctx, 0.24, MARGIN, 2.36, 0.98, COMMON.asphalt);
  for (const x of [0.62, 1.3, 1.98]) patch(ctx, x - 0.006, 0.1, x + 0.006, 0.8, COMMON.hazard, 0.004);
  truck(ctx, 1.3, 0.6, 1, hex(0x4f8a5a));
  if (chance(ctx, 0.6)) truck(ctx, 1.98, 0.5, 1, hex(0x4f8a5a));
  // Tipping hall (brick) with three bays and the waste bunker in front of them.
  const hx0 = 0.22;
  const hx1 = 2.38;
  const hz0 = 0.98;
  const hz1 = 2.3;
  const hh = rand(ctx, 0.82, 0.9);
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, brick, { top: null });
  const hall = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
  for (const wall of hall.slice(1)) highWindows(ctx, wall, hh, 6);
  flatRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, ctx.scheme.trim);
  roofClutter(ctx, hx0 + 0.15, hz0 + 0.15, hx1 - 0.15, hz1 - 0.15, LOT_TOP + hh, 4);
  const bh = 0.44;
  for (const cx of [0.4, 1.08, 1.76]) {
    ctx.b.rect({ o: [hx0 + cx - 0.24, LOT_TOP, hz0 - 0.004], u: [0.48, 0, 0], v: [0, bh, 0] }, hex(0x2a2b2d));
    ctx.b.box(hx0 + cx - 0.29, LOT_TOP, hz0 - 0.04, hx0 + cx - 0.24, LOT_TOP + bh + 0.05, hz0, COMMON.concrete);
    ctx.b.box(hx0 + cx + 0.24, LOT_TOP, hz0 - 0.04, hx0 + cx + 0.29, LOT_TOP + bh + 0.05, hz0, COMMON.concrete);
    ctx.b.box(hx0 + cx - 0.29, LOT_TOP + bh, hz0 - 0.04, hx0 + cx + 0.29, LOT_TOP + bh + 0.06, hz0, COMMON.concrete);
  }
  // The waste bunker in front of the first bay, heaped with refuse.
  const kx0 = 0.42;
  const kx1 = 0.82;
  ctx.b.box(kx0, LOT_TOP, 0.62, kx1, LOT_TOP + 0.07, hz0 - 0.04, COMMON.concreteDark, { top: hex(0x3a3633) });
  for (let i = 0; i < 7; i++) {
    const x = kx0 + 0.04 + ((kx1 - kx0 - 0.08) * i) / 6;
    const z = rand(ctx, 0.66, hz0 - 0.08);
    const r = rand(ctx, 0.025, 0.04);
    ctx.b.pyramid(x - r, z - r, x + r, z + r, LOT_TOP + 0.06, rand(ctx, 0.03, 0.05), pick(ctx, GARBAGE));
  }
  // Boiler house behind the hall: tall, corrugated, high windows, a railing on the roof.
  const bx0 = 0.5;
  const bx1 = 2.6;
  const bz0 = 2.3;
  const bz1 = s - 0.22;
  const boilerH = rand(ctx, 1.5, 1.65);
  ctx.b.box(bx0, LOT_TOP, bz0, bx1, LOT_TOP + boilerH, bz1, metal, { top: null });
  for (const wall of boxWalls(bx0, LOT_TOP, bz0, bx1, LOT_TOP + boilerH, bz1)) {
    ribs(ctx, wall, 0.09, shade(metal, 0.86));
    highWindows(ctx, wall, boilerH, 5);
  }
  flatRoof(ctx, bx0, bz0, bx1, bz1, LOT_TOP + boilerH, shade(metal, 0.8));
  railing(ctx, bx0 + 0.04, bz0 + 0.04, bx1 - 0.04, bz1 - 0.04, LOT_TOP + boilerH, 0.06, COMMON.hazard);
  roofClutter(ctx, bx0 + 0.2, bz0 + 0.2, bx1 - 0.2, bz1 - 0.2, LOT_TOP + boilerH, 3);
  // Flue-gas treatment between the boiler house and the stack, a duct to the stack.
  ctx.b.box(2.7, LOT_TOP, 2.5, 3.0, LOT_TOP + 0.9, 3.0, COMMON.concrete, { top: COMMON.concreteDark });
  ctx.b.cylinder(2.85, 3.3, 0.12, LOT_TOP, LOT_TOP + 0.72, 8, COMMON.metal, { top: COMMON.metalDark });
  pipe(ctx, [bx1, 2.75], [2.7, 2.75], LOT_TOP + 1.1, 0.06, COMMON.metalDark);
  pipe(ctx, [3.0, 2.75], [STACK.x, 2.75], LOT_TOP + 0.62, 0.05, COMMON.metalDark);
  pipe(ctx, [STACK.x, 2.75], [STACK.x, STACK.z - STACK.r], LOT_TOP + 0.62, 0.05, COMMON.metalDark);
  // The stack on its plinth.
  const sh = stackHeight(ctx.style);
  ctx.b.box(STACK.x - 0.24, LOT_TOP, STACK.z - 0.24, STACK.x + 0.24, LOT_TOP + 0.14, STACK.z + 0.24, COMMON.concreteDark);
  stack(ctx, STACK.x, STACK.z, LOT_TOP + 0.14, LOT_TOP + sh, STACK.r, true);
  // Turbine annex at the right of the hall: louvres and a door.
  const ax0 = hx1;
  const ax1 = 3.36;
  const az0 = 1.5;
  const az1 = 2.3;
  const ah = 0.56;
  ctx.b.box(ax0, LOT_TOP, az0, ax1, LOT_TOP + ah, az1, COMMON.concrete, { top: null });
  const annex = boxWalls(ax0, LOT_TOP, az0, ax1, LOT_TOP + ah, az1);
  door(ctx, annex[0], 0.16, 0.1, 0.16, ctx.scheme.door);
  for (let i = 0; i < 5; i++) ctx.b.rect({ o: [ax0 + 0.36, LOT_TOP + 0.1 + i * 0.05, az0 - 0.004], u: [0.5, 0, 0], v: [0, 0.022, 0] }, COMMON.metalDark);
  flatRoof(ctx, ax0, az0, ax1, az1, LOT_TOP + ah, COMMON.concreteDark);
  // Transformer yard at the front right: the plant gives power.
  transformerYard(ctx, 2.6, 0.24, s - 0.16, 1.32);
  // Green along the edges.
  tree(ctx, 0.26, 2.6, rand(ctx, 0.38, 0.46));
  tree(ctx, 0.26, 3.5, rand(ctx, 0.36, 0.44));
  tree(ctx, 3.7, 1.7, rand(ctx, 0.36, 0.42));
  hedge(ctx, 3.44, 1.46, s - 0.12, 1.52);
  bush(ctx, 3.62, 2.2, 0.07);
}

export const CIVIC_WASTE: { recycling_center: Archetype; waste_to_energy: Archetype } = {
  recycling_center: { name: 'recycling center', build: recyclingCenter },
  waste_to_energy: { name: 'waste-to-energy plant', build: wasteToEnergy },
};
