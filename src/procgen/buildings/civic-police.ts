// Police buildings of proto-3 (specs/proto-3/art/police-fire.png), three size tiers with their own
// silhouettes: a glazed kiosk with a blue roof and one patrol car (1×1), a two-storey brick station
// with a stone entrance bay and a fenced car yard (3×2, the proto-2 station widened), and a stone and
// blue-glass headquarters with a tower, a radio mast and a car park behind (3×3). All carry the blue
// shield with a gold star at the entrance.

import { boxWalls, subWall, type Rgb } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, glassColor, LOT_TOP, MARGIN, pick, rand, style, type Archetype, type Ctx } from './context.ts';
import { flagPole, hedge, mirrored, plate, railing, shieldEmblem } from './civic-parts.ts';
import { chainFence, rollDoor } from './industrial-parts.ts';
import { antenna, bush, door, facade, flatRoof, lot, patch, roofClutter, stoop, tree } from './parts.ts';

const POLICE_BLUE = hex(0x2f5f9e);
const HQ_GLASS = hex(0x3f6f9f);
/** Warm sandstone of the headquarters, so it never reads as the white hospital next to it. */
const HQ_STONE: readonly Rgb[] = [hex(0xd8c39c), hex(0xcdb58c), hex(0xe0cda8)];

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

/** Parking stall lines along X between x0 and x1 at the front edge z0 of a lot of depth d. */
function stalls(ctx: Ctx, x0: number, x1: number, z0: number, d: number, step: number): void {
  for (let x = x0; x <= x1 + 1e-6; x += step) patch(ctx, x - 0.004, z0, x + 0.004, z0 + d, COMMON.paint, 0.004);
}

function policePost(ctx: Ctx): void {
  lot(ctx, 'lawn');
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Forecourt and a parking spot for the patrol car.
    patch(ctx, 0.1, MARGIN, 0.92, 0.34, COMMON.paving);
    patch(ctx, 0.6, 0.34, 0.92, 0.9, COMMON.asphalt);
    // Kiosk: light stone walls, a big window, a blue door; the shield above the door.
    const x0 = 0.14;
    const x1 = 0.5;
    const z0 = 0.4;
    const z1 = 0.74;
    const hh = 0.27;
    const wall = ctx.scheme.wallAlt;
    ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + hh, z1, wall, { top: null });
    const walls = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + hh, z1);
    door(ctx, walls[0], 0.27, 0.08, 0.17, POLICE_BLUE);
    ctx.b.rect(subWall(walls[0], 0.03, 0.08, 0.19, 0.2, 0.004), COMMON.frameDark);
    ctx.b.rect(subWall(walls[0], 0.04, 0.09, 0.18, 0.19, 0.008), glassColor(ctx));
    plate(ctx, walls[0], 0.27, 0.19, 0.06, COMMON.white, shieldEmblem(ctx));
    for (const i of [1, 3]) facade(ctx, walls[i]!, { floors: 1, floorH: hh, density: 6, fillX: 0.7, fillY: 0.5, frame: COMMON.frameDark });
    facade(ctx, walls[2], { floors: 1, floorH: hh, density: 4, fillY: 0.4, frame: COMMON.frameDark });
    // Blue roof slab overhanging the front, a white band under it, a light bar and an antenna.
    const top = LOT_TOP + hh;
    ctx.b.box(x0 - 0.02, top - 0.03, z0 - 0.02, x1 + 0.02, top, z1 + 0.02, COMMON.white, { top: null });
    ctx.b.box(x0 - 0.04, top, z0 - 0.06, x1 + 0.04, top + 0.04, z1 + 0.04, POLICE_BLUE, { top: shade(POLICE_BLUE, 1.12) });
    ctx.b.box(x0 + 0.12, top + 0.04, z0 + 0.04, x0 + 0.18, top + 0.06, z0 + 0.1, hex(0xd8343c));
    ctx.b.box(x0 + 0.18, top + 0.04, z0 + 0.04, x0 + 0.24, top + 0.06, z0 + 0.1, hex(0x3f7fe0));
    antenna(ctx, x1 - 0.05, z1 - 0.05, top + 0.04, rand(ctx, 0.24, 0.3));
    stoop(ctx, walls[0], 0.27, 0.12, 0.05);
    // The car, bollards along the forecourt, a bench and some green.
    patrolCar(ctx, 0.76, 0.6, 1);
    for (const x of [0.18, 0.3, 0.42]) ctx.b.cylinder(x, 0.28, 0.012, LOT_TOP, LOT_TOP + 0.05, 5, COMMON.concreteDark);
    tree(ctx, 0.28, 0.88, rand(ctx, 0.4, 0.46));
    bush(ctx, 0.52, 0.86, 0.05);
    hedge(ctx, 0.1, 0.38, 0.13, 0.76);
  });
}

