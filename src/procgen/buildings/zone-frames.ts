// Residential and commercial buildings on the lots of proto-5 (P5-02): a simple look that fills a lot of any size at any
// stage until the final art (P5-07). The lot is the generator's own frame: `w` tiles along the front (the road, −Z),
// `h` tiles deep. Floors grow with the stage — houses and shop rows at stages 1–3, walk-ups and office blocks at 4,
// mid-rise courtyard and slab blocks at 5–6, towers on podiums at 7–8 — and the variant picks the layout, the setbacks
// and the colours. Windows are bands or plain panes (two triangles each), so a stage-8 tower stays within its budget.
//
// A 1×1 lot of stage 1–3 keeps its proto-2 archetype, a 1×2 or 1×3 house lot draws it on the front tile with a yard
// behind (`zone-lots.ts`), and a stage-7 R or C lot draws a proto-2 2×2 tower on a plaza (`zone-lots.ts`).

import { boxWalls, subWall, wallSize, type Rgb, type Wall } from '../mesh-data.ts';
import { COMMON, PALETTES } from '../palette.ts';
import { C_FLOOR, cblock, type FacadeStyle } from './commercial-block.ts';
import { chance, floorsThatFit, glassFn, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { awning, balcony, car, door, facade, fence, flatRoof, lot, patch, roofClutter, sign, tree, waterTank, antenna, bush } from './parts.ts';
import { house } from './residential.ts';

/** Residential floor height of the lot buildings, world units. */
export const R_LOT_FLOOR = 0.2;

/** Floors of a stage, `[min, max]`, index 0 = stage 1 (clamped to the height limit). */
const R_FLOORS: readonly (readonly [number, number])[] = [[1, 2], [2, 2], [2, 3], [3, 4], [5, 7], [8, 11], [12, 17], [22, 34]];
const C_FLOORS: readonly (readonly [number, number])[] = [[1, 1], [1, 2], [2, 3], [3, 4], [5, 7], [8, 11], [12, 16], [20, 29]];

/** The floors of this stage that fit between `base` and the height limit minus `reserve` (roof, crown). */
function floorsFor(ctx: Ctx, table: readonly (readonly [number, number])[], base: number, fh: number, reserve: number): number {
  const [lo, hi] = table[Math.min(table.length, Math.max(1, ctx.stage)) - 1]!;
  return Math.min(randInt(ctx, lo, hi), floorsThatFit(base, ctx.maxHeight - reserve, fh));
}

/** The part of the lot buildings stand on: a setback from the road at the front, narrower at the sides and back. */
function inner(ctx: Ctx, front: number, side: number, back = side): { x0: number; z0: number; x1: number; z1: number } {
  return { x0: side, z0: front, x1: ctx.w - side, z1: ctx.h - back };
}

/** Number of trees for a patch of `area` tiles: a few, more on a bigger lot, never a forest. */
function treesFor(area: number, max = 8): number {
  return Math.max(1, Math.min(max, Math.round(area * 1.5)));
}

/** Trees scattered over a rectangle (kept inside the lot by `tree`). */
function grove(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, n: number): void {
  if (x1 - x0 < 0.12 || z1 - z0 < 0.12) return;
  for (let i = 0; i < n; i++) tree(ctx, rand(ctx, x0 + 0.06, x1 - 0.06), rand(ctx, z0 + 0.06, z1 - 0.06), rand(ctx, 0.24, 0.34));
}

/** Asphalt with stall lines every 0.15 and at most `cars` cars, stalls along X. */
export function carPark(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, cars: number): void {
  if (x1 - x0 < 0.2 || z1 - z0 < 0.14) return;
  patch(ctx, x0, z0, x1, z1, COMMON.asphalt);
  const stalls = Math.max(1, Math.floor((x1 - x0) / 0.15));
  const step = (x1 - x0) / stalls;
  for (let i = 1; i < stalls; i++) {
    const x = x0 + i * step;
    patch(ctx, x - 0.004, z0 + 0.01, x + 0.004, z0 + Math.min(0.12, (z1 - z0) * 0.6), COMMON.paint, 0.004);
  }
  for (let i = 0; i < Math.min(stalls, cars); i++) {
    const k = randInt(ctx, 0, stalls - 1);
    car(ctx, x0 + (k + 0.5) * step, z0 + 0.065, 'z');
  }
}

interface RBlock {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  floors: number;
  wall: Rgb;
  y0?: number;
  /** Plain panes (per unit of wall) or long bands with piers. */
  windows: 'panes' | 'bands';
  density?: number;
  /** Door on the front wall, measured from x0. */
  doorX?: number;
  /** Colour of the top face; `null` leaves it open for a pitched roof. */
  top?: Rgb | null;
}

/** A residential block: a box with windows on every side and a door. Returns its walls and roof height. */
function rblock(ctx: Ctx, k: RBlock): { walls: [Wall, Wall, Wall, Wall]; top: number } {
  const y0 = k.y0 ?? LOT_TOP;
  const top = y0 + k.floors * R_LOT_FLOOR;
  ctx.b.box(k.x0, y0, k.z0, k.x1, top, k.z1, k.wall, { top: k.top === undefined ? COMMON.concreteDark : k.top });
  const walls = boxWalls(k.x0, y0, k.z0, k.x1, top, k.z1);
  let gap: [number, number] | undefined;
  if (k.doorX !== undefined) gap = door(ctx, walls[0], k.doorX, 0.08, 0.13, ctx.scheme.door);
  walls.forEach((wall, i) => {
    if (k.windows === 'panes') {
      facade(ctx, wall, { floors: k.floors, floorH: R_LOT_FLOOR, density: k.density ?? 5, fillX: 0.5, fillY: 0.5, door: i === 0 ? gap : undefined });
      return;
    }
    const [w] = wallSize(wall);
    const cols = Math.max(1, Math.round(w * 1.6));
    ctx.b.windowGrid(subWall(wall, 0, 0, w, k.floors * R_LOT_FLOOR), {
      cols,
      rows: k.floors,
      marginX: 0.03,
      fillX: 0.86,
      fillY: 0.48,
      glass: glassFn(ctx),
      include: (_, row) => !(i === 0 && row === 0 && gap !== undefined),
    });
  });
  return { walls, top };
}

/** Vertical stacks of balconies on a wall at fractions `us` of its width, from floor 1 up. */
function balconies(ctx: Ctx, wall: Wall, us: readonly number[], floors: number, color: Rgb): void {
  const [w] = wallSize(wall);
  for (let f = 1; f < floors; f++) for (const u of us) balcony(ctx, wall, u * w, f * R_LOT_FLOOR, Math.min(0.13, w * 0.2), 0.05, color);
}

/** Flat roof with plant and, now and then, a water tank or an antenna. */
function roofTop(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, top: number, edge: Rgb): void {
  flatRoof(ctx, x0, z0, x1, z1, top, edge);
  const area = (x1 - x0) * (z1 - z0);
  if (x1 - x0 > 0.3 && z1 - z0 > 0.3) roofClutter(ctx, x0 + 0.05, z0 + 0.05, x1 - 0.05, z1 - 0.05, top, Math.min(5, 1 + Math.round(area * 2)));
}

// ---------------------------------------------------------------------------------------------- residential

/** Stages 1–3 on a wide lot: a villa with a wing, a pool and a hedge, or a row of houses. */
function villa(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, 0.3, 0.16, 0.2);
  const W = x1 - x0;
  const D = z1 - z0;
  const mirror = style(ctx, 2) === 1;
  const mw = Math.min(1.1, W * rand(ctx, 0.5, 0.62));
  const md = Math.min(0.75, D * rand(ctx, 0.45, 0.6));
  const hx0 = mirror ? x1 - mw : x0;
  const floors = ctx.stage >= 3 ? 2 : randInt(ctx, 1, 2);
  const roof = pick(ctx, ['hip', 'gable-x'] as const);
  house(ctx, { x0: hx0, z0, x1: hx0 + mw, z1: z0 + md, floors, roof, roofH: rand(ctx, 0.2, 0.28), doorX: mw * rand(ctx, 0.35, 0.65), chimney: true, density: 5 });
  // The wing (a garage or a sunroom) on the other side.
  const ww = Math.min(W - mw - 0.08, W * rand(ctx, 0.24, 0.32));
  if (ww > 0.15) {
    const wx0 = mirror ? hx0 - 0.04 - ww : hx0 + mw + 0.04;
    house(ctx, { x0: wx0, z0: z0 + 0.06, x1: wx0 + ww, z1: z0 + md * 0.75, floors: 1, roof: 'gable-z', roofH: 0.14, wall: ctx.scheme.wallAlt, density: 4 });
    const cx = wx0 + ww / 2;
    patch(ctx, cx - 0.07, MARGIN, cx + 0.07, z0 + 0.06, COMMON.paving);
    car(ctx, cx, MARGIN + 0.1, 'z');
  }
  // The garden: a pool and trees behind the house.
  const gz0 = z0 + md + 0.12;
  if (z1 - gz0 > 0.45) {
    const pw = Math.min(0.6, W * 0.35);
    const px = rand(ctx, x0 + 0.05, x1 - pw - 0.05);
    const pz = gz0 + 0.06;
    patch(ctx, px - 0.04, pz - 0.04, px + pw + 0.04, pz + 0.3, COMMON.paving);
    patch(ctx, px, pz, px + pw, pz + 0.22, COMMON.water, 0.004);
    grove(ctx, x0, pz + 0.34, x1, z1, treesFor((x1 - x0) * (z1 - pz - 0.34), 5));
  }
  bush(ctx, hx0 - 0.05, z0 + 0.08, 0.05);
  const gate = hx0 + mw / 2;
  fence(ctx, MARGIN + 0.01, MARGIN + 0.01, ctx.w - MARGIN - 0.01, ctx.h - MARGIN - 0.01, 0.05, COMMON.hedge, [gate - 0.06, gate + 0.06]);
}

