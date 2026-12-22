// Lots of growing buildings (P5-02; GAME_DESIGN proto-5 §3, DECISIONS P5-D08). A lot is the footprint a developer
// takes when it builds: a rectangle of free tiles of one zone whose density allows the stage, touching a road with one
// side — the front (`facing`) — and not too steep (AP-43). Nothing is marked when zoning: the size is chosen when the
// building goes up (`zoneStages.lots`, AP-46). A building that grows past what its lot holds moves to a larger lot
// around it, taking empty lots and the buildings of its zone below the new stage (they go free, as SC4 rebuilds).
// Industry touches a road with any side and reaches up to 6 tiles deep; a farm takes 4×4…8×8 of I low density.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { densityOf, RoadType, zoneTypeOf, type Facing, type TileIndex, type TileRect, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { footprintRise, isWaterTile } from '../world/terrain.ts';
import type { World } from '../world/world.ts';
import { displaces } from './developers.ts';
import { densityAllows, lotSizes, slopeStageCap } from './stages.ts';

/** A lot: its rectangle and the side that faces the road (0 north, 1 east, 2 south, 3 west). */
export interface Lot extends TileRect {
  facing: Facing;
}

/** Whether tile `i` may become part of the lot: what stands there now. */
export type LotClear = (i: TileIndex) => boolean;

/** Why a rectangle cannot be a lot of the stage, by the first rule it breaks (`null`: it can). */
export type LotFault = 'zone' | 'density' | 'occupied' | 'too_steep' | 'no_road';

/** Road tiles (any road, the highway too) along the outer side `facing` of `rect`. */
export function roadsAlong(world: World, rect: TileRect, facing: Facing): number {
  const { width, height, road } = world;
  let n = 0;
  const at = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < width && y < height && road[y * width + x] !== RoadType.None) n += 1;
  };
  if (facing === 0 || facing === 2) {
    const y = facing === 0 ? rect.y - 1 : rect.y + rect.h;
    for (let x = rect.x; x < rect.x + rect.w; x++) at(x, y);
  } else {
    const x = facing === 1 ? rect.x + rect.w : rect.x - 1;
    for (let y = rect.y; y < rect.y + rect.h; y++) at(x, y);
  }
  return n;
}

/**
 * The front of `rect` among `sides` (P5-D08): the side with the most road tiles along it, ties in the order north, east,
 * south, west; `null` when none of them touches a road.
 */
export function lotFacing(world: World, rect: TileRect, sides: readonly Facing[] = [0, 1, 2, 3]): Facing | null {
  let best: Facing | null = null;
  let most = 0;
  for (const side of sides) {
    const n = roadsAlong(world, rect, side);
    if (n > most) {
      most = n;
      best = side;
    }
  }
  return best;
}

/**
 * The first rule `rect` breaks as a lot of `zone` at `stage` (`null`: none): every tile of the zone (a farm: I low
 * density) with a density that allows the stage, clear (`clear`: free or taken by what the lot may absorb), and the
 * lot rising at most `terrain.slope.lot` metres with the stage no higher than its slope allows (AP-43). The road is
 * the caller's (`lotFacing`).
 */
export function lotFault(state: GameState, zone: ZoneKey, stage: number, rect: TileRect, clear: LotClear, farm = false): LotFault | null {
  const { world } = state;
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > world.width || rect.y + rect.h > world.height) return 'zone';
  const type = zoneTypeOf(zone);
  let density: LotFault | null = null;
  let occupied: LotFault | null = null;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = y * world.width + x;
      if (world.zone[i] !== type || world.road[i] !== RoadType.None || isWaterTile(state, i)) return 'zone';
      const d = densityOf(world.density[i] ?? 0) ?? 'none';
      if (farm ? d !== 'low' : !densityAllows(zone, d, stage)) density = 'density';
      if (!clear(i)) occupied = 'occupied';
    }
  }
  if (density) return density;
  if (occupied) return occupied;
  return slopeStageCap(zone, footprintRise(world, rect)) < stage ? 'too_steep' : null;
}

/** The sides a lot of `zone` of `w` × `h` may face: R/C the long sides along the road (both for a square), I and farms any. */
function frontSides(zone: ZoneKey, farm: boolean, width: number, depth: number, turned: boolean): readonly Facing[] {
  if (zone === 'I' || farm || width === depth) return [0, 1, 2, 3];
  return turned ? [1, 3] : [0, 2];
}

/**
 * A lot of `zone` at `stage` that holds all of `anchor` (a tile, or the footprint of a growing building): the first
 * lot size of the stage (`zoneStages.lots`, AP-46) with a fitting rectangle, of those the one with the most road along
 * its front, ties by position (row, then column). Sizes are `[width along the road, depth]`; R/C lots face the road
 * with their width, so a turned lot (`depth × width`) faces east or west. `null` when no size fits.
 */