function policeStation(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const brick = ctx.scheme.wall;
  const stone = ctx.scheme.wallAlt;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    const x0 = 0.18;
    const x1 = 1.86;
    const z0 = 0.5;
    const z1 = 1.52;
    const floorH = 0.27;
    const top = LOT_TOP + floorH * 2;
    // Main block.
    ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, brick, { top: null });
    const walls = boxWalls(x0, LOT_TOP, z0, x1, top, z1);
    walls.forEach((w, i) => facade(ctx, w, { floors: 2, floorH, density: 6, frame: ctx.scheme.trim, ...(i === 0 ? { door: [0.68, 1.02] as [number, number] } : {}) }));
    flatRoof(ctx, x0, z0, x1, z1, top, ctx.scheme.trim);
    roofClutter(ctx, x0 + 0.1, z0 + 0.45, x0 + 0.8, z1 - 0.1, top, 3);
    ctx.b.box(1.4, top, 1.0, 1.66, top + 0.13, 1.3, shade(brick, 0.92), { top: COMMON.concreteDark });
    antenna(ctx, 1.53, 1.15, top + 0.13, rand(ctx, 0.4, 0.46));
    // Entrance bay in light stone with the shield, a blue canopy on two columns.
    const bx0 = 0.84;
    const bx1 = 1.22;
    const bz0 = 0.36;
    ctx.b.box(bx0, LOT_TOP, bz0, bx1, top + 0.06, z0 + 0.01, stone, { top: shade(stone, 0.9) });
    const bay = boxWalls(bx0, LOT_TOP, bz0, bx1, top + 0.06, z0)[0];
    door(ctx, bay, 0.19, 0.14, 0.17, ctx.scheme.door);
    plate(ctx, bay, 0.19, 0.31, 0.21, COMMON.white, shieldEmblem(ctx));
    ctx.b.box(bx0 - 0.05, LOT_TOP + 0.19, 0.2, bx1 + 0.05, LOT_TOP + 0.215, bz0, POLICE_BLUE);
    for (const x of [bx0 - 0.03, bx1 + 0.016]) ctx.b.box(x, LOT_TOP, 0.21, x + 0.014, LOT_TOP + 0.19, 0.224, COMMON.white);
    patch(ctx, 0.9, MARGIN, 1.16, 0.36, COMMON.paving);
    // Fenced car yard with a two-door garage and patrol cars.
    const yx0 = 1.98;
    const yx1 = ctx.w - MARGIN - 0.03;
    const yz0 = 0.34;
    const yz1 = ctx.h - MARGIN - 0.04;
    patch(ctx, yx0, MARGIN, yx0 + 0.36, yz0, COMMON.asphalt);
    patch(ctx, yx0, yz0, yx1, yz1, COMMON.asphalt);
    chainFence(ctx, yx0, yz0, yx1, yz1, [yx0 + 0.02, yx0 + 0.34]);
    const gz0 = 1.42;
    ctx.b.box(yx0 + 0.05, LOT_TOP, gz0, yx1 - 0.04, LOT_TOP + 0.24, yz1 - 0.03, stone, { top: COMMON.concreteDark });
    const garage = boxWalls(yx0 + 0.05, LOT_TOP, gz0, yx1 - 0.04, LOT_TOP + 0.24, yz1 - 0.03)[0];
    rollDoor(ctx, garage, 0.22, 0.28, 0.16, shade(stone, 0.8));
    rollDoor(ctx, garage, 0.6, 0.28, 0.16, shade(stone, 0.8));
    stalls(ctx, yx0 + 0.1, yx1 - 0.08, 0.66, 0.18, 0.24);
    patrolCar(ctx, 2.22, 0.8, 1);
    patrolCar(ctx, 2.46, 0.8, 1);
    if (chance(ctx, 0.6)) patrolCar(ctx, 2.7, 0.8, 1);
    // Green: hedges along the front, a flag, yard trees at the back.
    hedge(ctx, x0, 0.3, 0.74, 0.36);
    hedge(ctx, 1.32, 0.3, x1, 0.36);
    flagPole(ctx, 0.3, 0.18, 0.52, POLICE_BLUE);
    tree(ctx, 0.36, 1.74, rand(ctx, 0.44, 0.52));
    tree(ctx, 1.12, 1.76, rand(ctx, 0.4, 0.48));
    bush(ctx, 1.62, 1.7, 0.07);
    bush(ctx, 0.74, 1.66, 0.06);
  });
}

/** A block with banded glass on every side; returns its roof height. */
function glassBlock(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number, floorH: number, wall: Rgb, doorSpan?: [number, number]): number {
  const top = LOT_TOP + floors * floorH;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, wall, { top: null });
  boxWalls(x0, LOT_TOP, z0, x1, top, z1).forEach((w, i) =>
    facade(ctx, w, { floors, floorH, density: 6, fillX: 0.62, fillY: 0.56, glass: HQ_GLASS, frame: ctx.scheme.trim, ...(i === 0 && doorSpan ? { door: doorSpan } : {}) }),
  );
  return top;
}