/** Stages 1–3: a terrace of narrow houses with front gardens, each its own colour. */
function terrace(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.24, 0.32), 0.12, 0.16);
  // At most ten houses: a very long debug lot gets wider ones.
  const n = Math.max(2, Math.min(10, Math.round((x1 - x0) / rand(ctx, 0.36, 0.48))));
  const step = (x1 - x0) / n;
  const depth = Math.min(z1 - z0 - 0.1, rand(ctx, 0.42, 0.58));
  const floors = ctx.stage >= 2 ? 2 : randInt(ctx, 1, 2);
  const roof = style(ctx, 2) === 0 ? 'gable-x' : 'hip';
  for (let i = 0; i < n; i++) {
    const hx = x0 + i * step;
    const wall = pick(ctx, PALETTES.R.walls);
    house(ctx, { x0: hx + 0.01, z0, x1: hx + step - 0.01, z1: z0 + depth, floors, roof, roofH: rand(ctx, 0.14, 0.2), wall, doorX: step / 2, density: 5 });
    patch(ctx, hx + step / 2 - 0.025, MARGIN, hx + step / 2 + 0.025, z0, COMMON.path);
  }
  grove(ctx, x0, z0 + depth + 0.1, x1, z1, treesFor((x1 - x0) * (z1 - z0 - depth) * 0.5, 6));
}

