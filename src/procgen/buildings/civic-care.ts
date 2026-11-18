// Health buildings of proto-3 (specs/proto-3/art/schools-health-parks.png). The clinic (2×2): a
// compact three-storey white block with banded blue glass, a slab carrying the cross, a glazed
// entrance under a blue canopy, an ambulance bay and a small car park. The medical center (3×3): the
// proto-2 hospital grown into an eight-storey tower with two wings, a helipad or a plant room on the
// roof, a tall cross slab, a covered ambulance bay with two ambulances and a car park behind.

import { boxWalls, type Rgb } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { crossEmblem, crossing, flagPole, hedge, mirrored, plate } from './civic-parts.ts';
import { bush, car, door, facade, flatRoof, lot, patch, roofClutter, tree } from './parts.ts';

const HOSPITAL_WHITE = hex(0xeceae4);
const HOSPITAL_GLASS = hex(0x5d9cc4);
const CANOPY_BLUE = hex(0x3f78b8);

/** Helipad: a dark square with a white H. */
function helipad(ctx: Ctx, x: number, z: number, r: number, y: number): void {
  ctx.b.box(x - r, y, z - r, x + r, y + 0.012, z + r, hex(0x4f5459), { top: hex(0x5a6066) });
  const t = r * 0.12;
  const yy = y + 0.013;
  const bar = (x0: number, z0: number, x1: number, z1: number): void => {
    ctx.b.rect({ o: [x0, yy, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, COMMON.white);
  };
  bar(x - r * 0.4, z - r * 0.45, x - r * 0.4 + t, z + r * 0.45);
  bar(x + r * 0.4 - t, z - r * 0.45, x + r * 0.4, z + r * 0.45);
  bar(x - r * 0.4, z - t / 2, x + r * 0.4, z + t / 2);
}

/** Ambulance: a white van with a red stripe; faces +X turned by `turns`. */
function ambulance(ctx: Ctx, x: number, z: number, turns: number): void {
  if (ctx.abandoned) return;
  ctx.b.group(() => {
    ctx.b.translate(x, LOT_TOP, z).rotateY(turns);
    ctx.b.box(-0.07, 0.008, -0.03, 0.05, 0.075, 0.03, COMMON.white);
    ctx.b.box(0.05, 0.008, -0.028, 0.08, 0.055, 0.028, COMMON.white, { top: COMMON.frameDark });
    ctx.b.box(-0.071, 0.035, -0.031, 0.051, 0.047, 0.031, hex(0xd8343c), { top: null });
  });
}

/** A block of `floors` storeys with banded blue windows on every side; returns its roof height. */
function block(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, floors: number, floorH: number, wall: Rgb): number {
  const top = LOT_TOP + floors * floorH;
  ctx.b.box(x0, LOT_TOP, z0, x1, top, z1, wall, { top: null });
  boxWalls(x0, LOT_TOP, z0, x1, top, z1).forEach((w) => facade(ctx, w, { floors, floorH, density: 7, fillX: 0.7, fillY: 0.5, glass: HOSPITAL_GLASS }));
  flatRoof(ctx, x0, z0, x1, z1, top, shade(wall, 0.92));
  return top;
}

/** A slab carrying the cross in front of a block, from the ground to `top` plus a little. */
function crossSlab(ctx: Ctx, x0: number, x1: number, z0: number, z1: number, top: number, size: number, cross: Rgb): void {
  const wall = HOSPITAL_WHITE;
  ctx.b.box(x0, LOT_TOP, z0, x1, top + 0.1, z1, wall, { top: shade(wall, 0.9) });
  const slab = boxWalls(x0, LOT_TOP, z0, x1, top + 0.1, z1)[0];
  plate(ctx, slab, (x1 - x0) / 2, top - LOT_TOP + 0.08 - size, size, COMMON.white, crossEmblem(ctx, cross));
}

/** Glass entrance hall with a canopy on four columns reaching `cz0` towards the front. */
function entranceHall(ctx: Ctx, x0: number, x1: number, z0: number, z1: number, cz0: number): void {
  const wall = HOSPITAL_WHITE;
  ctx.b.box(x0, LOT_TOP, z0, x1, LOT_TOP + 0.22, z1, shade(wall, 0.95), { top: shade(wall, 0.88) });
  const hall = boxWalls(x0, LOT_TOP, z0, x1, LOT_TOP + 0.22, z1)[0];
  ctx.b.rect({ o: [x0 + 0.03, LOT_TOP + 0.01, z0 - 0.008], u: [x1 - x0 - 0.06, 0, 0], v: [0, 0.17, 0] }, HOSPITAL_GLASS);
  door(ctx, hall, (x1 - x0) / 2, 0.12, 0.16, shade(HOSPITAL_GLASS, 0.8));
  ctx.b.box(x0 - 0.06, LOT_TOP + 0.2, cz0, x1 + 0.06, LOT_TOP + 0.225, z0, CANOPY_BLUE);
  for (const x of [x0 - 0.04, x1 + 0.024]) ctx.b.box(x, LOT_TOP, cz0 + 0.02, x + 0.016, LOT_TOP + 0.2, cz0 + 0.036, COMMON.white);
}

function clinic(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const wall = HOSPITAL_WHITE;
  const floorH = 0.24;
  const cross = style(ctx, 4) >= 2 ? hex(0x2f6db5) : hex(0xd8343c);
  mirrored(ctx, style(ctx, 2) === 1, () => {
    // Driveway along the front, the car park at the front left.
    patch(ctx, 0.66, MARGIN, 2 - MARGIN, 0.36, COMMON.asphalt);
    crossing(ctx, 0.9, 0.1, 0.3, 4);
    patch(ctx, 0.12, MARGIN, 0.6, 0.62, COMMON.asphalt);
    for (const x of [0.2, 0.36, 0.52]) patch(ctx, x - 0.004, 0.08, x + 0.004, 0.3, COMMON.paint, 0.004);
    for (const x of [0.28, 0.44]) if (chance(ctx, 0.6)) car(ctx, x, 0.2, 'z');
    // Main block, a lower wing at the back, the cross slab at the front corner.
    const top = block(ctx, 0.66, 0.78, 1.62, 1.6, 3, floorH, wall);
    block(ctx, 0.2, 0.94, 0.66, 1.66, 2, floorH, shade(wall, 0.97));
    roofClutter(ctx, 0.75, 1.0, 1.5, 1.5, top, 3);
    crossSlab(ctx, 0.66, 0.84, 0.7, 0.78, top, 0.15, cross);
    entranceHall(ctx, 0.9, 1.4, 0.58, 0.78, 0.4);
    // Ambulance bay at the side.
    ctx.b.box(1.62, LOT_TOP + 0.2, 0.42, 1.92, LOT_TOP + 0.22, 1.0, shade(wall, 0.9));
    for (const z of [0.44, 0.96]) ctx.b.box(1.89, LOT_TOP, z, 1.906, LOT_TOP + 0.2, z + 0.016, COMMON.white);
    ambulance(ctx, 1.77, 0.7, 1);
    // Green behind and beside the entrance.
    tree(ctx, 0.34, 1.82, rand(ctx, 0.38, 0.44));
    tree(ctx, 1.7, 1.78, rand(ctx, 0.36, 0.42));
    bush(ctx, 0.3, 0.8, 0.06);
    bush(ctx, 1.1, 1.8, 0.06);
    hedge(ctx, 0.12, 0.66, 0.6, 0.72);
    flagPole(ctx, 1.52, 0.48, 0.36, cross);
  });
}

function medicalCenter(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const wall = HOSPITAL_WHITE;
  const floorH = 0.24;
  const s = ctx.w;
  const cross = style(ctx, 2) === 0 ? hex(0xd8343c) : hex(0x2f6db5);
  mirrored(ctx, style(ctx, 4) >= 2, () => {
    // Driveway and the crossing in front of the entrance.
    patch(ctx, 0.86, MARGIN, s - MARGIN, 0.5, COMMON.asphalt);
    crossing(ctx, 1.28, 0.14, 0.44, 6);
    // Wings and the tower; the cross slab in front of the tower.
    const left = block(ctx, 0.2, 1.0, 0.98, 2.26, 3, floorH, shade(wall, 0.97));
    const right = block(ctx, 2.02, 1.36, 2.8, 2.6, 4, floorH, shade(wall, 0.98));
    const top = block(ctx, 0.98, 1.1, 2.02, 2.34, 8, floorH, wall);
    roofClutter(ctx, 0.28, 1.1, 0.9, 2.1, left, 3);
    roofClutter(ctx, 2.1, 1.5, 2.7, 2.5, right, 3);
    if (chance(ctx, 0.6)) helipad(ctx, 1.5, 1.72, 0.32, top);
    else {
      ctx.b.box(1.2, top, 1.4, 1.8, top + 0.16, 2.0, shade(wall, 0.85), { top: COMMON.concreteDark });
      roofClutter(ctx, 1.05, 1.15, 1.95, 2.3, top, 4);
    }
    crossSlab(ctx, 1.34, 1.66, 1.02, 1.1, top, 0.24, cross);
    entranceHall(ctx, 1.04, 1.96, 0.82, 1.1, 0.5);
    // Covered ambulance bay at the right front with two ambulances.
    ctx.b.box(2.08, LOT_TOP + 0.22, 0.56, s - MARGIN - 0.04, LOT_TOP + 0.245, 1.3, shade(wall, 0.9));
    for (const z of [0.58, 1.26]) ctx.b.box(s - MARGIN - 0.08, LOT_TOP, z, s - MARGIN - 0.06, LOT_TOP + 0.22, z + 0.02, COMMON.white);
    patch(ctx, 2.08, 0.5, s - MARGIN, 1.32, COMMON.asphalt);
    ambulance(ctx, 2.36, 0.92, 1);
    if (chance(ctx, 0.7)) ambulance(ctx, 2.6, 0.92, 1);
    // Car park at the back, green at the left front.
    patch(ctx, 0.2, 2.42, 1.94, s - MARGIN - 0.06, COMMON.asphalt);
    for (let i = 0; i < 8; i++) {
      const x = 0.3 + i * 0.2;
      patch(ctx, x - 0.004, 2.46, x + 0.004, 2.66, COMMON.paint, 0.004);
      if (i < 7 && chance(ctx, 0.55)) car(ctx, x + 0.1, 2.58, 'z');
    }
    tree(ctx, 0.36, 0.42, rand(ctx, 0.46, 0.54));
    tree(ctx, 0.62, 0.78, rand(ctx, 0.38, 0.44));
    tree(ctx, 2.7, 2.78, rand(ctx, 0.4, 0.48));
    bush(ctx, 0.2, 0.88, 0.07);
    hedge(ctx, 0.16, 0.92, 0.82, 0.98);
    flagPole(ctx, 0.78, 0.18, 0.46, cross);
  });
}

export const CIVIC_HEALTH: { clinic: Archetype; medical_center: Archetype } = {
  clinic: { name: 'clinic', build: clinic },
  medical_center: { name: 'medical center', build: medicalCenter },
};
