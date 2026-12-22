// Derived road layers (GAME_DESIGN §3): connection masks, connectivity with the highway and road
// access. Connectivity and access are recomputed for the whole map: on 128×128 with a dense road
// grid that is ~0.7 ms warm, ~1.5 ms in the Vitest bench (roads.test.ts) — under the 2 ms budget,
// so there is no incremental version (T03).

import { BALANCE } from '../config/balance.ts';
import { RoadType, type TileIndex, type TileRect } from '../types.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { clipRect, type World } from '../world/world.ts';

/** Bits of `roadMask`: which neighbours are roads. North is −Y (Y grows to the south). */
export const RoadMask = { N: 1, E: 2, S: 4, W: 8 } as const;

/** `roadNet` id of the component that contains the highway; other components get ids ≥ 2. */
export const HIGHWAY_NET = 1;

/** The road layer and the map size: enough to tell how a tile links (the road tool's preview passes a copy, P5-04). */
export interface RoadGrid {
  readonly width: number;
  readonly height: number;
  readonly road: ArrayLike<number>;
}

/**
 * Off-map links of tile (x, y): the bits of the sides where it leaves the map (0 inside it or not a road). The highway
 * leaves where it runs into the border (the tile behind it is highway). A road leaves where it runs straight into the
 * border (P5-04, AP-52: a road to the map edge is a connection to SimNation, DECISIONS P5-D10): a road behind it and none
 * beside it along the border — a road along the border does not leave the map at every tile.
 */
export function outwardMask(grid: RoadGrid, x: number, y: number): number {
  const { width, height, road } = grid;
  const type = road[y * width + x] ?? RoadType.None;
  if (type === RoadType.None) return 0;
  const at = (ax: number, ay: number): number => (ax >= 0 && ay >= 0 && ax < width && ay < height ? (road[ay * width + ax] ?? RoadType.None) : RoadType.None);
  // Whether the tile leaves the map one step (dx, dy) out of it.
  const leaves = (dx: number, dy: number): boolean => {
    const behind = at(x - dx, y - dy);
    if (type === RoadType.Highway) return behind === RoadType.Highway;
    return behind !== RoadType.None && at(x + dy, y + dx) === RoadType.None && at(x - dy, y - dx) === RoadType.None;
  };
  let mask = 0;
  if (y === 0 && leaves(0, -1)) mask |= RoadMask.N;
  if (x === width - 1 && leaves(1, 0)) mask |= RoadMask.E;
  if (y === height - 1 && leaves(0, 1)) mask |= RoadMask.S;
  if (x === 0 && leaves(-1, 0)) mask |= RoadMask.W;
  return mask;
}

/**
 * Mask of one tile: its road neighbours inside the map, and where it leaves the map (`outwardMask`) — so the end
 * pieces of the highway and of a road to the edge are straight, not dead ends.
 */
export function roadMaskAt(world: RoadGrid, x: number, y: number): number {
  const { width, height, road } = world;
  const i = y * width + x;
  if ((road[i] ?? RoadType.None) === RoadType.None) return 0;
  const link = (inside: boolean, j: TileIndex): boolean => inside && road[j] !== RoadType.None;
  let mask = outwardMask(world, x, y);
  if (link(y > 0, i - width)) mask |= RoadMask.N;
  if (link(x < width - 1, i + 1)) mask |= RoadMask.E;
  if (link(y < height - 1, i + width)) mask |= RoadMask.S;
  if (link(x > 0, i - 1)) mask |= RoadMask.W;
  return mask;
}

/**
 * Recomputes `roadMask` in `rect` grown by one tile (neighbours of changed roads change too).
 * Returns the tiles whose mask changed, in index order.
 */
export function updateRoadMasks(world: World, rect: TileRect): TileIndex[] {
  const area = clipRect(world, { x: rect.x - 1, y: rect.y - 1, w: rect.w + 2, h: rect.h + 2 });
  const changed: TileIndex[] = [];
  if (!area) return changed;
  for (let y = area.y; y < area.y + area.h; y++) {
    for (let x = area.x; x < area.x + area.w; x++) {
      const i = y * world.width + x;
      const mask = roadMaskAt(world, x, y);
      if (world.roadMask[i] !== mask) {
        world.roadMask[i] = mask;
        changed.push(i);
      }
    }
  }
  return changed;
}

/** Labels road tile `j` with `net` and queues it, unless it is not a road or already labelled. */
function enqueue(world: World, queue: Int32Array, tail: number, j: TileIndex, net: number): number {
  if (world.road[j] === RoadType.None || world.roadNet[j] !== 0) return tail;
  world.roadNet[j] = net;
  queue[tail] = j;
  return tail + 1;
}