/** Stage 4: one or two walk-up blocks of 3–4 floors along the front, parking and trees behind. */
function walkUps(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.22, 0.32), 0.14);
  const W = x1 - x0;
  const two = W > 1.5 && style(ctx, 2) === 0;
  const d = Math.min(z1 - z0 - 0.05, rand(ctx, 0.55, 0.85));
  const floors = floorsFor(ctx, R_FLOORS, LOT_TOP, R_LOT_FLOOR, 0.3);
  const hip = chance(ctx, 0.5);
  const spans: [number, number][] = two ? [[x0, x0 + W / 2 - 0.1], [x0 + W / 2 + 0.1, x1]] : [[x0, x1]];
  for (const [a, b] of spans) {
    const wall = pick(ctx, PALETTES.R.walls);
    const zz = z0 + (two ? rand(ctx, 0, 0.08) : 0);
    const { walls, top } = rblock(ctx, { x0: a, z0: zz, x1: b, z1: zz + d, floors, wall, windows: 'panes', density: 5, doorX: (b - a) / 2, top: hip ? null : undefined });
    if (hip) ctx.b.hipRoof(a - 0.02, zz - 0.02, b + 0.02, zz + d + 0.02, top, rand(ctx, 0.18, 0.26), ctx.scheme.roof);
    else roofTop(ctx, a, zz, b, zz + d, top, ctx.scheme.trim);
    if (floors >= 3) balconies(ctx, walls[2], [0.25, 0.75], floors, ctx.scheme.trim);
    patch(ctx, a + (b - a) / 2 - 0.03, MARGIN, a + (b - a) / 2 + 0.03, zz, COMMON.path);
  }
  const back = z0 + d + 0.1;
  if (z1 - back > 0.3) {
    const pw = Math.min(W, 1.2);
    carPark(ctx, x0, back, x0 + pw, Math.min(z1, back + 0.3), 4);
    grove(ctx, x0 + pw + 0.05, back, x1, z1, treesFor((x1 - x0 - pw) * (z1 - back), 5));
    grove(ctx, x0, back + 0.4, x0 + pw, z1, treesFor(pw * (z1 - back - 0.4), 3));
  }
}

