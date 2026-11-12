// zone / dezone over a rectangle (GAME_DESIGN §4). Trees stay on zoned tiles until growth builds there.

import { BALANCE } from '../config/balance.ts';
import { isZoneKey, RoadType, ZoneType, zoneTypeOf, type TileIndex } from '../types.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { forEachInRect } from '../world/world.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import { rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/**
 * Zones (or rezones) empty grass, trees and zoned tiles without a building. Skipped: roads and the
 * highway (`on_road`), tiles already in this zone (`same_zone`, free), buildings (`occupied`).
 * New R/C/I tiles get the default density (`setZone`); choosing one is P2-01 (`cmd.density`).
 */
export const zone: CommandHandler<CommandOf<'zone'>> = {
  validate(state, cmd) {
    if (!isZoneKey(cmd.zone)) return rejected('invalid_value', 'zone must be R, C or I');
    if (cmd.density !== undefined) return rejected('not_implemented', 'zoning with a density arrives with P2-01');
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const target = zoneTypeOf(cmd.zone);
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      if (world.road[i] !== RoadType.None) issues.tile('on_road', i);
      else if (world.zone[i] === target) issues.tile('same_zone', i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    });
    return mapResult(affected, affected.length * BALANCE.costs.zone, issues);
  },

  apply(state, cmd, validation, ctx) {
    const { world } = state;
    const target = zoneTypeOf(cmd.zone);
    for (const i of validation.affected) {
      setZone(world, i, target);
      markTileDirty(ctx.changes.dirty, world, 'ground', i);
    }
  },
};

/**
 * Removes the zone from tiles without a building; zoned tiles with a building are `occupied`
 * ("bulldoze first"), unzoned tiles are skipped silently.
 */
export const dezone: CommandHandler<CommandOf<'dezone'>> = {
  validate(state, cmd) {
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      if (world.zone[i] === ZoneType.None) return;
      if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    });
    return mapResult(affected, affected.length * BALANCE.costs.dezone, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    for (const i of validation.affected) {
      setZone(world, i, ZoneType.None);
      markTileDirty(ctx.changes.dirty, world, 'ground', i);
    }
  },
};