/** Flood-fills `net` over road tiles from the seeds already in `queue[0..tail)`. */
function flood(world: World, queue: Int32Array, tail: number, net: number): void {
  const { width } = world;
  const size = world.road.length;
  let head = 0;
  while (head < tail) {
    const i = queue[head++] ?? 0;
    const x = i % width;
    if (i >= width) tail = enqueue(world, queue, tail, i - width, net);
    if (x < width - 1) tail = enqueue(world, queue, tail, i + 1, net);
    if (i + width < size) tail = enqueue(world, queue, tail, i + width, net);
    if (x > 0) tail = enqueue(world, queue, tail, i - 1, net);
  }
}

/**
 * BFS over road tiles → `roadNet`: everything reachable from the highway is `HIGHWAY_NET`; isolated
 * pieces get 2, 3, … in the order of their lowest tile index; non-road tiles are 0.
 */
export function recomputeConnectivity(world: World): void {
  const { road, roadNet } = world;
  roadNet.fill(0);
  const queue = new Int32Array(road.length);
  let tail = 0;
  for (let i = 0; i < road.length; i++) {
    if (road[i] === RoadType.Highway) {
      roadNet[i] = HIGHWAY_NET;
      queue[tail++] = i;
    }
  }
  if (tail > 0) flood(world, queue, tail, HIGHWAY_NET);
  let net = HIGHWAY_NET + 1;
  for (let i = 0; i < road.length; i++) {
    if (road[i] === RoadType.None || roadNet[i] !== 0) continue;
    roadNet[i] = net;
    queue[0] = i;
    flood(world, queue, 1, net);
    net += 1; // At most width·height/2 + 1 components: fits Uint16 for MAX_WORLD_SIDE.
  }
}

/**
 * `access` and `accessNet` from `roadNet`: a tile has access if a road connected to the highway lies
 * within `BALANCE.roads.accessRadius` (Manhattan). `accessNet` is the component of the nearest such
 * road, the lowest tile index winning ties (today it is always `HIGHWAY_NET`).
 */
export function recomputeAccess(world: World): void {
  const { width, height, roadNet, access, accessNet } = world;
  const radius = BALANCE.roads.accessRadius;
  access.fill(0);
  accessNet.fill(0);
  const best = new Uint8Array(roadNet.length).fill(0xff);
  // Roads stamp their diamond in ascending index order; only a strictly closer road overrides.
  for (let j = 0; j < roadNet.length; j++) {
    const net = roadNet[j] ?? 0;
    if (net !== HIGHWAY_NET) continue;
    const jx = j % width;
    const jy = (j - jx) / width;
    const y0 = Math.max(0, jy - radius);
    const y1 = Math.min(height - 1, jy + radius);
    for (let y = y0; y <= y1; y++) {
      const dy = Math.abs(y - jy);
      const span = radius - dy;
      const x0 = Math.max(0, jx - span);
      const x1 = Math.min(width - 1, jx + span);
      for (let x = x0; x <= x1; x++) {
        const i = y * width + x;
        const d = dy + Math.abs(x - jx);
        if (d < (best[i] ?? 0)) {
          best[i] = d;
          access[i] = 1;
          accessNet[i] = net;
        }
      }
    }
  }
}

/** All derived road layers of the whole map (new game, tests). */
export function recomputeRoadNetwork(world: World): void {
  updateRoadMasks(world, { x: 0, y: 0, w: world.width, h: world.height });
  recomputeConnectivity(world);
  recomputeAccess(world);
}

/**
 * After roads changed inside `rect`: updates masks around it, recomputes connectivity and access,
 * and marks what changed — `roads` for masks, `overlays` for `roadNet`/`access`/`accessNet`.
 */
export function refreshRoadNetwork(world: World, rect: TileRect, dirty: DirtySet): void {
  for (const i of updateRoadMasks(world, rect)) markTileDirty(dirty, world, 'roads', i);
  const prevNet = world.roadNet.slice();
  const prevAccess = world.access.slice();
  const prevAccessNet = world.accessNet.slice();
  recomputeConnectivity(world);
  recomputeAccess(world);
  const { roadNet, access, accessNet } = world;
  for (let i = 0; i < roadNet.length; i++) {
    if (roadNet[i] !== prevNet[i] || access[i] !== prevAccess[i] || accessNet[i] !== prevAccessNet[i]) {
      markTileDirty(dirty, world, 'overlays', i);
    }
  }
}