/** Stage 5: a courtyard block — a bar along the front with wings down the sides — or two parallel bars. */
function courtyardBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.2, 0.28), 0.14);
  const W = x1 - x0;
  const D = z1 - z0;
  const bd = Math.min(D * 0.45, rand(ctx, 0.4, 0.5));
  const floors = floorsFor(ctx, R_FLOORS, LOT_TOP, R_LOT_FLOOR, 0.25);
  const wall = ctx.scheme.wall;
  const front = rblock(ctx, { x0, z0, x1, z1: z0 + bd, floors, wall, windows: 'panes', density: 4.5, doorX: W / 2 });
  roofTop(ctx, x0, z0, x1, z0 + bd, front.top, ctx.scheme.trim);
  balconies(ctx, front.walls[0], W > 1.6 ? [0.2, 0.8] : [0.25, 0.75], floors, ctx.scheme.trim);
  const parallel = style(ctx, 2) === 1 || D < 1.2;
  if (parallel) {
    if (D - bd > 0.75) {
      const bz = z1 - bd;
      const f2 = Math.max(2, floors - randInt(ctx, 0, 2));
      const rear = rblock(ctx, { x0: x0 + 0.1, z0: bz, x1: x1 - 0.1, z1, floors: f2, wall: ctx.scheme.wallAlt, windows: 'panes', density: 4.5 });
      roofTop(ctx, x0 + 0.1, bz, x1 - 0.1, z1, rear.top, ctx.scheme.trim);
      grove(ctx, x0, z0 + bd + 0.05, x1, bz - 0.05, treesFor(W * (bz - z0 - bd) * 0.6, 5));
    } else {
      grove(ctx, x0, z0 + bd + 0.05, x1, z1, treesFor(W * (D - bd) * 0.6, 4));
    }
    return;
  }
  // Wings down both sides, a garden between them.
  const wd = Math.min(bd, W * 0.3);
  const wingFloors = Math.max(3, floors - 1);
  for (const [a, b] of [[x0, x0 + wd], [x1 - wd, x1]] as const) {
    const wing = rblock(ctx, { x0: a, z0: z0 + bd, x1: b, z1, floors: wingFloors, wall, windows: 'panes', density: 4.5 });
    roofTop(ctx, a, z0 + bd, b, z1, wing.top, ctx.scheme.trim);
  }
  patch(ctx, x0 + wd + 0.08, z0 + bd + 0.08, x1 - wd - 0.08, z1 - 0.06, COMMON.lawnDark);
  grove(ctx, x0 + wd, z0 + bd, x1 - wd, z1, treesFor((W - 2 * wd) * (D - bd) * 0.6, 5));
}

