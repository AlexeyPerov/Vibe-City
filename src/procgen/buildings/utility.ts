// Water buildings of proto-3 (specs/proto-3/art/power-water-waste.png), both 1×1: the water tower — a
// tank on four steel legs with a ladder, or a globe on a column — and the pump station: a small pump
// house with a hip roof, a round intake basin, a pump unit and pipes. The power plants are in
// utility-power.ts.

import { boxWalls } from '../mesh-data.ts';
import { COMMON, hex, PALETTES, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { sphere } from './civic-parts.ts';
import { door, facade, fence, lot, patch, pipe } from './parts.ts';

const WATER_BLUE = hex(0x9cc7e3);
const TANK_BLUE = hex(0x4f7fb0);

function waterTower(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const tx = 0.5;
  const tz = 0.52;
  const tankColor = pick(ctx, [TANK_BLUE, WATER_BLUE, COMMON.white, shade(WATER_BLUE, 0.85)]);
  if (style(ctx, 2) === 0) {
    // Tank on four legs with bracing, a ladder up one leg and a conical roof.
    const legTop = LOT_TOP + rand(ctx, 0.78, 0.88);
    const r = rand(ctx, 0.2, 0.24);
    for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const lx = tx + dx * r * 0.7;
      const lz = tz + dz * r * 0.7;
      ctx.b.box(lx - 0.014, LOT_TOP, lz - 0.014, lx + 0.014, legTop, lz + 0.014, COMMON.metalDark, { top: null });
      ctx.b.box(lx - 0.03, LOT_TOP, lz - 0.03, lx + 0.03, LOT_TOP + 0.03, lz + 0.03, COMMON.concrete);
    }
    for (const y of [0.3, 0.56]) ctx.b.box(tx - r * 0.72, LOT_TOP + y, tz - r * 0.72, tx + r * 0.72, LOT_TOP + y + 0.016, tz + r * 0.72, COMMON.metalDark, { top: null });
    ctx.b.cylinder(tx, tz, 0.025, LOT_TOP, legTop, 6, COMMON.metal, { top: null });
    const tankTop = legTop + rand(ctx, 0.3, 0.36);
    ctx.b.cylinder(tx, tz, r, legTop, tankTop, 10, tankColor, { top: null });
    ctx.b.cylinder(tx, tz, r + 0.006, legTop - 0.01, legTop + 0.03, 10, COMMON.metalDark, { top: null });
    ctx.b.cylinder(tx, tz, r + 0.006, legTop + (tankTop - legTop) * 0.45, legTop + (tankTop - legTop) * 0.6, 10, ctx.scheme.accent, { top: null });
    ctx.b.cone(tx, tz, r * 1.06, tankTop, tankTop + 0.13, 10, ctx.scheme.roof);
    // Ladder on the front-left leg.
    const lx = tx - r * 0.7 - 0.03;
    const lz = tz - r * 0.7;
    for (const dz of [-0.025, 0.025]) ctx.b.box(lx - 0.004, LOT_TOP, lz + dz - 0.004, lx + 0.004, legTop, lz + dz + 0.004, COMMON.metal);
    for (let y = LOT_TOP + 0.08; y < legTop; y += 0.07) ctx.b.box(lx - 0.003, y, lz - 0.025, lx + 0.003, y + 0.006, lz + 0.025, COMMON.metal);
  } else {
    // A globe on a fluted column.
    const r = rand(ctx, 0.24, 0.27);
    const cy = LOT_TOP + rand(ctx, 0.92, 1.02);
    ctx.b.cylinder(tx, tz, 0.16, LOT_TOP, LOT_TOP + 0.06, 8, COMMON.concreteDark, { top: COMMON.concrete });
    ctx.b.cylinder(tx, tz, 0.08, LOT_TOP + 0.06, cy - r * 0.8, 8, shade(tankColor, 0.92), { topRadius: 0.06, top: null });
    ctx.b.cylinder(tx, tz, 0.06, cy - r * 0.9, cy - r * 0.5, 8, shade(tankColor, 0.92), { topRadius: r * 0.7, top: null });
    sphere(ctx, tx, cy, tz, r, 10, 6, tankColor, shade(tankColor, 1.06));
    ctx.b.box(tx - 0.03, LOT_TOP, tz - 0.084, tx + 0.03, LOT_TOP + 0.12, tz - 0.078, COMMON.frameDark);
  }
  // Valve hut at the front corner and a path to it.
  ctx.b.box(0.66, LOT_TOP, 0.12, 0.88, LOT_TOP + 0.12, 0.3, ctx.scheme.wall, { top: null });
  const hut = boxWalls(0.66, LOT_TOP, 0.12, 0.88, LOT_TOP + 0.12, 0.3);
  door(ctx, hut[0], 0.11, 0.06, 0.09, ctx.scheme.door);
  ctx.b.hipRoof(0.65, 0.11, 0.89, 0.31, LOT_TOP + 0.12, 0.05, ctx.scheme.roof);
  patch(ctx, 0.72, MARGIN, 0.82, 0.12, COMMON.path);
  pipe(ctx, [0.66, 0.24], [tx, 0.24], LOT_TOP + 0.02, 0.012, COMMON.metalDark);
}

