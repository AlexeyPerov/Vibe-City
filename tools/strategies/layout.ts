// City layout for the autoplayer: a grid of streets around the highway, cut into blocks.
// Local frame: `u` runs along the highway (0..size-1), `v` across it (signed tiles from the highway
// line). Streets cross the highway every PITCH tiles of `u` (one through the map centre) and run
// parallel to it every PITCH tiles of `v`; between them lie blocks of (PITCH − 1)² lots, all within
// the road access radius. Blocks at the map edge may be narrower.

import type { Command } from '../../src/core/rules/commands.ts';
import { RoadType, type TileCoord, type TileRect } from '../../src/core/types.ts';
import type { World } from '../../src/core/world/world.ts';

export interface HighwayLine {
  axis: 'horizontal' | 'vertical';
  /** Row (horizontal) or column (vertical) of the highway. */
  offset: number;
}

/** Street spacing: blocks are PITCH − 1 lots deep, every lot within 3 tiles of a street. */
export const PITCH = 7;
/** Narrower edge blocks are skipped. */
const MIN_BLOCK_SIDE = 2;

/** The highway is the one full row or column of highway tiles (GAME_DESIGN §2). */
export function findHighway(world: World): HighwayLine {
  const { width, height, road } = world;
  for (let y = 0; y < height; y++) {
    let full = true;
    for (let x = 0; x < width && full; x++) full = road[y * width + x] === RoadType.Highway;
    if (full) return { axis: 'horizontal', offset: y };
  }
  for (let x = 0; x < width; x++) {
    let full = true;
    for (let y = 0; y < height && full; y++) full = road[y * width + x] === RoadType.Highway;
    if (full) return { axis: 'vertical', offset: x };
  }
  throw new Error('findHighway: no full row or column of highway tiles');
}

export interface Block {
  /** Index in `Layout.blocks`. */
  id: number;
  /** Along the highway: block k lies between the cross streets at centre + PITCH·k and centre + PITCH·(k + 1). */
  k: number;
  /** Across: ring 1 touches the highway, ring m lies between the parallel streets PITCH·(m − 1) and PITCH·m. */
  ring: number;
  side: 1 | -1;
  /** Lots of the block in tile coordinates. */
  rect: TileRect;
  /** Distance from the centre in blocks along the highway: 0 for the two blocks at the centre street. */
  along: number;
}

export interface Layout {
  readonly size: number;
  readonly highway: HighwayLine;
  /** `u` of the cross street through the map centre. */
  readonly centre: number;
  readonly blocks: readonly Block[];
}

function tileAt(h: HighwayLine, u: number, v: number): TileCoord {
  return h.axis === 'horizontal' ? { x: u, y: h.offset + v } : { x: h.offset + v, y: u };
}

/** Tile rectangle of the local box u ∈ [u0, u1], v ∈ [v0, v1] (inclusive, any order of v). */
function rectOf(h: HighwayLine, u0: number, u1: number, v0: number, v1: number): TileRect {
  const a = tileAt(h, u0, Math.min(v0, v1));
  const b = tileAt(h, u1, Math.max(v0, v1));
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x) + 1, h: Math.abs(b.y - a.y) + 1 };
}

/** How far the map reaches from the highway on a side (tiles). */
function sideDepth(size: number, h: HighwayLine, side: 1 | -1): number {
  return side === 1 ? size - 1 - h.offset : h.offset;
}

export function createLayout(world: World): Layout {
  const size = world.width;
  const highway = findHighway(world);
  const centre = Math.floor(size / 2);
  const blocks: Block[] = [];
  const kMin = -Math.ceil(centre / PITCH);
  const kMax = Math.ceil((size - centre) / PITCH);
  for (const side of [1, -1] as const) {
    const depth = sideDepth(size, highway, side);
    for (let ring = 1; PITCH * (ring - 1) + 1 <= depth; ring++) {
      const v0 = PITCH * (ring - 1) + 1;
      const v1 = Math.min(PITCH * ring - 1, depth);
      if (v1 - v0 + 1 < MIN_BLOCK_SIDE) continue;
      for (let k = kMin; k <= kMax; k++) {
        const u0 = Math.max(0, centre + PITCH * k + 1);
        const u1 = Math.min(size - 1, centre + PITCH * (k + 1) - 1);
        if (u1 - u0 + 1 < MIN_BLOCK_SIDE) continue;
        blocks.push({
          id: blocks.length,
          k,
          ring,
          side,
          rect: rectOf(highway, u0, u1, side * v0, side * v1),
          along: k >= 0 ? k : -k - 1,
        });
      }
    }
  }
  return { size, highway, centre, blocks };
}