/** Stage 6: a slab of 8–11 floors along the front with balconies, a lower wing behind, or two point blocks. */
function slabBlock(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.22, 0.3), 0.16);
  const W = x1 - x0;
  const D = z1 - z0;
  const floors = floorsFor(ctx, R_FLOORS, LOT_TOP, R_LOT_FLOOR, 0.3);
  const rail = pick(ctx, [ctx.scheme.trim, ctx.scheme.accent, COMMON.white]);
  if (style(ctx, 2) === 0 || W < 1.6) {
    const d = Math.min(D * 0.5, rand(ctx, 0.5, 0.65));
    const slab = rblock(ctx, { x0, z0, x1, z1: z0 + d, floors, wall: ctx.scheme.wall, windows: 'panes', density: 4, doorX: W / 2 });
    roofTop(ctx, x0, z0, x1, z0 + d, slab.top, ctx.scheme.trim);
    waterTank(ctx, x0 + W * rand(ctx, 0.2, 0.8), z0 + d / 2, slab.top, 0.06, 0.14);
    balconies(ctx, slab.walls[2], W > 1.6 ? [0.15, 0.5, 0.85] : [0.3, 0.7], floors, rail);
    const back = z0 + d + 0.12;
    if (z1 - back > 0.45) {
      const ww = W * rand(ctx, 0.35, 0.5);
      const wx0 = chance(ctx, 0.5) ? x0 : x1 - ww;
      const wing = rblock(ctx, { x0: wx0, z0: back + 0.1, x1: wx0 + ww, z1, floors: randInt(ctx, 3, 4), wall: ctx.scheme.wallAlt, windows: 'panes', density: 4 });
      roofTop(ctx, wx0, back + 0.1, wx0 + ww, z1, wing.top, ctx.scheme.trim);
      const px0 = wx0 === x0 ? x0 + ww + 0.1 : x0;
      const px1 = wx0 === x0 ? x1 : x1 - ww - 0.1;
      carPark(ctx, px0, back, px1, Math.min(z1, back + 0.3), 5);
      grove(ctx, px0, back + 0.35, px1, z1, treesFor((px1 - px0) * (z1 - back - 0.35), 4));
    }
    return;
  }
  // Two point blocks side by side.
  const s = Math.min(W / 2 - 0.15, D * 0.7, 0.9);
  for (const [cx, dz] of [[x0 + W * 0.25, 0], [x0 + W * 0.75, rand(ctx, 0.1, 0.3)]] as const) {
    const bx0 = cx - s / 2;
    const bz0 = z0 + Math.min(dz, D - s);
    const f = Math.max(5, floors - randInt(ctx, 0, 2));
    const pt = rblock(ctx, { x0: bx0, z0: bz0, x1: bx0 + s, z1: bz0 + s, floors: f, wall: pick(ctx, PALETTES.R.walls), windows: 'panes', density: 4, doorX: s / 2 });
    roofTop(ctx, bx0, bz0, bx0 + s, bz0 + s, pt.top, ctx.scheme.trim);
    for (const wall of pt.walls) balconies(ctx, wall, [0.5], f, rail);
  }
  grove(ctx, x0, z0 + s + 0.3, x1, z1, treesFor(W * (D - s - 0.3) * 0.6, 6));
}

/** A tower of `floors` with banded windows and a set-back crown; returns its top. */
function rtower(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y0: number, floors: number, wall: Rgb, doorX?: number): number {
  const crownFloors = floors > 10 ? randInt(ctx, 2, 3) : 0;
  const shaft = rblock(ctx, { x0, z0, x1, z1, y0, floors: floors - crownFloors, wall, windows: 'bands', ...(doorX === undefined ? {} : { doorX }) });
  let top = shaft.top;
  if (crownFloors > 0) {
    const inset = Math.min((x1 - x0) * 0.12, 0.1);
    const crown = rblock(ctx, { x0: x0 + inset, z0: z0 + inset, x1: x1 - inset, z1: z1 - inset, y0: top, floors: crownFloors, wall: ctx.scheme.wallAlt, windows: 'bands' });
    flatRoof(ctx, x0, z0, x1, z1, top, ctx.scheme.trim);
    top = crown.top;
    roofTop(ctx, x0 + inset, z0 + inset, x1 - inset, z1 - inset, top, ctx.scheme.trim);
  } else {
    roofTop(ctx, x0, z0, x1, z1, top, ctx.scheme.trim);
  }
  return top;
}