function waterPump(ctx: Ctx): void {
  lot(ctx, 'paved');
  const wall = pick(ctx, [WATER_BLUE, ...PALETTES.utility.walls]);
  // Pump house.
  const x0 = 0.12;
  const z0 = 0.14;
  const x1 = 0.56;
  const z1 = 0.46;
  const h = 0.24;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, wall, { top: null });
  const walls = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1);
  const gap = door(ctx, walls[0], 0.13, 0.07, 0.14, ctx.scheme.door);
  walls.forEach((w, i) => facade(ctx, w, { floors: 1, floorH: h, density: 7, fillY: 0.4, ...(i === 0 ? { door: gap } : {}) }));
  ctx.b.hipRoof(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, LOT_TOP + h, 0.13, ctx.scheme.roof);
  // Round intake basin with water.
  const bx = 0.66;
  const bz = 0.7;
  const br = rand(ctx, 0.19, 0.22);
  ctx.b.cylinder(bx, bz, br, LOT_TOP, LOT_TOP + 0.07, 10, COMMON.concrete, { top: null });
  ctx.b.cylinder(bx, bz, br, LOT_TOP + 0.07, LOT_TOP + 0.08, 10, shade(COMMON.concrete, 1.05), { topRadius: br - 0.025, top: null });
  ctx.b.cylinder(bx, bz, br - 0.025, LOT_TOP + 0.05, LOT_TOP + 0.052, 10, ctx.abandoned ? COMMON.lawnDark : COMMON.water);
  // Pump unit: a vertical casing with a motor on top and a valve wheel.
  const px = 0.28;
  const pz = 0.7;
  ctx.b.box(px - 0.08, LOT_TOP, pz - 0.08, px + 0.08, LOT_TOP + 0.03, pz + 0.08, COMMON.concreteDark);
  ctx.b.cylinder(px, pz, 0.05, LOT_TOP + 0.03, LOT_TOP + 0.2, 8, TANK_BLUE, { top: null });
  ctx.b.cylinder(px, pz, 0.06, LOT_TOP + 0.2, LOT_TOP + 0.3, 8, shade(TANK_BLUE, 0.85), { top: COMMON.metal });
  ctx.b.cylinder(px + 0.075, pz, 0.03, LOT_TOP + 0.1, LOT_TOP + 0.106, 6, COMMON.red);
  // Pipes: basin to pump, pump to the house, out along the front.
  pipe(ctx, [px + 0.05, pz], [bx - br, pz], LOT_TOP + 0.06, 0.018, COMMON.metalDark);
  pipe(ctx, [px, pz - 0.05], [px, z1], LOT_TOP + 0.06, 0.018, COMMON.metalDark);
  pipe(ctx, [x1, 0.3], [0.86, 0.3], LOT_TOP + 0.03, 0.014, COMMON.metalDark);
  ctx.b.box(0.78, LOT_TOP, 0.2, 0.9, LOT_TOP + 0.14, 0.26, COMMON.metal, { top: COMMON.metalDark });
  patch(ctx, 0.22, MARGIN, 0.3, z0, COMMON.path);
}

