// Police station and fire station (2×2, art/services.png): two-storey brick blocks with a readable
// emblem at the entrance — a blue shield with a gold star, a flame — a fenced yard with a patrol car
// for the police, red garage doors, an apron and a hose tower with a ladder for the firemen.

import { boxWalls, type Rgb } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { flagPole, flameEmblem, hedge, mirrored, plate, shieldEmblem } from './civic-parts.ts';
import { chainFence, rollDoor } from './industrial-parts.ts';
import { antenna, awning, bush, door, facade, flatRoof, lot, patch, roofClutter, tree } from './parts.ts';

const POLICE_BLUE = hex(0x2f5f9e);
const FIRE_RED = hex(0xc8402f);

/** Patrol car: white body, blue roof and a light bar; faces +X turned by `turns`. */
function patrolCar(ctx: Ctx, x: number, z: number, turns: number): void {
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.06, 0.008, -0.029, 0.06, 0.036, 0.029, COMMON.white);
    ctx.b.box(-0.032, 0.036, -0.026, 0.026, 0.058, 0.026, COMMON.frameDark, { top: POLICE_BLUE });
    ctx.b.box(-0.012, 0.058, -0.018, 0.0, 0.066, 0.018, hex(0xd8343c));
    ctx.b.box(0.0, 0.058, -0.018, 0.012, 0.066, 0.018, hex(0x3f7fe0));
  });
}

/** Roof railing: posts at the corners and a top rail around [x0, x1] × [z0, z1] at height y. */
function railing(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y: number, h: number, color: Rgb): void {
  const t = 0.008;
  for (const [x, z] of [[x0, z0], [x1 - t, z0], [x1 - t, z1 - t], [x0, z1 - t]] as const) ctx.b.box(x, y, z, x + t, y + h, z + t, color);
  ctx.b.box(x0, y + h - t, z0, x1, y + h, z0 + t, color);
  ctx.b.box(x0, y + h - t, z1 - t, x1, y + h, z1, color);
  ctx.b.box(x0, y + h - t, z0 + t, x0 + t, y + h, z1 - t, color);
  ctx.b.box(x1 - t, y + h - t, z0 + t, x1, y + h, z1 - t, color);
}

function policeStation(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const brick = ctx.scheme.wall;
  const stone = ctx.scheme.wallAlt;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    const x0 = 0.16;
    const x1 = 1.3;
    const z0 = 0.44;
    const z1 = 1.3;
    const floorH = 0.27;
    const top = LOT_TOP + floorH * 2;
    // Main block.
    ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, brick, { top: null });
    const walls = boxWalls(x0, LOT_TOP, z0, x1, top, z1);
    walls.forEach((w, i) => facade(ctx, w, { floors: 2, floorH, density: 6, frame: ctx.scheme.trim, ...(i === 0 ? { door: [0.36, 0.8] as [number, number] } : {}) }));
    flatRoof(ctx, x0, z0, x1, z1, top, ctx.scheme.trim);
    roofClutter(ctx, x0 + 0.1, z0 + 0.45, x0 + 0.6, z1 - 0.1, top, 2);
    ctx.b.box(0.92, top, 0.9, 1.16, top + 0.12, 1.14, shade(brick, 0.92), { top: COMMON.concreteDark });
    antenna(ctx, 1.04, 1.02, top + 0.12, 0.42);
    // Entrance bay in light stone with the shield, a blue canopy on two columns.
    const bx0 = 0.56;
    const bx1 = 0.92;
    const bz0 = 0.36;
    ctx.b.box(bx0, LOT_TOP, bz0, bx1, top + 0.05, z0 + 0.01, stone, { top: shade(stone, 0.9) });
    const bay = boxWalls(bx0, LOT_TOP, bz0, bx1, top + 0.05, z0)[0];
    door(ctx, bay, 0.18, 0.13, 0.16, ctx.scheme.door);
    plate(ctx, bay, 0.18, 0.3, 0.2, COMMON.white, shieldEmblem(ctx));
    ctx.b.box(bx0 - 0.04, LOT_TOP + 0.18, 0.22, bx1 + 0.04, LOT_TOP + 0.205, bz0, POLICE_BLUE);
    for (const x of [bx0 - 0.02, bx1 + 0.01]) ctx.b.box(x, LOT_TOP, 0.23, x + 0.014, LOT_TOP + 0.18, 0.244, COMMON.white);
    patch(ctx, 0.62, MARGIN, 0.86, 0.36, COMMON.paving);
    // Fenced yard with a garage and a patrol car.
    const yx0 = 1.38;
    const yx1 = 2 - MARGIN - 0.02;
    patch(ctx, yx0, 0.5, yx1, 1.9, COMMON.asphalt);
    chainFence(ctx, yx0, 0.5, yx1, 1.9, null);
    ctx.b.box(yx0 + 0.05, LOT_TOP, 1.42, yx1 - 0.04, LOT_TOP + 0.22, 1.86, stone, { top: COMMON.concreteDark });
    rollDoor(ctx, boxWalls(yx0 + 0.05, LOT_TOP, 1.42, yx1 - 0.04, LOT_TOP + 0.22, 1.86)[0], 0.22, 0.26, 0.15, shade(stone, 0.8));
    patrolCar(ctx, 1.62, 0.92, 1);
    if (rand(ctx, 0, 1) < 0.6) patrolCar(ctx, 1.62, 1.18, 1);
    // Green: hedges along the front, a flag, two yard trees at the back.
    hedge(ctx, x0, 0.3, 0.5, 0.36);
    hedge(ctx, 0.98, 0.3, x1, 0.36);
    flagPole(ctx, 0.26, 0.18, 0.5, POLICE_BLUE);
    tree(ctx, 0.32, 1.62, rand(ctx, 0.42, 0.5));
    tree(ctx, 1.02, 1.66, rand(ctx, 0.38, 0.46));
    bush(ctx, 0.62, 1.52, 0.06);
  });
}