/** Stages 7–8: one or two residential towers on a podium of flats and shops, gardens around. */
function towerOnPodium(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.18, 0.26), 0.14);
  const W = x1 - x0;
  const D = z1 - z0;
  const pd = Math.min(D, Math.max(0.5, D * rand(ctx, 0.55, 0.75)));
  const podium = rblock(ctx, { x0, z0, x1, z1: z0 + pd, floors: 2, wall: ctx.scheme.wallAlt, windows: 'panes', density: 5, doorX: W / 2 });
  flatRoof(ctx, x0, z0, x1, z0 + pd, podium.top, ctx.scheme.trim);
  const twin = W >= 2.2 && style(ctx, 2) === 0;
  const floors = floorsFor(ctx, R_FLOORS, podium.top, R_LOT_FLOOR, 0.35);
  const s = Math.min(twin ? W / 2 - 0.25 : W - 0.2, pd - 0.16, 1.5);
  const centres = twin ? [x0 + W * 0.27, x0 + W * 0.73] : [x0 + W * rand(ctx, 0.4, 0.6)];
  centres.forEach((cx, i) => {
    const tx0 = Math.max(x0 + 0.08, Math.min(x1 - 0.08 - s, cx - s / 2));
    const tz0 = z0 + (pd - s) / 2;
    const f = i === 0 ? floors : Math.max(6, floors - randInt(ctx, 2, 6));
    const top = rtower(ctx, tx0, tz0, tx0 + s, tz0 + s, podium.top, f, i === 0 ? ctx.scheme.wall : pick(ctx, PALETTES.R.walls));
    if (ctx.stage >= 8 && i === 0) antenna(ctx, tx0 + s / 2, tz0 + s / 2, top, Math.min(0.3, ctx.maxHeight - top - 0.01));
  });
  if (D - pd > 0.3) grove(ctx, x0, z0 + pd + 0.08, x1, z1, treesFor(W * (D - pd), 6));
  for (const x of [x0 + 0.05, x1 - 0.05]) tree(ctx, x, MARGIN + 0.08, rand(ctx, 0.24, 0.3));
}

// ---------------------------------------------------------------------------------------------- commercial

/** Stages 1–3 on a wide lot: a row of shops with awnings and signs, parking in front or behind. */
function shopRow(ctx: Ctx): void {
  lot(ctx, 'paved');
  const { x0, z0, x1, z1 } = inner(ctx, 0.12, 0.12);
  const W = x1 - x0;
  const D = z1 - z0;
  const back = style(ctx, 2) === 1 && D > 1;
  const d = Math.min(D - (back ? 0.4 : 0.05), rand(ctx, 0.5, 0.75));
  const bz0 = back ? z1 - d : z0 + 0.1;
  const floors = floorsFor(ctx, C_FLOORS, LOT_TOP, C_FLOOR, 0.2);
  const { walls, top } = cblock(ctx, { x0, z0: bz0, x1, z1: bz0 + d, floors, style: 'ribbon', shopfront: true, doorX: W / 2 });
  flatRoof(ctx, x0, bz0, x1, bz0 + d, top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.06, bz0 + 0.06, x1 - 0.06, bz0 + d - 0.06, top, Math.min(5, 1 + Math.round(W)));
  const units = Math.max(1, Math.round(W / rand(ctx, 0.45, 0.6)));
  const step = W / units;
  for (let i = 0; i < units; i++) {
    const a = i * step + 0.03;
    const b = (i + 1) * step - 0.03;
    const color = pick(ctx, PALETTES.C.accents);
    awning(ctx, walls[0], a, b, C_FLOOR * 0.95, 0.07, color, chance(ctx, 0.5) ? COMMON.white : null);
    if (floors > 1 || chance(ctx, 0.6)) sign(ctx, walls[0], (a + b) / 2, C_FLOOR * 1.05, Math.min(0.3, b - a - 0.04), 0.06, pick(ctx, PALETTES.C.accents));
  }
  if (back) carPark(ctx, x0, z0, x1, bz0 - 0.08, Math.round(W * 2));
  else if (z1 - (bz0 + d) > 0.3) carPark(ctx, x0, bz0 + d + 0.08, x1, z1, Math.round(W * 2));
}