function policeHeadquarters(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const stone = pick(ctx, HQ_STONE);
  const floorH = 0.26;
  const s = ctx.w;
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Forecourt with flag poles, steps up to the entrance.
    patch(ctx, 0.95, MARGIN, 2.05, 0.66, COMMON.paving);
    patch(ctx, 0.62, 0.22, 2.38, 0.36, COMMON.paving);
    // Main block (four storeys) and the central tower (six) with a blue cornice and a radio mast.
    const top = glassBlock(ctx, 0.28, 0.86, 2.72, 2.0, 4, floorH, stone);
    ctx.b.box(0.26, top - 0.04, 0.84, 2.74, top, 2.02, POLICE_BLUE, { top: null });
    flatRoof(ctx, 0.28, 0.86, 2.72, 2.0, top, shade(stone, 0.9));
    roofClutter(ctx, 0.4, 1.3, 0.95, 1.9, top, 3);
    roofClutter(ctx, 2.05, 1.3, 2.6, 1.9, top, 3);
    const tx0 = 1.08;
    const tx1 = 1.92;
    const tz0 = 0.72;
    const tz1 = 1.66;
    const tower = glassBlock(ctx, tx0, tz0, tx1, tz1, 6, floorH, shade(stone, 1.04), [0.26, 0.58]);
    ctx.b.box(tx0 - 0.02, tower - 0.05, tz0 - 0.02, tx1 + 0.02, tower, tz1 + 0.02, POLICE_BLUE, { top: null });
    flatRoof(ctx, tx0, tz0, tx1, tz1, tower, shade(stone, 0.9));
    railing(ctx, tx0 + 0.05, tz0 + 0.05, tx1 - 0.05, tz1 - 0.05, tower + 0.03, 0.06, COMMON.frameDark);
    const mx = 1.5;
    const mz = 1.3;
    const mastTop = Math.min(tower + rand(ctx, 0.62, 0.72), ctx.maxHeight - 0.04);
    for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      ctx.b.box(mx + dx * 0.05 - 0.007, tower, mz + dz * 0.05 - 0.007, mx + dx * 0.05 + 0.007, tower + 0.12, mz + dz * 0.05 + 0.007, COMMON.metalDark);
    }
    ctx.b.box(mx - 0.012, tower + 0.12, mz - 0.012, mx + 0.012, mastTop, mz + 0.012, COMMON.metalDark);
    for (const y of [0.3, 0.45]) ctx.b.box(mx - 0.1, tower + y, mz - 0.006, mx + 0.1, tower + y + 0.012, mz + 0.006, COMMON.metalDark);
    ctx.b.box(mx - 0.006, mastTop - 0.02, mz - 0.006, mx + 0.006, mastTop, mz + 0.006, hex(0xd8343c));
    // The shield above a blue canopy on four columns; steps.
    const front = boxWalls(tx0, LOT_TOP, tz0, tx1, tower, tz1)[0];
    door(ctx, front, 0.42, 0.26, 0.21, shade(HQ_GLASS, 0.75), COMMON.frameDark);
    plate(ctx, front, 0.42, 0.34, 0.24, COMMON.white, shieldEmblem(ctx));
    ctx.b.box(1.12, LOT_TOP + 0.24, 0.42, 1.88, LOT_TOP + 0.27, tz0, POLICE_BLUE, { top: shade(POLICE_BLUE, 1.1) });
    for (const x of [1.14, 1.84]) ctx.b.box(x, LOT_TOP, 0.44, x + 0.02, LOT_TOP + 0.24, 0.46, COMMON.white);
    for (let i = 0; i < 3; i++) ctx.b.box(1.2 + i * 0.03, LOT_TOP, 0.62 + i * 0.03, 1.8 - i * 0.03, LOT_TOP + 0.015 * (i + 1), tz0, shade(COMMON.concrete, 1.04 - i * 0.03));
    for (const [x, c] of [[0.98, POLICE_BLUE], [1.12, COMMON.white], [1.26, POLICE_BLUE]] as const) flagPole(ctx, x, 0.12, 0.62, c);
    // Car park behind with patrol cars.
    const pz0 = 2.14;
    const pz1 = s - MARGIN - 0.05;
    patch(ctx, 0.2, pz0, s - 0.2, pz1, COMMON.asphalt);
    stalls(ctx, 0.3, s - 0.3, pz0 + 0.04, 0.3, 0.2);
    const cars = 3 + Math.floor(rand(ctx, 0, 3));
    for (let i = 0; i < cars; i++) patrolCar(ctx, 0.4 + i * 0.4, pz0 + 0.2, 1);
    patch(ctx, 0.2, 2.0, 0.42, pz0, COMMON.asphalt);
    // Lawn with trees and hedges along the forecourt.
    tree(ctx, 0.38, 0.42, rand(ctx, 0.5, 0.58));
    tree(ctx, 2.62, 0.42, rand(ctx, 0.5, 0.58));
    tree(ctx, 0.52, 0.78, rand(ctx, 0.36, 0.42));
    hedge(ctx, 0.62, 0.66, 0.95, 0.72);
    hedge(ctx, 2.05, 0.66, 2.38, 0.72);
    bush(ctx, 2.4, 0.8, 0.07);
  });
}

export const CIVIC_POLICE: { police_post: Archetype; police_station: Archetype; police_headquarters: Archetype } = {
  police_post: { name: 'police post', build: policePost },
  police_station: { name: 'police station', build: policeStation },
  police_headquarters: { name: 'police headquarters', build: policeHeadquarters },
};