/** A straight road between two tiles of the local frame (clipped to the map by the command itself). */
function street(layout: Layout, u0: number, v0: number, u1: number, v1: number): Command {
  const path: TileCoord[] = [];
  const n = Math.max(Math.abs(u1 - u0), Math.abs(v1 - v0));
  for (let s = 0; s <= n; s++) {
    const u = u0 + Math.sign(u1 - u0) * s;
    const v = v0 + Math.sign(v1 - v0) * s;
    if (u >= 0 && u < layout.size) path.push(tileAt(layout.highway, u, v));
  }
  return { type: 'buildRoad', path };
}

/**
 * Streets around a block: its two cross streets and its two parallel streets (the highway for ring 1).
 * `connected`: the cross streets run all the way from the highway, so the block is reachable even
 * where inner blocks are not built; otherwise they start at the block's inner street and never touch
 * the highway (an isolated district).
 */
export function blockStreets(layout: Layout, block: Block, connected = true): Command[] {
  const { centre, size, highway } = layout;
  const depth = sideDepth(size, highway, block.side);
  const s = block.side;
  const vIn = PITCH * (block.ring - 1);
  const vOut = Math.min(PITCH * block.ring, depth);
  const uA = centre + PITCH * block.k;
  const uB = uA + PITCH;
  const out: Command[] = [];
  const crossFrom = connected ? 0 : vIn;
  for (const u of [uA, uB]) {
    if (u >= 0 && u < size) out.push(street(layout, u, s * crossFrom, u, s * vOut));
  }
  if (vIn > 0) out.push(street(layout, uA, s * vIn, uB, s * vIn));
  if (PITCH * block.ring <= depth) out.push(street(layout, uA, s * vOut, uB, s * vOut));
  return out.filter((cmd) => cmd.type === 'buildRoad' && cmd.path.length > 0);
}

/**
 * The pipe that waters a block (P4-08): a pipe waters 6 tiles around (BALANCE §15 P), a block is PITCH − 1 = 6 lots
 * deep, so one pipe under every second parallel street waters both blocks beside it — the street at PITCH · r for an
 * odd ring r, PITCH · (r − 1) for an even one (ring 1's pipe runs at PITCH, not under the highway). An odd outer ring
 * without its outer street (the map edge) takes its inner one. From the block's cross street to the other, inclusive.
 */
export function waterStreet(layout: Layout, block: Block): TileCoord[] {
  const depth = sideDepth(layout.size, layout.highway, block.side);
  const r = block.ring;
  let v = r % 2 === 1 ? PITCH * r : PITCH * (r - 1);
  if (v > depth) v = PITCH * (r - 1);
  const uA = layout.centre + PITCH * block.k;
  const path: TileCoord[] = [];
  for (let u = Math.max(0, uA); u <= Math.min(layout.size - 1, uA + PITCH); u++) path.push(tileAt(layout.highway, u, block.side * v));
  return path;
}

/**
 * Blocks that share a street with `block` on its side of the highway (along and across it); with
 * `diagonal`, the corner neighbours too (the 3×3 of blocks around it).
 */
export function neighbours(layout: Layout, block: Block, diagonal = false): Block[] {
  return layout.blocks.filter((b) => {
    if (b.side !== block.side || b.id === block.id) return false;
    const dk = Math.abs(b.k - block.k);
    const dr = Math.abs(b.ring - block.ring);
    return diagonal ? dk <= 1 && dr <= 1 : dk + dr === 1;
  });
}

/** Lots of a rectangle, row by row. */
export function rectTiles(rect: TileRect): TileCoord[] {
  const out: TileCoord[] = [];
  for (let y = rect.y; y < rect.y + rect.h; y++) for (let x = rect.x; x < rect.x + rect.w; x++) out.push({ x, y });
  return out;
}