/** Stage 4: an office block of 3–4 floors over shops, or an L of two blocks. */
function officeBlock(ctx: Ctx): void {
  lot(ctx, 'paved');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.16, 0.24), 0.12);
  const W = x1 - x0;
  const D = z1 - z0;
  const floors = floorsFor(ctx, C_FLOORS, LOT_TOP, C_FLOOR, 0.25);
  const facadeStyle: FacadeStyle = pick(ctx, ['grid', 'ribbon'] as const);
  const d = Math.min(D - 0.05, rand(ctx, 0.6, 0.9));
  const main = cblock(ctx, { x0, z0, x1, z1: z0 + d, floors, style: facadeStyle, shopfront: true, doorX: W / 2, density: 4.5 });
  flatRoof(ctx, x0, z0, x1, z0 + d, main.top, ctx.scheme.trim);
  roofClutter(ctx, x0 + 0.06, z0 + 0.06, x1 - 0.06, z0 + d - 0.06, main.top, Math.min(5, 1 + Math.round(W)));
  sign(ctx, main.walls[0], W / 2, C_FLOOR * 1.02, Math.min(0.5, W * 0.4), 0.07, ctx.scheme.accent);
  const rest = z1 - (z0 + d);
  if (style(ctx, 2) === 0 && rest > 0.6) {
    // An L: a wing back along one side, parking beside it.
    const ww = Math.min(W * 0.4, 0.8);
    const wx0 = chance(ctx, 0.5) ? x0 : x1 - ww;
    const wing = cblock(ctx, { x0: wx0, z0: z0 + d, x1: wx0 + ww, z1, floors: Math.max(2, floors - 1), style: facadeStyle, density: 4.5 });
    flatRoof(ctx, wx0, z0 + d, wx0 + ww, z1, wing.top, ctx.scheme.trim);
    const px0 = wx0 === x0 ? x0 + ww + 0.08 : x0;
    const px1 = wx0 === x0 ? x1 : x1 - ww - 0.08;
    carPark(ctx, px0, z0 + d + 0.08, px1, z1, 5);
  } else if (rest > 0.3) {
    carPark(ctx, x0, z0 + d + 0.08, x1, z1, 6);
  }
}

/** Stages 5–6: a mid-rise office slab over a glazed podium, banded or curtain-walled. */
function officeSlab(ctx: Ctx): void {
  lot(ctx, 'paved');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.18, 0.26), 0.12);
  const W = x1 - x0;
  const D = z1 - z0;
  const stone = pick(ctx, PALETTES.C.walls);
  const pd = Math.min(D - 0.05, rand(ctx, 0.7, 1.1));
  const podium = cblock(ctx, { x0, z0, x1, z1: z0 + pd, floors: 1, style: 'ribbon', wall: stone, shopfront: true, doorX: W / 2 });
  flatRoof(ctx, x0, z0, x1, z0 + pd, podium.top, ctx.scheme.trim);
  const inset = rand(ctx, 0.08, 0.14);
  const floors = floorsFor(ctx, C_FLOORS, podium.top, C_FLOOR, 0.3) - 1;
  const facadeStyle: FacadeStyle = ctx.stage >= 6 || style(ctx, 2) === 0 ? 'curtain' : 'ribbon';
  const sx0 = x0 + inset;
  const sx1 = x1 - inset;
  const sz0 = z0 + inset;
  const sz1 = z0 + pd - inset;
  const slab = cblock(ctx, { x0: sx0, z0: sz0, x1: sx1, z1: sz1, y0: podium.top, floors: Math.max(2, floors), style: facadeStyle, wall: stone });
  ctx.b.box(sx0 - 0.01, slab.top - 0.04, sz0 - 0.01, sx1 + 0.01, slab.top + 0.03, sz1 + 0.01, ctx.scheme.trim, { top: null });
  roofTop(ctx, sx0, sz0, sx1, sz1, slab.top, ctx.scheme.trim);
  sign(ctx, podium.walls[0], W / 2, C_FLOOR * 0.75, Math.min(0.6, W * 0.4), 0.06, ctx.scheme.accent);
  if (z1 - (z0 + pd) > 0.3) carPark(ctx, x0, z0 + pd + 0.08, x1, z1, 6);
  for (const x of [x0 + 0.06, x1 - 0.06]) tree(ctx, x, MARGIN + 0.07, rand(ctx, 0.24, 0.3));
}

