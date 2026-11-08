// Service buildings: power plant (2x2) and water pump (1x1).

import { boxWalls } from '../mesh-data.ts';
import { COMMON, hex, PALETTES, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { highWindows, ribs, rollDoor, shed } from './industrial-parts.ts';
import { door, facade, flatRoof, lot, patch, pipe, stack } from './parts.ts';

const WATER_BLUE = hex(0x9cc7e3);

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

function powerPlant(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const brick = pick(ctx, PALETTES.utility.wallsAlt);
  // Boiler house and turbine hall at the front.
  const bh = rand(ctx, 0.95, 1.15);
  const boiler = boxWalls(0.2, LOT_TOP, 0.3, 0.85, LOT_TOP + bh, 1.0);
  ctx.b.box(0.2, LOT_TOP, 0.3, 0.85, LOT_TOP + bh, 1.0, brick, { top: null });
  boiler.forEach((w) => highWindows(ctx, w, bh, 6));
  boiler.forEach((w) => ribs(ctx, w, 0.13, shade(brick, 0.85)));
  flatRoof(ctx, 0.2, 0.3, 0.85, 1.0, LOT_TOP + bh, shade(brick, 0.8));
  const turbine = shed(ctx, { x0: 0.85, z0: 0.36, x1: 1.75, z1: 0.94, h: rand(ctx, 0.48, 0.56), roof: 'gable-x', roofH: 0.12, wall: ctx.scheme.wall });
  rollDoor(ctx, turbine.walls[0], 0.7, 0.18, 0.3, ctx.scheme.accent);
  const office = boxWalls(0.2, LOT_TOP, 0.12, 0.6, LOT_TOP + 0.18, 0.3);
  ctx.b.box(0.2, LOT_TOP, 0.12, 0.6, LOT_TOP + 0.18, 0.3, ctx.scheme.wall, { top: null });
  const gap = door(ctx, office[0], 0.2, 0.06, 0.12, ctx.scheme.door);
  facade(ctx, office[0], { floors: 1, floorH: 0.18, density: 9, door: gap });
  flatRoof(ctx, 0.2, 0.12, 0.6, 0.3, LOT_TOP + 0.18, ctx.scheme.trim);
  // Cooling towers or a pair of stacks plus a coal heap at the back.
  if (style(ctx, 2) === 1) {
    const h = rand(ctx, 1.6, 2.0);
    coolingTower(ctx, 0.5, 1.5, 0.32, h);
    coolingTower(ctx, 1.25, 1.52, 0.3, h * 0.94);
    pipe(ctx, [0.75, 1.2], [0.75, 1.0], LOT_TOP + 0.2, 0.03, COMMON.metalDark);
  } else {
    const h = Math.min(rand(ctx, 3.4, 4.4), ctx.maxHeight - 0.05);
    stack(ctx, 0.45, 1.35, LOT_TOP, LOT_TOP + h, 0.1, true);
    stack(ctx, 0.75, 1.35, LOT_TOP, LOT_TOP + h, 0.1, true);
    ctx.b.pyramid(1.0, 1.15, 1.7, 1.8, LOT_TOP, 0.28, hex(0x2e2c2a));
    ctx.b.hexahedron(
      [
        [0.85, LOT_TOP + 0.75, 1.2], [1.2, LOT_TOP + 0.05, 1.2], [1.2, LOT_TOP + 0.05, 1.26], [0.85, LOT_TOP + 0.75, 1.26],
        [0.85, LOT_TOP + 0.79, 1.2], [1.2, LOT_TOP + 0.09, 1.2], [1.2, LOT_TOP + 0.09, 1.26], [0.85, LOT_TOP + 0.79, 1.26],
      ],
      COMMON.metal,
    );
  }
  // Transformer yard.
  for (let i = 0; i < 3; i++) {
    const x = 1.15 + i * 0.2;
    ctx.b.box(x - 0.05, LOT_TOP, 0.14, x + 0.05, LOT_TOP + 0.09, 0.26, COMMON.metalDark, { top: COMMON.metal });
    ctx.b.box(x - 0.008, LOT_TOP, 0.29, x + 0.008, LOT_TOP + 0.3, 0.306, COMMON.metal);
  }
  ctx.b.box(1.13, LOT_TOP + 0.28, 0.292, 1.57, LOT_TOP + 0.295, 0.304, COMMON.metal);
}

function waterPump(ctx: Ctx): void {
  lot(ctx, 'paved');
  const wall = pick(ctx, [WATER_BLUE, ...PALETTES.utility.walls]);
  // Pump house.
  const x0 = 0.12;
  const z0 = 0.14;
  const x1 = 0.5;
  const z1 = 0.42;
  const h = 0.22;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, wall, { top: null });
  const walls = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1);
  const gap = door(ctx, walls[0], 0.12, 0.06, 0.13, ctx.scheme.door);
  walls.forEach((w, i) => facade(ctx, w, { floors: 1, floorH: h, density: 7, fillY: 0.4, door: i === 0 ? gap : undefined }));
  ctx.b.hipRoof(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, LOT_TOP + h, 0.12, ctx.scheme.roof);
  // Water tower on four legs.
  const tx = 0.68;
  const tz = 0.64;
  const legTop = LOT_TOP + rand(ctx, 0.75, 0.9);
  const r = rand(ctx, 0.13, 0.16);
  for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const lx = tx + dx * r * 0.62;
    const lz = tz + dz * r * 0.62;
    ctx.b.box(lx - 0.012, LOT_TOP, lz - 0.012, lx + 0.012, legTop, lz + 0.012, COMMON.metalDark, { top: null });
  }
  ctx.b.box(tx - r * 0.65, LOT_TOP + 0.35, tz - r * 0.65, tx + r * 0.65, LOT_TOP + 0.37, tz + r * 0.65, COMMON.metalDark);
  ctx.b.cylinder(tx, tz, 0.02, LOT_TOP, legTop, 6, COMMON.metal, { top: null });
  const tankTop = legTop + rand(ctx, 0.26, 0.32);
  const tankColor = pick(ctx, [WATER_BLUE, COMMON.white, shade(WATER_BLUE, 0.85)]);
  ctx.b.cylinder(tx, tz, r, legTop, tankTop, 10, tankColor, { top: null });
  ctx.b.cylinder(tx, tz, r + 0.006, legTop + (tankTop - legTop) * 0.45, legTop + (tankTop - legTop) * 0.6, 10, ctx.scheme.accent, { top: null });
  ctx.b.cone(tx, tz, r * 1.06, tankTop, tankTop + 0.12, 10, ctx.scheme.roof);
  // Reservoir basin.
  const px0 = 0.12;
  const pz0 = 0.56;
  const px1 = 0.48;
  const pz1 = 0.88;
  ctx.b.box(px0, LOT_TOP, pz0, px1, LOT_TOP + 0.03, pz1, COMMON.concrete, { top: null });
  ctx.b.rect({ o: [px0 + 0.015, LOT_TOP + 0.022, pz0 + 0.015], u: [px1 - px0 - 0.03, 0, 0], v: [0, 0, pz1 - pz0 - 0.03] }, ctx.abandoned ? COMMON.lawnDark : COMMON.water);
  pipe(ctx, [0.3, 0.42], [0.3, pz0], LOT_TOP + 0.03, 0.012, COMMON.metalDark);
  pipe(ctx, [x1, 0.3], [tx, 0.3], LOT_TOP + 0.03, 0.012, COMMON.metalDark);
  pipe(ctx, [tx, 0.3], [tx, tz - r * 0.62], LOT_TOP + 0.03, 0.012, COMMON.metalDark);
  patch(ctx, 0.2, MARGIN, 0.26, z0, COMMON.path);
}

export const UTILITY: { power_plant: Archetype; water_pump: Archetype } = {
  power_plant: { name: 'power plant', build: powerPlant },
  water_pump: { name: 'water pump', build: waterPump },
};