function fireStation(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const brick = ctx.scheme.wall;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Apron in front of the garage with yellow guide lines.
    patch(ctx, 0.5, MARGIN, 1.5, 0.5, COMMON.asphalt);
    for (const x of [0.75, 1.25]) patch(ctx, x - 0.006, MARGIN + 0.04, x + 0.006, 0.44, COMMON.hazard, 0.004);
    // Garage hall: two red doors.
    const hx0 = 0.5;
    const hx1 = 1.5;
    const hz0 = 0.5;
    const hz1 = 1.42;
    const hh = 0.56;
    ctx.b.box(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1, brick, { top: null });
    const hall = boxWalls(hx0, LOT_TOP, hz0, hx1, LOT_TOP + hh, hz1);
    rollDoor(ctx, hall[0], 0.27, 0.36, 0.34, FIRE_RED);
    rollDoor(ctx, hall[0], 0.73, 0.36, 0.34, FIRE_RED);
    facade(ctx, hall[2], { floors: 2, floorH: hh / 2, density: 5, frame: ctx.scheme.trim });
    ctx.b.rect({ o: [hx0, LOT_TOP + 0.44, hz0 - 0.004], u: [hx1 - hx0, 0, 0], v: [0, 0.03, 0] }, ctx.scheme.trim);
    flatRoof(ctx, hx0, hz0, hx1, hz1, LOT_TOP + hh, ctx.scheme.trim);
    roofClutter(ctx, hx0 + 0.1, hz0 + 0.3, hx1 - 0.1, hz1 - 0.1, LOT_TOP + hh, 2);
    // Office annex with a red awning and the flame.
    const ox0 = 0.12;
    const oz0 = 0.6;
    const oz1 = 1.32;
    const oh = 0.42;
    ctx.b.box(ox0, LOT_TOP, oz0, hx0, LOT_TOP + oh, oz1, brick, { top: null });
    const office = boxWalls(ox0, LOT_TOP, oz0, hx0, LOT_TOP + oh, oz1);
    const gap = door(ctx, office[0], 0.2, 0.1, 0.14, ctx.scheme.door);
    facade(ctx, office[0], { floors: 2, floorH: oh / 2, density: 6, door: gap, frame: ctx.scheme.trim });
    facade(ctx, office[3], { floors: 2, floorH: oh / 2, density: 5, frame: ctx.scheme.trim });
    awning(ctx, office[0], 0.1, 0.3, LOT_TOP + 0.2, 0.06, FIRE_RED);
    plate(ctx, office[0], 0.2, 0.27, 0.13, COMMON.white, flameEmblem(ctx));
    flatRoof(ctx, ox0, oz0, hx0, oz1, LOT_TOP + oh, ctx.scheme.trim);
    patch(ctx, 0.22, MARGIN, 0.42, oz0, COMMON.paving);
    // Hose tower with a railing and a ladder.
    const tx0 = 1.5;
    const tx1 = 1.86;
    const tz0 = 0.98;
    const tz1 = 1.36;
    const th = Math.min(rand(ctx, 1.45, 1.6), ctx.maxHeight - 0.18);
    ctx.b.box(tx0, LOT_TOP, tz0, tx1, LOT_TOP + th, tz1, shade(brick, 0.95), { top: null });
    const tower = boxWalls(tx0, LOT_TOP, tz0, tx1, LOT_TOP + th, tz1);
    facade(ctx, tower[0], { floors: 5, floorH: th / 5, density: 3, fillY: 0.45, frame: ctx.scheme.trim });
    facade(ctx, tower[1], { floors: 5, floorH: th / 5, density: 3, fillY: 0.45, frame: ctx.scheme.trim });
    flatRoof(ctx, tx0, tz0, tx1, tz1, LOT_TOP + th, ctx.scheme.trim);
    railing(ctx, tx0 + 0.02, tz0 + 0.02, tx1 - 0.02, tz1 - 0.02, LOT_TOP + th + 0.03, 0.08, COMMON.frameDark);
    for (const z of [tz0 + 0.12, tz0 + 0.22]) ctx.b.box(tx1, LOT_TOP + 0.1, z, tx1 + 0.012, LOT_TOP + th + 0.02, z + 0.01, COMMON.metalDark);
    for (let y = LOT_TOP + 0.16; y < LOT_TOP + th; y += 0.09) ctx.b.box(tx1 + 0.002, y, tz0 + 0.12, tx1 + 0.01, y + 0.008, tz0 + 0.23, COMMON.metal);
    // Green.
    tree(ctx, 0.3, 1.62, rand(ctx, 0.42, 0.5));
    tree(ctx, 1.7, 0.5, rand(ctx, 0.34, 0.4));
    bush(ctx, 0.96, 1.6, 0.07);
    hedge(ctx, 1.55, 1.55, 1.9, 1.62);
  });
}

export const CIVIC_SERVICES: { police_station: Archetype; fire_station: Archetype } = {
  police_station: { name: 'police station', build: policeStation },
  fire_station: { name: 'fire station', build: fireStation },
};
