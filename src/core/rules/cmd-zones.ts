// zone / dezone over a rectangle (GAME_DESIGN §4, proto-2 §1). Trees stay on zoned tiles until growth
// builds there. On empty land the zone and its density are one operation. R/C/I zones conduct power (P4-01): zoning
// a power line tile takes the line without a refund (the zone carries the power, P4-D05; an undo brings it back),
// and both commands recompute the power grids.

import { BALANCE } from '../config/balance.ts';
import { DensityCode, isZoneDensity, isZoneKey, RoadType, ZoneType, zoneTypeOf, type TileIndex } from '../types.ts';
import { markTileDirty } from '../world/chunks.ts';
import { DEFAULT_ZONE_DENSITY, setZone } from '../world/density.ts';
import { isWaterTile, slopeOf } from '../world/terrain.ts';
import { forEachInRect } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import { clearLine } from './cmd-networks.ts';
import { DENSITY_DETAIL, zoneChangeCost } from './cmd-density.ts';
import { rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/**
 * Zones (or rezones) empty grass, trees and zoned tiles without a building at `cmd.density` (default
 * `low`), priced by that density per changed tile and its slope (`zoneChangeCost`). Skipped: water (`on_water`)
 * and slopes over `terrain.slope.zone` metres (`too_steep`, proto-5 §1), roads and the highway (`on_road`),
 * landfill (`special_zone` when empty — dezone it first; `landfill_not_empty` while it holds waste), tiles already in this zone (`same_zone`, free; they keep their density
 * when the command names none) or in this zone and density (`same_density`, free), buildings
 * (`occupied`: a zone under a building changes only after it is bulldozed; its density changes with
 * `setZoneDensity`).
 */
export const zone: CommandHandler<CommandOf<'zone'>> = {
  validate(state, cmd) {
    if (!isZoneKey(cmd.zone)) return rejected('invalid_value', 'zone must be R, C or I');
    if (cmd.density !== undefined && !isZoneDensity(cmd.density)) return rejected('invalid_value', DENSITY_DETAIL);
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const target = zoneTypeOf(cmd.zone);
    const code = cmd.density === undefined ? null : DensityCode[cmd.density];
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      if (world.road[i] !== RoadType.None) issues.tile('on_road', i);
      else if (isWaterTile(state, i)) issues.tile('on_water', i);
      else if (world.zone[i] === ZoneType.Landfill) issues.tile(heldLandfillIssue(state, i) ?? 'special_zone', i);
      else if (world.zone[i] === target && code === null) issues.tile('same_zone', i);
      else if (world.zone[i] === target && world.density[i] === code) issues.tile('same_density', i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else if (slopeOf(state, i) > BALANCE.terrain.slope.zone) issues.tile('too_steep', i);
      else affected.push(i);
    });
    return mapResult(affected, zoneChangeCost(state, cmd.density ?? DEFAULT_ZONE_DENSITY, affected), issues);
  },

  apply(state, cmd, validation, ctx) {
    const { world } = state;
    const target = zoneTypeOf(cmd.zone);
    for (const i of validation.affected) {
      setZone(world, i, target, cmd.density ?? DEFAULT_ZONE_DENSITY);
      markTileDirty(ctx.changes.dirty, world, 'ground', i);
      clearLine(world, i, ctx.changes.dirty);
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, conductors: true });
  },
};

/**
 * Removes the zone (and its density) from tiles without a building; zoned tiles with a building are
 * `occupied` ("bulldoze first"), landfill tiles that still hold waste `landfill_not_empty` (they free
 * themselves by decomposing, P2-05), unzoned tiles are skipped silently. An empty landfill goes like
 * any zone, and its nuisance with it.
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
      const held = heldLandfillIssue(state, i);
      if (held) issues.tile(held, i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    });
    return mapResult(affected, affected.length * BALANCE.money.dezone, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    for (const i of validation.affected) {
      if (world.zone[i] === ZoneType.Landfill) markTileDirty(ctx.changes.dirty, world, 'waste', i);
      setZone(world, i, ZoneType.None);
      markTileDirty(ctx.changes.dirty, world, 'ground', i);
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, conductors: true });
  },
};
