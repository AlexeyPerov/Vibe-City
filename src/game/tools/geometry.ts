// Pure gesture geometry of the build tools (GAME_DESIGN §12): L-shaped road paths, drag rectangles,
// footprints. No DOM or Babylon: unit-tested in Vitest.

import type { GameState } from '../../core/state.ts';
import type { TileCoord, TileIndex, TileRect } from '../../core/types.ts';
import { getBuildingAt } from '../../core/world/buildings.ts';

/**
 * L-shaped path of 4-neighbour tiles from `from` to `to`, both included. It runs along the axis with
 * the larger offset first (x on a tie), then turns; `swapAxes` (Shift) flips that order.
 */
export function lPath(from: TileCoord, to: TileCoord, swapAxes = false): TileCoord[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const xFirst = Math.abs(dx) >= Math.abs(dy) !== swapAxes;
  const path: TileCoord[] = [{ x: from.x, y: from.y }];
  let { x, y } = from;
  const walkX = (): void => {
    const step = Math.sign(dx);
    while (x !== to.x) path.push({ x: (x += step), y });
  };
  const walkY = (): void => {
    const step = Math.sign(dy);
    while (y !== to.y) path.push({ x, y: (y += step) });
  };
  if (xFirst) {
    walkX();
    walkY();
  } else {
    walkY();
    walkX();
  }
  return path;
}

/** Rectangle spanned by two corner tiles in any order (a drag in any direction), both included. */
export function rectFromCorners(a: TileCoord, b: TileCoord): TileRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}

/** One-tile rectangle. */
export function tileRect(t: TileCoord): TileRect {
  return { x: t.x, y: t.y, w: 1, h: 1 };
}

/** Bounding rectangle of a non-empty list of tiles. */
export function boundsOf(tiles: readonly TileCoord[]): TileRect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const t of tiles) {
    x0 = Math.min(x0, t.x);
    y0 = Math.min(y0, t.y);
    x1 = Math.max(x1, t.x);
    y1 = Math.max(y1, t.y);
  }
  return tiles.length === 0 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Indices of the in-bounds tiles of `rect`, row by row. */
export function rectTileIndices(width: number, height: number, rect: TileRect): TileIndex[] {
  const tiles: TileIndex[] = [];
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.w);
  const y1 = Math.min(height, rect.y + rect.h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) tiles.push(y * width + x);
  }
  return tiles;
}

/** Indices of the in-bounds tiles of a path, in order, without repeats. */
export function pathTileIndices(width: number, height: number, path: readonly TileCoord[]): TileIndex[] {
  const seen = new Set<TileIndex>();
  for (const { x, y } of path) {
    if (x >= 0 && y >= 0 && x < width && y < height) seen.add(y * width + x);
  }
  return [...seen];
}

/** Footprint of the building on tile `t`, `null` when there is none. */
export function buildingRectAt(state: GameState, t: TileCoord): TileRect | null {
  const b = getBuildingAt(state, t.x, t.y);
  return b ? { x: b.x, y: b.y, w: b.w, h: b.h } : null;
}

export function sameTile(a: TileCoord | null, b: TileCoord | null): boolean {
  return a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y);
}