/**
 * The water treatment plant, 7×6 (proto-4, final model P4-06), our own layout read from the isometric view, the
 * water's way from back to front:
 * - at the back, two round clarifiers with a rotating bridge across each and a dark centre well;
 * - in the middle, a row of rectangular aeration basins in a concrete frame, foaming pale water, a walkway between;
 * - at the front, a filter hall with a pitched roof, an office wing and a blue clean-water tank, a chlorine tank;
 * - pipes along the lot between the stages, a fence on the sides and lamp posts by the gate.
 * Low (under 0.8): the plant is wide, not tall.
 */
function waterTreatment(ctx: Ctx): void {
  lot(ctx, 'paved');
  const W = ctx.w;
  const H = ctx.h;
  const wall = pick(ctx, PALETTES.utility.walls);
  const water = ctx.abandoned ? COMMON.lawnDark : WATER_BLUE;
  const foam = ctx.abandoned ? COMMON.lawnDark : shade(WATER_BLUE, 1.18);
  const dirty = ctx.abandoned ? COMMON.lawnDark : hex(0x7f9a86);
  // Back: two clarifiers.
  const r = Math.min(1.05, (W - 1.2) / 4.4);
  const cz = H - 0.25 - r;
  for (const cx of [0.55 + r, W - 0.55 - r]) {
    ctx.b.cylinder(cx, cz, r, LOT_TOP, LOT_TOP + 0.12, 16, COMMON.concrete, { top: null });
    ctx.b.cylinder(cx, cz, r - 0.05, LOT_TOP + 0.09, LOT_TOP + 0.092, 16, dirty);
    ctx.b.cylinder(cx, cz, r * 0.18, LOT_TOP + 0.09, LOT_TOP + 0.13, 8, COMMON.concreteDark, { top: shade(COMMON.concreteDark, 0.7) });
    // The rotating bridge: a girder from the centre to the rim with a railing post at its end.
    const ang = rand(ctx, 0, Math.PI);
    const ex = cx + Math.cos(ang) * (r - 0.04);
    const ez = cz + Math.sin(ang) * (r - 0.04);
    const mx = (cx + ex) / 2;
    const mz = (cz + ez) / 2;
    const along = Math.abs(Math.cos(ang)) > Math.abs(Math.sin(ang));
    const half = (r - 0.04) / 2;
    if (along) ctx.b.box(mx - half, LOT_TOP + 0.13, mz - 0.025, mx + half, LOT_TOP + 0.16, mz + 0.025, COMMON.metal);
    else ctx.b.box(mx - 0.025, LOT_TOP + 0.13, mz - half, mx + 0.025, LOT_TOP + 0.16, mz + half, COMMON.metal);
    ctx.b.box(ex - 0.03, LOT_TOP + 0.12, ez - 0.03, ex + 0.03, LOT_TOP + 0.22, ez + 0.03, COMMON.hazard);
  }
  // Middle: aeration basins in a concrete frame, a walkway along them.
  const bz0 = 1.95;
  const bz1 = Math.min(cz - r - 0.2, bz0 + 1.25);
  const basins = 4;
  const bx0 = 0.45;
  const bx1 = W - 0.45;
  ctx.b.box(bx0, LOT_TOP, bz0, bx1, LOT_TOP + 0.1, bz1, COMMON.concrete, { top: null });
  const cell = (bx1 - bx0 - 0.08 * (basins + 1)) / basins;
  for (let k = 0; k < basins; k++) {
    const x0 = bx0 + 0.08 + k * (cell + 0.08);
    ctx.b.box(x0, LOT_TOP + 0.075, bz0 + 0.08, x0 + cell, LOT_TOP + 0.078, bz1 - 0.08, water);
    // Foam where the air bubbles up: pale patches.
    for (let j = 0; j < 3; j++) {
      const fx = x0 + cell * (0.2 + 0.3 * j);
      const fz = rand(ctx, bz0 + 0.25, bz1 - 0.25);
      ctx.b.cylinder(fx, fz, rand(ctx, 0.06, 0.1), LOT_TOP + 0.078, LOT_TOP + 0.081, 6, foam);
    }
  }
  // Walkway with a railing across the basins.
  const wz = (bz0 + bz1) / 2;
  ctx.b.box(bx0, LOT_TOP + 0.1, wz - 0.04, bx1, LOT_TOP + 0.115, wz + 0.04, COMMON.metal);
  ctx.b.box(bx0, LOT_TOP + 0.115, wz - 0.042, bx1, LOT_TOP + 0.17, wz - 0.036, COMMON.metalDark, { top: null });
  // Front: filter hall (pitched roof), office wing, clean-water tank, chlorine tank.
  const hz0 = 0.32;
  const hz1 = 1.55;
  const hx0 = 0.4;
  const hx1 = W * 0.56;
  const hh = rand(ctx, 0.34, 0.4);
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, wall, { top: null });
  const hall = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
  const gap = door(ctx, hall[0], 0.55, 0.12, 0.17, ctx.scheme.door);
  hall.forEach((w, i) => facade(ctx, w, { floors: 1, floorH: hh, density: 5, fillY: 0.45, ...(i === 0 ? { door: gap } : {}) }));
  ctx.b.prism(hx0 - 0.03, hz0 - 0.03, hx1 + 0.03, hz1 + 0.03, LOT_TOP + hh, 0.2, ctx.scheme.roof, 'x');
  // Office wing: lower, flat roof with a parapet.
  const ox0 = hx1 + 0.12;
  const ox1 = Math.min(W - 1.5, ox0 + 1.3);
  const oh = hh * 0.7;
  ctx.b.box(ox0, LOT_TOP, hz0 + 0.2, ox1, LOT_TOP + oh, hz1 - 0.2, ctx.scheme.wallAlt, { top: COMMON.concreteDark });
  const office = boxWalls(ox0, LOT_TOP, hz0 + 0.2, ox1, LOT_TOP + oh, hz1 - 0.2);
  facade(ctx, office[0], { floors: 1, floorH: oh, density: 6, fillY: 0.5 });
  ctx.b.box(ox0, LOT_TOP + oh, hz0 + 0.2, ox1, LOT_TOP + oh + 0.03, hz0 + 0.23, ctx.scheme.trim);
  // Clean-water tank: a squat blue drum.
  const tx = W - 0.85;
  const tz = (hz0 + hz1) / 2;
  ctx.b.cylinder(tx, tz, 0.45, LOT_TOP, LOT_TOP + 0.42, 14, TANK_BLUE, { top: shade(TANK_BLUE, 1.15) });
  ctx.b.cylinder(tx, tz, 0.47, LOT_TOP + 0.4, LOT_TOP + 0.43, 14, COMMON.metalDark, { top: null });
  // Chlorine tank: a small white cylinder lying on saddles.
  ctx.b.box(ox1 + 0.12, LOT_TOP, hz0 + 0.1, ox1 + 0.18, LOT_TOP + 0.06, hz0 + 0.5, COMMON.concreteDark);
  ctx.b.box(ox1 + 0.06, LOT_TOP + 0.06, hz0 + 0.12, ox1 + 0.26, LOT_TOP + 0.18, hz0 + 0.48, COMMON.white);
  // Pipes: clarifiers → basins → hall → tank.
  pipe(ctx, [0.55 + r, cz - r], [0.55 + r, bz1], LOT_TOP + 0.05, 0.03, COMMON.metalDark);
  pipe(ctx, [W - 0.55 - r, cz - r], [W - 0.55 - r, bz1], LOT_TOP + 0.05, 0.03, COMMON.metalDark);
  pipe(ctx, [W * 0.3, bz0], [W * 0.3, hz1], LOT_TOP + 0.05, 0.03, COMMON.metalDark);
  pipe(ctx, [hx1, tz], [tx - 0.45, tz], LOT_TOP + 0.08, 0.025, COMMON.metalDark);
  // Fence on the sides and the back; the front is the gate.
  fence(ctx, MARGIN + 0.02, MARGIN + 0.02, W - MARGIN - 0.02, H - MARGIN - 0.02, 0.1, COMMON.metalDark, [0.3, W - 0.3]);
  patch(ctx, 0.5, MARGIN, 1.3, hz0, COMMON.path);
  for (const lx of [0.42, 1.38]) ctx.b.box(lx - 0.012, LOT_TOP, MARGIN + 0.08, lx + 0.012, LOT_TOP + 0.3, MARGIN + 0.1, COMMON.metalDark);
}

export const WATER_WORKS: { water_tower: Archetype; water_pump: Archetype; water_treatment: Archetype } = {
  water_tower: { name: 'water tower', build: waterTower },
  water_pump: { name: 'water pump', build: waterPump },
  water_treatment: { name: 'water treatment plant', build: waterTreatment },
};
