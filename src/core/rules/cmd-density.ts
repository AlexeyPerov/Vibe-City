// setZoneDensity over a rectangle (GAME_DESIGN proto-2 §1): the density of R/C/I tiles that are
// already zoned, with or without a building. Buildings are kept as they are: one above the new limit
// keeps its stage, residents and everything it holds, it only cannot grow further (growth-rules.ts,
// `densityBlock`); after its decline or demolition the lot grows by the new limit. A building larger
// than one tile changes only as a whole: the tiles of a footprint the rect covers only in part are
// skipped with `partial_footprint`, the area is never widened silently.

import { BALANCE } from '../config/balance.ts';
import { DensityCode, isRciZone, isZoneDensity, RoadType, ZoneType, type TileIndex, type TileRect, type ZoneDensity } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { slopeOf, zoneSlopeFactor, type TerrainView } from '../world/terrain.ts';
import { forEachInRect, type World } from '../world/world.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import { rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/**
 * Price of tiles that really change zone or density (`zone`, `setZoneDensity`): the target density's
 * price per tile (10 / 20 / 50, GAME_DESIGN proto-3 §1), times the slope factor of each tile — ×(1 + slope / 8),
 * at most ×2 (proto-5 §1, AP-43) — rounded once for the whole command; nothing for a repeat, no refunds. Preview,
 * charge and undo refund are this one function: the first two are the command's validation (apply.ts).
 */
export function zoneChangeCost(t: TerrainView, density: ZoneDensity, tiles: readonly TileIndex[]): number {
  const base = BALANCE.money.zoneCost[density];
  let sum = 0;
  for (const i of tiles) sum += base * zoneSlopeFactor(slopeOf(t, i));
  return Math.round(sum);
}

/** `invalid_value` text when `value` is not a density a zone can have. */
export const DENSITY_DETAIL = 'density must be low, medium or high';

function contains(rect: TileRect, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  return b.x >= rect.x && b.y >= rect.y && b.x + b.w <= rect.x + rect.w && b.y + b.h <= rect.y + rect.h;
}

/** Whether every tile of the footprint already has density `code`. */
function footprintHas(world: World, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>, code: number): boolean {
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) if (world.density[y * world.width + x] !== code) return false;
  }
  return true;
}

/**
 * Skipped: roads and the highway (`on_road`), landfill (`special_zone`: free and dezone it first),
 * tiles already at this density (`same_density`, free; a footprint counts as a whole), tiles of a
 * footprint the rect covers only in part (`partial_footprint`); unzoned tiles silently.
 */
export const setZoneDensity: CommandHandler<CommandOf<'setZoneDensity'>> = {
  validate(state, cmd) {
    if (!isZoneDensity(cmd.density)) return rejected('invalid_value', DENSITY_DETAIL);
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const code = DensityCode[cmd.density];
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      const zone = world.zone[i] ?? ZoneType.None;
      if (world.road[i] !== RoadType.None) return issues.tile('on_road', i);
      if (zone === ZoneType.Landfill) return issues.tile('special_zone', i);
      if (!isRciZone(zone)) return;
      const id = world.building[i] ?? 0;
      const b = id === 0 ? undefined : state.buildingIndex.get(id);
      if (id !== 0 && !b) throw new Error(`Tile ${i} points at unknown building ${id}`);
      if (b && b.w * b.h > 1) {
        if (footprintHas(world, b, code)) return issues.tile('same_density', i);
        if (!contains(area.rect, b)) return issues.tile('partial_footprint', i);
      }
      if (world.density[i] === code) issues.tile('same_density', i);
      else affected.push(i);
    });
    return mapResult(affected, zoneChangeCost(state, cmd.density, affected), issues);
  },

  apply(state, cmd, validation, ctx) {
    const { world } = state;
    for (const i of validation.affected) {
      setZone(world, i, (world.zone[i] ?? ZoneType.None) as ZoneType, cmd.density);
      markTileDirty(ctx.changes.dirty, world, 'ground', i);
    }
  },
};
