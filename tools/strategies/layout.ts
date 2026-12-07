// City layout for the autoplayer: a grid of streets around the highway, cut into blocks.
// Local frame: `u` runs along the highway (0..size-1), `v` across it (signed tiles from the highway
// line). Streets cross the highway every PITCH tiles of `u` (one through the map centre) and run
// parallel to it every PITCH tiles of `v`; between them lie blocks of (PITCH − 1)² lots, all within
// the road access radius. Blocks at the map edge may be narrower.

import { BALANCE } from '../../src/core/config/balance.ts';
import type { Command } from '../../src/core/rules/commands.ts';
import { RoadType, type TileCoord, type TileIndex, type TileRect } from '../../src/core/types.ts';
import { isWaterTile, type TerrainView } from '../../src/core/world/terrain.ts';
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

/**
 * The highway is the one full row or column of highway tiles (GAME_DESIGN §2). On a river map (P5-01) it crosses the
 * river on a bridge: those tiles are highway tiles over water, so the row is still full.
 */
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

/** Whether a map has any relief or water (P5-01): on a flat map the planner never fits streets to the terrain. */
export function isRough(t: TerrainView): boolean {
  const { elevation } = t.world;
  const h0 = elevation[0] ?? 0;
  for (let i = 0; i < elevation.length; i++) {
    if ((elevation[i] ?? 0) !== h0) return true;
    if ((elevation[i] ?? 0) < t.map.waterLevel) return true;
  }
  return false;
}

/**
 * Straight street paths fitted to the terrain (P5-01, `buildRoad`'s rules): the pieces of each path that the rules
 * build in full. A land tile is kept only where it climbs at most `terrain.slope.road` metres to every road beside it —
 * the roads there are, the highway and the tiles kept so far — so no street ever meets another over a cliff (the
 * road network joins any two road tiles side by side, so a cliff is kept open with a gap). A run of water is kept as a
 * bridge when land tiles of the path that are kept close it on both ends, it is at most `bridge.maxLength` tiles long
 * and its ends differ by at most the road grade over its span; a path that ends in water is first carried on along its
 * line over the water to the land beyond (a street that runs into a river bridges it), unless `blocked` stops it.
 * Building tiles are left out; pieces of roads only (nothing new) are dropped. The paths are fitted in order, each
 * seeing the tiles kept for the ones before it.
 */
export function fitStreets(t: TerrainView, paths: readonly (readonly TileCoord[])[], blocked: (tile: TileCoord) => boolean = () => false): TileCoord[][] {
  const { world } = t;
  const { width, height, road, building, elevation } = world;
  const climb = BALANCE.terrain.slope.road;
  const maxBridge = BALANCE.terrain.bridge.maxLength;
  const planned = new Set<TileIndex>();
  const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  const index = (c: TileCoord): TileIndex => c.y * width + c.x;
  const wet = (i: TileIndex): boolean => isWaterTile(t, i);
  const isRoad = (i: TileIndex): boolean => road[i] !== RoadType.None || planned.has(i);
  /** A land tile with a road beside it more than the road grade above or below. */
  const steep = (c: TileCoord): boolean => {
    const i = index(c);
    const h = elevation[i] ?? 0;
    for (const [dx, dy] of SIDES) {
      const x = c.x + dx;
      const y = c.y + dy;
      if (!inside(x, y)) continue;
      const j = y * width + x;
      if (isRoad(j) && !wet(j) && Math.abs((elevation[j] ?? 0) - h) > climb) return true;
    }
    return false;
  };
  const out: TileCoord[][] = [];
  for (const source of paths) {
    const path = extendOverWater(t, source.filter((c) => inside(c.x, c.y)), blocked, maxBridge);
    const n = path.length;
    const kept = new Array<boolean>(n).fill(false);
    const fresh = (k: number): boolean => road[index(path[k]!)] === RoadType.None;
    const landOk = (k: number): boolean => {
      const c = path[k]!;
      return !fresh(k) || (building[index(c)] === 0 && !blocked(c) && !steep(c));
    };
    const keep = (k: number): void => {
      kept[k] = true;
      planned.add(index(path[k]!));
    };
    for (let k = 0; k < n; ) {
      if (!wet(index(path[k]!))) {
        if (landOk(k)) keep(k);
        k += 1;
        continue;
      }
      // A run of water [k, end]: roads over it already stay; new tiles only as a whole bridge.
      let end = k;
      while (end + 1 < n && wet(index(path[end + 1]!))) end += 1;
      const before = k - 1;
      const after = end + 1;
      const length = end - k + 1;
      let bridge = false;
      if (before >= 0 && after < n && kept[before] && length <= maxBridge && landOk(after)) {
        const rise = Math.abs((elevation[index(path[after]!)] ?? 0) - (elevation[index(path[before]!)] ?? 0));
        bridge = rise <= climb * (length + 1) && path.slice(k, after).every((c) => building[index(c)] === 0 && !blocked(c));
      }
      for (let r = k; r <= end; r++) if (bridge || !fresh(r)) keep(r);
      k = after;
    }
    let piece: TileCoord[] = [];
    let anyFresh = false;
    const flush = (): void => {
      if (piece.length > 0 && anyFresh) out.push(piece);
      piece = [];
      anyFresh = false;
    };
    for (let k = 0; k < n; k++) {
      if (!kept[k]) {
        flush();
        continue;
      }
      piece.push(path[k]!);
      if (fresh(k)) anyFresh = true;
    }
    flush();
  }
  return out;
}

const SIDES: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/**
 * `path` (straight) carried on past an end that stands in new water, along its line over the water up to the first
 * land tile — when that land is at most `maxBridge` water tiles (the run inside the path included) away, on the map
 * and not `blocked`. Otherwise the path as it is.
 */
function extendOverWater(t: TerrainView, path: readonly TileCoord[], blocked: (tile: TileCoord) => boolean, maxBridge: number): TileCoord[] {
  const { world } = t;
  const n = path.length;
  if (n < 2) return [...path];
  const at = (c: TileCoord): TileIndex => c.y * world.width + c.x;
  const wetNew = (c: TileCoord): boolean => isWaterTile(t, at(c)) && world.road[at(c)] === RoadType.None;
  /** Tiles past `end` (stepping by `dx, dy`) over water to land, or null. */
  const beyond = (end: number, inward: number, dx: number, dy: number): TileCoord[] | null => {
    if (!wetNew(path[end]!)) return null;
    let run = 0;
    for (let k = end; k >= 0 && k < n && isWaterTile(t, at(path[k]!)); k += inward) run += 1;
    const extra: TileCoord[] = [];
    let c = path[end]!;
    for (;;) {
      c = { x: c.x + dx, y: c.y + dy };
      if (c.x < 0 || c.y < 0 || c.x >= world.width || c.y >= world.height || blocked(c)) return null;
      extra.push(c);
      if (!isWaterTile(t, at(c))) return extra;
      run += 1;
      if (run > maxBridge) return null;
    }
  };
  const first = path[0]!;
  const last = path[n - 1]!;
  const dx = Math.sign(last.x - first.x);
  const dy = Math.sign(last.y - first.y);
  const head = beyond(0, 1, -dx, -dy);
  const tail = beyond(n - 1, -1, dx, dy);
  return [...(head ? head.reverse() : []), ...path, ...(tail ?? [])];
}
