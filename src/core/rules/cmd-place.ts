// placeBuilding (GAME_DESIGN §5): the player puts a power plant (2×2) or a water pump (1×1) with its
// top-left tile at (x, y). All or nothing: the footprint must fit the map and have no roads or
// buildings; zones and trees under it go for free. Utilities are built at once (`active`).
// Footprint and price come from the catalog (config/civic.ts); civic kinds are refused with
// `not_implemented` until their tasks (`PLANNED_PLACEMENTS`) add them.

import { placeableSpec } from '../config/civic.ts';
import { nextU32 } from '../rng.ts';
import { isCivicKind, isUtilityKind, RoadType, ZoneType, type TileIndex } from '../types.ts';
import { addBuilding, footprintTiles } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { inBounds } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList } from './area.ts';
import { accepted, PLANNED_PLACEMENTS, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

export const placeBuilding: CommandHandler<CommandOf<'placeBuilding'>> = {
  validate(state, cmd) {
    if (isCivicKind(cmd.kind)) {
      return rejected('not_implemented', `placing ${cmd.kind} arrives with ${PLANNED_PLACEMENTS[cmd.kind]}`);
    }
    if (!isUtilityKind(cmd.kind)) return rejected('invalid_value', 'kind must be power_plant or water_pump');
    if (!Number.isInteger(cmd.x) || !Number.isInteger(cmd.y)) return rejected('invalid_value', 'x and y must be integers');
    const { world } = state;
    const { w, h, cost } = placeableSpec(cmd.kind);
    if (!inBounds(world, cmd.x, cmd.y) || !inBounds(world, cmd.x + w - 1, cmd.y + h - 1)) {
      return rejected('out_of_bounds', `a ${w}×${h} footprint at (${cmd.x}, ${cmd.y}) leaves the map`);
    }
    const tiles = footprintTiles(world, { x: cmd.x, y: cmd.y, w, h });
    const issues = new IssueList();
    for (const i of tiles) {
      if (world.road[i] !== RoadType.None || world.building[i] !== 0) issues.tile('occupied', i);
    }
    const found = issues.toArray();
    if (found.length > 0) return { ok: false, cost: 0, affected: [], issues: found };
    return accepted(cost, tiles);
  },

  apply(state, cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    const { w, h } = placeableSpec(cmd.kind);
    const tiles: TileIndex[] = validation.affected;
    for (const i of tiles) {
      if (world.zone[i] !== ZoneType.None) {
        setZone(world, i, ZoneType.None);
        markTileDirty(dirty, world, 'ground', i);
      }
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
      markTileDirty(dirty, world, 'buildings', i);
    }
    const building = addBuilding(state, {
      kind: cmd.kind,
      x: cmd.x,
      y: cmd.y,
      w,
      h,
      level: 1,
      variant: nextU32(state.rng),
      state: 'active',
      readyAt: state.tick,
      bornAt: state.tick,
      troubleMonths: 0,
    });
    ctx.changes.buildingsAdded.push(building.id);
    afterMapEdit(state, ctx, { tiles, roads: false, buildings: true });
  },
};