/** Stages 7–8: a curtain-walled tower (or two) stepping back as it rises, on a shop podium; a spire at stage 8. */
function officeTower(ctx: Ctx): void {
  lot(ctx, 'paved');
  const { x0, z0, x1, z1 } = inner(ctx, rand(ctx, 0.16, 0.22), 0.12);
  const W = x1 - x0;
  const D = z1 - z0;
  const stone = pick(ctx, PALETTES.C.walls);
  const pd = Math.min(D, Math.max(0.6, D * rand(ctx, 0.6, 0.8)));
  const podium = cblock(ctx, { x0, z0, x1, z1: z0 + pd, floors: 2, style: 'grid', wall: stone, shopfront: true, doorX: W / 2, density: 4 });
  flatRoof(ctx, x0, z0, x1, z0 + pd, podium.top, ctx.scheme.trim);
  const twin = W >= 2.2 && style(ctx, 2) === 1;
  const total = floorsFor(ctx, C_FLOORS, podium.top, C_FLOOR, ctx.stage >= 8 ? 0.6 : 0.3);
  const s = Math.min(twin ? W / 2 - 0.25 : W - 0.25, pd - 0.2, 1.6);
  const centres = twin ? [x0 + W * 0.28, x0 + W * 0.72] : [x0 + W * rand(ctx, 0.42, 0.58)];
  centres.forEach((cx, i) => {
    let floors = i === 0 ? total : Math.max(6, total - randInt(ctx, 3, 8));
    let size = s;
    let y = podium.top;
    const tz = z0 + pd / 2;
    // Up to three tiers, each narrower than the one below.
    const tiers = floors > 14 ? randInt(ctx, 2, 3) : 1;
    let tx = Math.max(x0 + 0.1 + size / 2, Math.min(x1 - 0.1 - size / 2, cx));
    for (let t = 0; t < tiers; t++) {
      const f = t === tiers - 1 ? floors : Math.max(3, Math.round(floors * rand(ctx, 0.45, 0.6)));
      const block = cblock(ctx, { x0: tx - size / 2, z0: tz - size / 2, x1: tx + size / 2, z1: tz + size / 2, y0: y, floors: f, style: 'curtain', wall: stone });
      ctx.b.box(tx - size / 2 - 0.01, block.top - 0.03, tz - size / 2 - 0.01, tx + size / 2 + 0.01, block.top + 0.02, tz + size / 2 + 0.01, ctx.scheme.trim, { top: null });
      flatRoof(ctx, tx - size / 2, tz - size / 2, tx + size / 2, tz + size / 2, block.top, ctx.scheme.trim);
      y = block.top;
      floors -= f;
      size *= rand(ctx, 0.72, 0.82);
      tx = Math.max(x0 + 0.1 + size / 2, Math.min(x1 - 0.1 - size / 2, tx));
      if (floors <= 0) break;
    }
    if (i === 0 && ctx.stage >= 8) {
      const spire = Math.min(rand(ctx, 0.3, 0.55), ctx.maxHeight - y - 0.01);
      ctx.b.cylinder(tx, tz, size * 0.12, y, y + spire * 0.3, 6, COMMON.metal, { topRadius: size * 0.06 });
      antenna(ctx, tx, tz, y + spire * 0.3, spire * 0.7);
    } else {
      roofClutter(ctx, tx - size * 0.35, tz - size * 0.35, tx + size * 0.35, tz + size * 0.35, y, 2);
    }
  });
  if (D - pd > 0.3) carPark(ctx, x0, z0 + pd + 0.08, x1, z1, 8);
  for (const x of [x0 + 0.06, x1 - 0.06]) tree(ctx, x, MARGIN + 0.07, rand(ctx, 0.24, 0.3));
}

/** Residential lot archetypes by stage band: 1–3, 4, 5, 6, 7–8. */
export const R_LOTS: readonly (readonly Archetype[])[] = [
  [{ name: 'villa', build: villa }, { name: 'terrace houses', build: terrace }],
  [{ name: 'walk-up flats', build: walkUps }],
  [{ name: 'courtyard block', build: courtyardBlock }],
  [{ name: 'slab block', build: slabBlock }],
  [{ name: 'residential tower', build: towerOnPodium }],
];

/** Commercial lot archetypes by stage band: 1–3, 4, 5, 6, 7–8. */
export const C_LOTS: readonly (readonly Archetype[])[] = [
  [{ name: 'shop row', build: shopRow }],
  [{ name: 'office block', build: officeBlock }],
  [{ name: 'office slab', build: officeSlab }],
  [{ name: 'office slab', build: officeSlab }],
  [{ name: 'office tower', build: officeTower }],
];

/** Band of `R_LOTS` / `C_LOTS` a stage draws from. */
export function lotBand(stage: number): number {
  return stage <= 3 ? 0 : stage >= 7 ? 4 : stage - 3;
}