export function findLot(
  state: GameState,
  zone: ZoneKey,
  stage: number,
  anchor: TileRect,
  clear: LotClear,
  farm = false,
  accept: (rect: TileRect) => boolean = () => true,
): Lot | null {
  const { world } = state;
  for (const [width, depth] of lotSizes(zone, stage, farm)) {
    let best: Lot | null = null;
    let most = 0;
    const shapes = width === depth ? [[width, depth, false] as const] : [[width, depth, false] as const, [depth, width, true] as const];
    for (const [w, h, turned] of shapes) {
      if (w < anchor.w || h < anchor.h) continue;
      for (let y = anchor.y + anchor.h - h; y <= anchor.y; y++) {
        for (let x = anchor.x + anchor.w - w; x <= anchor.x; x++) {
          const rect = { x, y, w, h };
          if (lotFault(state, zone, stage, rect, clear, farm) || !accept(rect)) continue;
          const facing = lotFacing(world, rect, frontSides(zone, farm, width, depth, turned));
          if (facing === null) continue;
          const n = roadsAlong(world, rect, facing);
          if (n > most) {
            most = n;
            best = { ...rect, facing };
          }
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/** Whether the footprint `w` × `h` with this front is one of the stage's lot sizes. */
export function isLotSize(zone: ZoneKey, stage: number, b: Pick<Building, 'w' | 'h' | 'facing'>, farm = false): boolean {
  return lotSizes(zone, stage, farm).some(([width, depth]) => {
    const plain = b.w === width && b.h === depth;
    const turned = b.w === depth && b.h === width;
    if (zone === 'I' || farm) return plain || turned;
    return b.facing === 0 || b.facing === 2 ? plain : turned;
  });
}

/** The lot a building moving to `stage` takes and the buildings it absorbs (ids, ascending). */
export interface GrowthLot {
  lot: Lot;
  /** Its own lot is the stage's size: it grows in place. */
  inPlace: boolean;
  /** Other buildings of its zone the lot takes (below `stage`, wholly inside it). */
  absorbed: number[];
}

/**
 * Whether a building of `b`'s type growing to `stage` may take `other`'s lot (P5-D08, research 03 C01 p. 118): a finished
 * building of its zone below `stage` that is abandoned, of its own type, or of a poorer type its type displaces
 * (`developers.displaces`: R§§ takes R§, Co§§§ takes Co§§, Cs§§ and Cs§, IHT takes IM and ID, …). Construction sites
 * are never taken.
 */
export function mayAbsorb(b: Pick<Building, 'kind' | 'developer'>, other: Building, stage: number): boolean {
  if (other.kind !== b.kind || other.state === 'construction' || other.stage >= stage) return false;
  if (other.state === 'abandoned' || other.developer === b.developer) return true;
  return b.developer !== 'none' && other.developer !== 'none' && displaces(b.developer, other.developer);
}

/**
 * Where `b` grows to `stage`: the largest lot of the stage's sizes around it (`findLot`, largest first) made of its own
 * lot, empty lots of its zone and buildings it may absorb lying wholly inside it (`mayAbsorb`, P5-D08: a rebuild takes
 * lower neighbours of its type or of the types it displaces) — in place when that lot is its own; failing that, in place
 * when its lot is one of the stage's sizes and still fits it (density, slope). `null`: no lot.
 */
export function growthLot(state: GameState, b: Building & { kind: ZoneKey }, stage: number): GrowthLot | null {
  const { world } = state;
  const own: LotClear = (i) => world.building[i] === b.id;
  const lower: LotClear = (i) => {
    const id = world.building[i] ?? 0;
    if (id === 0 || id === b.id) return true;
    const other = state.buildingIndex.get(id);
    return other !== undefined && mayAbsorb(b, other, stage);
  };
  // A larger lot takes only buildings lying wholly inside it.
  const whole = (rect: TileRect): boolean => {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const id = world.building[y * world.width + x] ?? 0;
        if (id === 0 || id === b.id) continue;
        const o = state.buildingIndex.get(id);
        if (!o || o.x < rect.x || o.y < rect.y || o.x + o.w > rect.x + rect.w || o.y + o.h > rect.y + rect.h) return false;
      }
    }
    return true;
  };
  const lot = findLot(state, b.kind, stage, b, lower, false, whole);
  if (lot && !(lot.x === b.x && lot.y === b.y && lot.w === b.w && lot.h === b.h)) {
    const absorbed = new Set<number>();
    for (let y = lot.y; y < lot.y + lot.h; y++) {
      for (let x = lot.x; x < lot.x + lot.w; x++) {
        const id = world.building[y * world.width + x] ?? 0;
        if (id !== 0 && id !== b.id) absorbed.add(id);
      }
    }
    return { lot, inPlace: false, absorbed: [...absorbed].sort((p, q) => p - q) };
  }
  if (isLotSize(b.kind, stage, b) && !lotFault(state, b.kind, stage, b, own)) {
    return { lot: { x: b.x, y: b.y, w: b.w, h: b.h, facing: b.facing }, inPlace: true, absorbed: [] };
  }
  return null;
}

/** The lot a new building of `zone` would take on the empty tile `i` (stage 1, a farm on I low density), or `null`. */
export function spawnLot(state: GameState, zone: ZoneKey, i: TileIndex): Lot | null {
  const { world } = state;
  const x = i % world.width;
  const y = (i - x) / world.width;
  const farm = isFarmLot(state, zone, i);
  return findLot(state, zone, 1, { x, y, w: 1, h: 1 }, (j) => world.building[j] === 0, farm);
}

/** Whether a new building on tile `i` of `zone` is a farm: I zoned at low density (GAME_DESIGN proto-5 §2, §3). */
export function isFarmLot(state: GameState, zone: ZoneKey, i: TileIndex): boolean {
  return zone === 'I' && densityOf(state.world.density[i] ?? 0) === 'low';
}

/** The lot depth industry may reach from the road (X22 → 8): every I lot size keeps to it. */
export const INDUSTRY_DEPTH = BALANCE.catalogRanges.lots.industryDepth;
