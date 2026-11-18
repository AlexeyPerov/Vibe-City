// Fire stations of proto-3 (specs/proto-3/art/police-fire.png): a narrow firehouse with one tall red
// door, an apron and a slim hose tower (1×2, the narrow side is the front), and a large station with
// three red doors, an office wing with the flame and a tall hose tower with a ladder (3×2, the proto-2
// station widened). Brick, red doors, yellow apron lines.

import { boxWalls } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { flameEmblem, hedge, mirrored, plate, railing } from './civic-parts.ts';
import { rollDoor } from './industrial-parts.ts';
import { awning, bush, door, facade, flatRoof, lot, patch, roofClutter, tree } from './parts.ts';

const FIRE_RED = hex(0xc8402f);
const ENGINE_RED = hex(0xd23a2c);

/** Fire engine: red body, white cab roof and a ladder on top; faces +X turned by `turns`. */
function fireEngine(ctx: Ctx, x: number, z: number, turns: number): void {
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.1, 0.01, -0.034, 0.06, 0.07, 0.034, ENGINE_RED);
    ctx.b.box(0.06, 0.01, -0.032, 0.11, 0.066, 0.032, ENGINE_RED, { top: COMMON.white });
    ctx.b.rect({ o: [0.1101, 0.035, -0.026], u: [0, 0, 0.052], v: [0, 0.024, 0] }, COMMON.frameDark);
    ctx.b.box(-0.101, 0.03, -0.035, 0.111, 0.038, 0.035, COMMON.white, { top: null });
    ctx.b.box(-0.09, 0.07, -0.018, 0.05, 0.078, 0.018, COMMON.metal);
  });
}

/** Hose tower with windows, a railing on the roof and an outside ladder on its +X side. */
function hoseTower(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, h: number): void {
  const brick = shade(ctx.scheme.wall, 0.95);
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1, brick, { top: null });
  const tower = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + h, z1);
  const floors = Math.max(3, Math.round(h / 0.3));
  facade(ctx, tower[0], { floors, floorH: h / floors, density: 3, fillY: 0.45, frame: ctx.scheme.trim });
  facade(ctx, tower[1], { floors, floorH: h / floors, density: 3, fillY: 0.45, frame: ctx.scheme.trim });
  flatRoof(ctx, x0, z0, x1, z1, LOT_TOP + h, ctx.scheme.trim);
  railing(ctx, x0 + 0.02, z0 + 0.02, x1 - 0.02, z1 - 0.02, LOT_TOP + h + 0.03, 0.08, FIRE_RED);
  const l0 = z0 + (z1 - z0) * 0.3;
  const l1 = l0 + 0.1;
  for (const z of [l0, l1]) ctx.b.box(x1, LOT_TOP + 0.1, z, x1 + 0.012, LOT_TOP + h + 0.02, z + 0.01, COMMON.metalDark);
  for (let y = LOT_TOP + 0.16; y < LOT_TOP + h; y += 0.09) ctx.b.box(x1 + 0.002, y, l0, x1 + 0.01, y + 0.008, l1 + 0.01, COMMON.metal);
}

function fireStation(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const brick = ctx.scheme.wall;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Apron with yellow guide lines.
    patch(ctx, 0.12, MARGIN, 0.88, 0.62, COMMON.asphalt);
    for (const x of [0.26, 0.74]) patch(ctx, x - 0.006, MARGIN + 0.04, x + 0.006, 0.56, COMMON.hazard, 0.004);
    // Firehouse: one tall red door, the flame above it, windows on the sides.
    const x0 = 0.12;
    const x1 = 0.88;
    const z0 = 0.62;
    const z1 = 1.5;
    const hh = 0.52;
    ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + hh, z1, brick, { top: null });
    const walls = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + hh, z1);
    rollDoor(ctx, walls[0], 0.38, 0.46, 0.33, FIRE_RED);
    plate(ctx, walls[0], 0.38, 0.37, 0.1, COMMON.white, flameEmblem(ctx));
    ctx.b.rect({ o: [x0, LOT_TOP + hh - 0.05, z0 - 0.004], u: [x1 - x0, 0, 0], v: [0, 0.025, 0] }, ctx.scheme.trim);
    const gap = door(ctx, walls[3], 0.62, 0.09, 0.15, ctx.scheme.door);
    facade(ctx, walls[3], { floors: 2, floorH: hh / 2, density: 5, door: gap, frame: ctx.scheme.trim });
    facade(ctx, walls[1], { floors: 2, floorH: hh / 2, density: 5, frame: ctx.scheme.trim });
    facade(ctx, walls[2], { floors: 2, floorH: hh / 2, density: 4, frame: ctx.scheme.trim });
    flatRoof(ctx, x0, z0, x1, z1, LOT_TOP + hh, ctx.scheme.trim);
    roofClutter(ctx, x0 + 0.08, z0 + 0.3, x1 - 0.1, z1 - 0.08, LOT_TOP + hh, 2);
    // Slim hose tower at the back.
    hoseTower(ctx, 0.5, 1.5, 0.86, 1.86, Math.min(rand(ctx, 1.32, 1.42), ctx.maxHeight - 0.15 - LOT_TOP));
    if (chance(ctx, 0.5)) fireEngine(ctx, 0.5, 0.3, 1);
    // Green behind and along the side.
    tree(ctx, 0.24, 1.72, rand(ctx, 0.4, 0.46));
    bush(ctx, 0.2, 1.88, 0.05);
    hedge(ctx, 0.08, 0.66, 0.11, 1.45);
  });
}

