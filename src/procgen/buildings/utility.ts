// Water buildings of proto-3 (specs/proto-3/art/power-water-waste.png), both 1×1: the water tower — a
// tank on four steel legs with a ladder, or a globe on a column — and the pump station: a small pump
// house with a hip roof, a round intake basin, a pump unit and pipes. The power plants are in
// utility-power.ts.

import { boxWalls } from '../mesh-data.ts';
import { COMMON, hex, PALETTES, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { sphere } from './civic-parts.ts';
import { door, facade, lot, patch, pipe } from './parts.ts';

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
 * The water treatment plant, 7×6 (proto-4, P4-00): a placeholder until its final model (P4-06) — a row of
 * round settling tanks, a long filter hall and an office, readable from the isometric view.
 */
function waterTreatment(ctx: Ctx): void {
  lot(ctx, 'paved');
  const W = ctx.w;
  const H = ctx.h;
  const wall = pick(ctx, PALETTES.utility.walls);
  // Filter hall along the front.
  const hx0 = 0.4;
  const hx1 = W - 0.4;
  const hz0 = 0.35;
  const hz1 = 1.6;
  const hh = rand(ctx, 0.36, 0.42);
  ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, wall, { top: null });
  const hall = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
  const gap = door(ctx, hall[0], 0.6, 0.1, 0.16, ctx.scheme.door);
  hall.forEach((w, i) => facade(ctx, w, { floors: 1, floorH: hh, density: 5, fillY: 0.45, ...(i === 0 ? { door: gap } : {}) }));
  ctx.b.hipRoof(hx0 - 0.03, hz0 - 0.03, hx1 + 0.03, hz1 + 0.03, LOT_TOP + hh, 0.16, ctx.scheme.roof);
  // Settling tanks: two rows of round basins behind the hall.
  const r = Math.min(0.62, (W - 0.8) / 8);
  for (const tz of [H * 0.48, H * 0.78]) {
    for (let k = 0; k < 4; k++) {
      const tx = 0.4 + r + k * ((W - 0.8 - 2 * r) / 3);
      ctx.b.cylinder(tx, tz, r, LOT_TOP, LOT_TOP + 0.1, 12, COMMON.concrete, { top: null });
      ctx.b.cylinder(tx, tz, r - 0.04, LOT_TOP + 0.07, LOT_TOP + 0.072, 12, ctx.abandoned ? COMMON.lawnDark : WATER_BLUE);
      ctx.b.box(tx - 0.012, LOT_TOP + 0.1, tz - r, tx + 0.012, LOT_TOP + 0.13, tz + r, COMMON.metalDark);
    }
  }
  // Pipes from the tanks to the hall.
  pipe(ctx, [W * 0.25, hz1], [W * 0.25, H * 0.78], LOT_TOP + 0.05, 0.03, COMMON.metalDark);
  pipe(ctx, [W * 0.75, hz1], [W * 0.75, H * 0.78], LOT_TOP + 0.05, 0.03, COMMON.metalDark);
  patch(ctx, 0.5, MARGIN, 1.3, hz0, COMMON.path);
}

export const WATER_WORKS: { water_tower: Archetype; water_pump: Archetype; water_treatment: Archetype } = {
  water_tower: { name: 'water tower', build: waterTower },
  water_pump: { name: 'water pump', build: waterPump },
  water_treatment: { name: 'water treatment plant', build: waterTreatment },
};
