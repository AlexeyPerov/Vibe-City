// The `density` layer next to `zone` (GAME_DESIGN proto-2 §1): R/C/I tiles always have a density,
// every other tile (no zone, landfill) has `none`. Every write of the zone layer goes through
// `setZone`, so the two layers never disagree. P2-00 only stores the density: limits on stages and
// density commands and prices are P2-01; the stages a density allows are `stages.bands` (P5-02).

import { BALANCE } from '../config/balance.ts';
import {
  DensityCode,
  densityOf,
  isRciZone,
  MAX_ZONE_TYPE,
  ZoneType,
  type Density,
  type TileIndex,
  type ZoneDensity,
} from '../types.ts';
import type { World } from './world.ts';

/** Density of new R/C/I zoning when a command names none (GAME_DESIGN §1: low). */
export const DEFAULT_ZONE_DENSITY: ZoneDensity = BALANCE.density.zoneDefault;

export function densityAt(world: World, i: TileIndex): Density {
  return densityOf(world.density[i] ?? 0) ?? 'none';
}

/**
 * Sets the zone of tile `i` and keeps its density in step: an R/C/I zone gets `density` (default
 * `DEFAULT_ZONE_DENSITY`), any other zone `none`. Returns whether either layer changed; callers mark
 * the tile dirty on the `ground` channel.
 */
export function setZone(world: World, i: TileIndex, zone: ZoneType, density: ZoneDensity = DEFAULT_ZONE_DENSITY): boolean {
  const code = isRciZone(zone) ? DensityCode[density] : DensityCode.none;
  const changed = world.zone[i] !== zone || world.density[i] !== code;
  world.zone[i] = zone;
  world.density[i] = code;
  return changed;
}

/**
 * What is wrong with the zone and density layers, or `null`: values out of range, a density on a tile
 * that is not R/C/I, an R/C/I tile without one. Loaders reject such a world.
 */
export function zoneLayersIssue(world: World): string | null {
  const { zone, density } = world;
  for (let i = 0; i < zone.length; i++) {
    const z = zone[i] ?? 0;
    const d = density[i] ?? 0;
    if (z > MAX_ZONE_TYPE) return `zone: tile ${i} has unknown zone ${z}`;
    if (densityOf(d) === null) return `density: tile ${i} has unknown density ${d}`;
    if (isRciZone(z) !== (d !== DensityCode.none)) {
      return `density: tile ${i} with zone ${z === ZoneType.None ? 'none' : z} has density ${densityOf(d)}`;
    }
  }
  return null;
}