function fireHeadquarters(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const brick = ctx.scheme.wall;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Apron in front of the garage with yellow guide lines.
    const hx0 = 0.62;
    const hx1 = 2.38;
    patch(ctx, hx0, MARGIN, hx1, 0.52, COMMON.asphalt);
    for (const x of [0.92, 1.5, 2.08]) patch(ctx, x - 0.006, MARGIN + 0.04, x + 0.006, 0.46, COMMON.hazard, 0.004);
    // Garage hall: three red doors under a trim band, two floors of windows at the back.
    const hz0 = 0.52;
    const hz1 = 1.46;
    const hh = 0.6;
    ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, brick, { top: null });
    const hall = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
    for (const cx of [0.3, 0.88, 1.46]) rollDoor(ctx, hall[0], cx, 0.42, 0.38, FIRE_RED);
    facade(ctx, hall[2], { floors: 2, floorH: hh / 2, density: 5, frame: ctx.scheme.trim });
    ctx.b.rect({ o: [hx0, LOT_TOP + 0.43, hz0 - 0.004], u: [hx1 - hx0, 0, 0], v: [0, 0.03, 0] }, ctx.scheme.trim);
    flatRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, ctx.scheme.trim);
    roofClutter(ctx, hx0 + 0.1, hz0 + 0.3, hx1 - 0.1, hz1 - 0.1, LOT_TOP + hh, 3);
    // Office wing with a red awning and the flame.
    const ox0 = 0.12;
    const oz0 = 0.62;
    const oz1 = 1.4;
    const oh = 0.44;
    ctx.b.box(ox0, LOT_TOP, oz0, hx0, LOT_TOP + oh, oz1, brick, { top: null });
    const office = boxWalls(ox0, LOT_TOP, oz0, hx0, LOT_TOP + oh, oz1);
    const gap = door(ctx, office[0], 0.24, 0.1, 0.14, ctx.scheme.door);
    facade(ctx, office[0], { floors: 2, floorH: oh / 2, density: 6, door: gap, frame: ctx.scheme.trim });
    facade(ctx, office[3], { floors: 2, floorH: oh / 2, density: 5, frame: ctx.scheme.trim });
    awning(ctx, office[0], 0.12, 0.36, LOT_TOP + 0.2, 0.06, FIRE_RED);
    plate(ctx, office[0], 0.24, 0.28, 0.13, COMMON.white, flameEmblem(ctx));
    flatRoof(ctx, ox0, oz0, hx0, oz1, LOT_TOP + oh, ctx.scheme.trim);
    patch(ctx, 0.28, MARGIN, 0.48, oz0, COMMON.paving);
    // Tall hose tower at the side.
    hoseTower(ctx, 2.42, 0.96, 2.84, 1.4, Math.min(rand(ctx, 1.7, 1.8), ctx.maxHeight - 0.15 - LOT_TOP));
    // Engines on the apron, some green.
    fireEngine(ctx, 0.92, 0.3, 1);
    if (chance(ctx, 0.6)) fireEngine(ctx, 2.08, 0.3, 1);
    tree(ctx, 0.3, 1.72, rand(ctx, 0.44, 0.52));
    tree(ctx, 2.66, 0.48, rand(ctx, 0.36, 0.42));
    tree(ctx, 1.9, 1.74, rand(ctx, 0.38, 0.46));
    bush(ctx, 1.1, 1.7, 0.07);
    hedge(ctx, 2.42, 1.56, 2.9, 1.63);
  });
}

export const CIVIC_FIRE: { fire_station: Archetype; fire_headquarters: Archetype } = {
  fire_station: { name: 'fire station', build: fireStation },
  fire_headquarters: { name: 'fire headquarters', build: fireHeadquarters },
};
