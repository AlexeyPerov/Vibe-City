// Bridges (P5-01, GAME_DESIGN proto-5 §1): a bridge is no object of its own, just road tiles on water tiles — a
// player's straight run of up to 16 between two land road tiles, or the highway across the river. The renderer finds
// the run by walking along the road's axis to land, lays the deck over the water — straight between the heights of the
// two land ends, never lower than `BRIDGE_CLEARANCE` over the water — and ramps the land end tiles up to it.

import { RoadMask } from '../../core/rules/roads.ts';
import { RoadType } from '../../core/types.ts';
import type { World } from '../../core/world/world.ts';
import type { TerrainSampler } from './height-sampler.ts';

/** Least height of a deck's road surface over the water (world units: 2.4 m). */
export const BRIDGE_CLEARANCE = 0.15;
/** Longest run followed either way (a player bridge is at most 16 tiles; the highway's river is narrower). */
const MAX_RUN = 40;

/** A bridge's run of water tiles along one axis and its deck heights at the two land joints. */
export interface BridgeRun {
  /** The run goes along X (east–west) or along Z. */
  alongX: boolean;
  /** Fixed coordinate across the axis (the row or the column). */
  across: number;
  /** World coordinate of the joint before the first water tile and after the last. */
  from: number;
  to: number;
  /** Deck heights at the two joints (world units). */
  y0: number;
  y1: number;
  /** The least deck height (water plus clearance). */
  floor: number;
}

function inside(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height;
}

function isRoad(world: World, x: number, y: number): boolean {
  return inside(world, x, y) && world.road[y * world.width + x] !== RoadType.None;
}

/** Whether tile (x, y) is a bridge tile: a road on water. */
export function isBridge(world: World, terrain: TerrainSampler, x: number, y: number): boolean {
  return terrain.hasWater && isRoad(world, x, y) && terrain.water[y * world.width + x] === 1;
}

/** Lanes of a highway tile run along X when a highway neighbour lies east or west of it. */
export function highwayAlongX(world: World, x: number, y: number): boolean {
  const { width, height, road } = world;
  const i = y * width + x;
  const highway = (ok: boolean, j: number): boolean => ok && road[j] === RoadType.Highway;
  if (highway(x > 0, i - 1) || highway(x < width - 1, i + 1)) return true;
  if (highway(y > 0, i - width) || highway(y < height - 1, i + width)) return false;
  return ((world.roadMask[i] ?? 0) & (RoadMask.E | RoadMask.W)) !== 0;
}

/** Axis of a bridge tile: the highway's lanes, else the road's links, else the way the water-road continues. */
function bridgeAlongX(world: World, terrain: TerrainSampler, x: number, y: number): boolean {
  const i = y * world.width + x;
  if (world.road[i] === RoadType.Highway) return highwayAlongX(world, x, y);
  const mask = world.roadMask[i] ?? 0;
  const ew = (mask & (RoadMask.E | RoadMask.W)) !== 0;
  const ns = (mask & (RoadMask.N | RoadMask.S)) !== 0;
  if (ew !== ns) return ew;
  return isBridge(world, terrain, x - 1, y) || isBridge(world, terrain, x + 1, y);
}

/** The run of the bridge tile (x, y), or `null` when (x, y) is no bridge tile. */
export function bridgeRun(world: World, terrain: TerrainSampler, x: number, y: number): BridgeRun | null {
  if (!isBridge(world, terrain, x, y)) return null;
  const alongX = bridgeAlongX(world, terrain, x, y);
  const [dx, dy] = alongX ? [1, 0] : [0, 1];
  let a = 0;
  while (a < MAX_RUN && isBridge(world, terrain, x - dx * (a + 1), y - dy * (a + 1))) a++;
  let b = 0;
  while (b < MAX_RUN && isBridge(world, terrain, x + dx * (b + 1), y + dy * (b + 1))) b++;
  const floor = terrain.waterY + BRIDGE_CLEARANCE;
  // A land road tile at an end gives its own height there; anything else leaves the deck at its floor.
  const endHeight = (ex: number, ey: number): number => (isRoad(world, ex, ey) ? Math.max(floor, terrain.centre(ex, ey)) : floor);
  const pos = alongX ? x : y;
  return {
    alongX,
    across: alongX ? y : x,
    from: pos - a,
    to: pos + b + 1,
    y0: endHeight(x - dx * (a + 1), y - dy * (a + 1)),
    y1: endHeight(x + dx * (b + 1), y + dy * (b + 1)),
    floor,
  };
}

/** Deck height of a run at world coordinate `s` along its axis. */
export function deckY(run: BridgeRun, s: number): number {
  const t = Math.min(1, Math.max(0, (s - run.from) / (run.to - run.from)));
  return Math.max(run.floor, run.y0 + (run.y1 - run.y0) * t);
}

/** Deck height of a run at world point (x, z). */
export function deckAt(run: BridgeRun, x: number, z: number): number {
  return deckY(run, run.alongX ? x : z);
}

/** A ramp of a land road tile up to the bridge beside it: the side it rises towards and its rise at that edge. */
export interface Ramp {
  dx: number;
  dy: number;
  rise: number;
}

const SIDES = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/** Ramps of land road tile (x, y) towards bridges on its sides (none on a map without water). */
export function rampsAt(world: World, terrain: TerrainSampler, x: number, y: number): Ramp[] {
  if (!terrain.hasWater || !isRoad(world, x, y) || terrain.water[y * world.width + x] === 1) return [];
  const out: Ramp[] = [];
  for (const [dx, dy] of SIDES) {
    const run = bridgeRun(world, terrain, x + dx, y + dy);
    if (!run || run.alongX !== (dx !== 0)) continue;
    // The joint is the edge shared with the bridge; the ground there lies at the water (a shore edge).
    const jx = dx > 0 ? x + 1 : dx < 0 ? x : x + 0.5;
    const jz = dy > 0 ? y + 1 : dy < 0 ? y : y + 0.5;
    const rise = deckAt(run, jx, jz) - terrain.groundY(jx, jz);
    if (rise > 1e-6) out.push({ dx, dy, rise });
  }
  return out;
}

/** The extra height of the ramps on tile (x, y) at a world point: 0 at the far edge, `rise` at the bridge. */
export function rampLift(ramps: readonly Ramp[], x: number, y: number): ((wx: number, wz: number) => number) | null {
  if (ramps.length === 0) return null;
  return (wx, wz) => {
    let lift = 0;
    for (const { dx, dy, rise } of ramps) {
      const u = wx - x;
      const v = wz - y;
      const f = dx > 0 ? u : dx < 0 ? 1 - u : dy > 0 ? v : 1 - v;
      lift += rise * Math.min(1, Math.max(0, f));
    }
    return lift;
  };
}

/**
 * Height of the road surface (asphalt) at world point (wx, wz) of road tile (x, y): the deck on a bridge, the ground
 * plus its ramps on land.
 */
export function roadSurfaceY(world: World, terrain: TerrainSampler, x: number, y: number, wx: number, wz: number): number {
  const run = bridgeRun(world, terrain, x, y);
  if (run) return deckAt(run, wx, wz);
  const lift = rampLift(rampsAt(world, terrain, x, y), x, y);
  return terrain.groundY(wx, wz) + (lift ? lift(wx, wz) : 0);
}
