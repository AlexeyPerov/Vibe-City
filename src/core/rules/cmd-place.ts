// placeBuilding (GAME_DESIGN §5, proto-2 §2): the player puts a utility or a civic building with its
// top-left tile at (x, y). All or nothing: the footprint must fit the map and have no roads or
// buildings. Utilities go over zones and trees for free and work at once (`active`), but never over a
// landfill that holds waste (`landfill_not_empty`, P2-05); civic buildings
// refuse zoned land and start as construction sites (cmd-civic.ts). Footprint and price come from the
// catalog (config/civic.ts); civic kinds still in `PLANNED_PLACEMENTS` answer `not_implemented`.

import { placeableSpec } from '../config/civic.ts';
import { nextU32 } from '../rng.ts';
import { isCivicKind, isUtilityKind, RoadType, ZoneType, type TileIndex } from '../types.ts';
import { addBuilding, footprintTiles } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { inBounds } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList } from './area.ts';
import { civicTileIssue, placeCivic } from './cmd-civic.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import { accepted, PLANNED_PLACEMENTS, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

export const placeBuilding: CommandHandler<CommandOf<'placeBuilding'>> = {
  validate(state, cmd) {
    const { kind } = cmd;
    const civic = isCivicKind(kind);
    if (civic) {
      const owner = PLANNED_PLACEMENTS[kind];
      if (owner) return rejected('not_implemented', `placing ${kind} arrives with ${owner}`);
    } else if (!isUtilityKind(kind)) {
      return rejected('invalid_value', 'kind must be a utility or a civic building');
    }
    if (!Number.isInteger(cmd.x) || !Number.isInteger(cmd.y)) return rejected('invalid_value', 'x and y must be integers');
    const { world } = state;
    const { w, h, cost } = placeableSpec(cmd.kind);
    if (!inBounds(world, cmd.x, cmd.y) || !inBounds(world, cmd.x + w - 1, cmd.y + h - 1)) {
      return rejected('out_of_bounds', `a ${w}×${h} footprint at (${cmd.x}, ${cmd.y}) leaves the map`);
    }
    const tiles = footprintTiles(world, { x: cmd.x, y: cmd.y, w, h });
    const issues = new IssueList();
    for (const i of tiles) {
      const issue = civic
        ? civicTileIssue(state, i)
        : world.road[i] !== RoadType.None || world.building[i] !== 0
          ? 'occupied'
          : heldLandfillIssue(state, i);
      if (issue) issues.tile(issue, i);
    }
    const found = issues.toArray();
    if (found.length > 0) return { ok: false, cost: 0, affected: [], issues: found };
    return accepted(cost, tiles);
  },

  apply(state, cmd, validation, ctx) {
    const tiles: TileIndex[] = validation.affected;
    if (isCivicKind(cmd.kind)) {
      placeCivic(state, ctx, cmd.kind, cmd.x, cmd.y, tiles);
      return;
    }
    const { world } = state;
    const { dirty } = ctx.changes;
    const { w, h } = placeableSpec(cmd.kind);
    for (const i of tiles) {
      if (world.zone[i] !== ZoneType.None) {
        if (world.zone[i] === ZoneType.Landfill) markTileDirty(dirty, world, 'waste', i);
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
