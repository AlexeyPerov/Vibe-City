// Commercial building block: shopfronts, window grids, ribbon glazing or curtain walls.

import { boxWalls, subWall, wallSize, type Rgb, type Wall } from '../mesh-data.ts';
import { COMMON, mix, shade } from '../palette.ts';
import { glassFn, LOT_TOP, type Ctx } from './context.ts';
import { door, facade } from './parts.ts';

/** Commercial floor height, world units. */
export const C_FLOOR = 0.22;

export type FacadeStyle = 'grid' | 'ribbon' | 'curtain';

export interface CBlock {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  floors: number;
  style: FacadeStyle;
  wall?: Rgb;
  glass?: Rgb;
  y0?: number;
  floorH?: number;
  /** Big shop windows on the ground floor of the front wall. */
  shopfront?: boolean;
  doorX?: number;
  density?: number;
}

/** Glass box with spandrel bands at every floor and thin mullions. */
export function curtainWall(ctx: Ctx, wall: Wall, floors: number, floorH: number, glass: Rgb, mullion: Rgb, step = 0.1): void {
  const [w] = wallSize(wall);
  const band = shade(glass, 0.72);
  for (let f = 0; f < floors; f++) ctx.b.rect(subWall(wall, 0, f * floorH, w, f * floorH + floorH * 0.22, 0.004), band);
  const n = Math.max(1, Math.round(w / step));
  for (let i = 1; i < n; i++) {
    const x = (w * i) / n;
    ctx.b.rect(subWall(wall, x - 0.004, 0, x + 0.004, floors * floorH, 0.006), mullion);
  }
}

export function cblock(ctx: Ctx, k: CBlock): { walls: [Wall, Wall, Wall, Wall]; top: number } {
  const fh = k.floorH ?? C_FLOOR;
  const y0 = k.y0 ?? LOT_TOP;
  const top = y0 + k.floors * fh;
  const wallColor = k.wall ?? ctx.scheme.wall;
  const glass = k.glass ?? ctx.scheme.glass;
  const body = k.style === 'curtain' ? (ctx.abandoned ? COMMON.boarded[1] : glass) : wallColor;
  ctx.b.box(k.x0, y0, k.z0, k.x1, top, k.z1, body, { top: COMMON.concreteDark });
  const walls = boxWalls(k.x0, y0, k.z0, k.x1, top, k.z1);
  // A door always sits in a glazed ground floor (shopfront or lobby).
  const shopRows = k.shopfront || k.doorX !== undefined ? 1 : 0;
  walls.forEach((wall, i) => {
    const [w] = wallSize(wall);
    if (shopRows && i === 0) {
      const ground = subWall(wall, 0, 0, w, fh);
      const cols = Math.max(1, Math.round(w * 4.5));
      // A curtain-walled block gets a stone base behind its shop windows.
      if (k.style === 'curtain') ctx.b.rect(subWall(wall, 0, 0, w, fh, 0.002), wallColor);
      ctx.b.windowGrid(ground, {
        cols,
        rows: 1,
        marginX: 0.02,
        marginBottom: fh * 0.08,
        fillX: 0.88,
        fillY: 0.8,
        glass: glassFn(ctx, mix(glass, COMMON.white, 0.15)),
        frame: COMMON.frameDark,
        frameWidth: 0.01,
        include: (col) => k.doorX === undefined || Math.abs(0.02 + (col + 0.5) * ((w - 0.04) / cols) - k.doorX) > 0.06,
      });
    }
    const rows = k.floors - (i === 0 ? shopRows : 0);
    const from = (i === 0 ? shopRows : 0) * fh;
    if (rows <= 0) return;
    const upper = subWall(wall, 0, from, w, from + rows * fh);
    if (k.style === 'curtain') {
      curtainWall(ctx, upper, rows, fh, glass, COMMON.frameLight);
    } else if (k.style === 'ribbon') {
      ctx.b.windowGrid(upper, { cols: 1, rows, marginX: 0.025, fillX: 1, fillY: 0.46, glass: glassFn(ctx, glass) });
    } else {
      facade(ctx, upper, { floors: rows, floorH: fh, density: k.density ?? 7, fillX: 0.55, fillY: 0.52, frame: ctx.scheme.trim, glass });
    }
  });
  if (k.doorX !== undefined) door(ctx, walls[0], k.doorX, 0.08, fh * 0.72, COMMON.frameDark, COMMON.frameDark);
  return { walls, top };
}
