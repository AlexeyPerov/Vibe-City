// buildRoad (GAME_DESIGN §3): a path of 4-adjacent tiles from the road tool (the tool makes it
// L-shaped; the core accepts any such path). Existing roads and the highway are skipped for free; a
// landfill tile that holds waste is refused (`landfill_not_empty`, P2-05), an empty one is paved over. A power
// line on the path goes without a refund (P4-D05); an undo brings it back.

import { BALANCE } from '../config/balance.ts';
import { RoadType, ZoneType, type TileCoord, type TileIndex } from '../types.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { idx, inBounds } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList, isTileCoord, mapResult } from './area.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import { clearLine } from './cmd-networks.ts';
import { rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

export const buildRoad: CommandHandler<CommandOf<'buildRoad'>> = {
  validate(state, cmd) {
    const { world } = state;
    const path: unknown = cmd.path;
    if (!Array.isArray(path) || path.length === 0) {
      return rejected('invalid_value', 'path must be a non-empty array of tiles');
    }
    const issues = new IssueList();
    const affected: TileIndex[] = [];
    const seen = new Set<TileIndex>();
    let prev: TileCoord | null = null;
    let outside = 0;
    for (const tile of path as unknown[]) {
      if (!isTileCoord(tile)) return rejected('invalid_value', 'path tiles need integer x and y');
      if (prev && Math.abs(tile.x - prev.x) + Math.abs(tile.y - prev.y) > 1) {
        return rejected('invalid_value', 'consecutive path tiles must be 4-neighbours');
      }
      prev = tile;
      if (!inBounds(world, tile.x, tile.y)) {
        outside += 1;
        continue;
      }
      const i = idx(world, tile.x, tile.y);
      if (seen.has(i)) continue;
      seen.add(i);
      if (world.road[i] !== RoadType.None) continue;
      const held = heldLandfillIssue(state, i);
      if (held) issues.tile(held, i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    }
    if (outside > 0) issues.note('out_of_bounds', `${outside} path tile(s) outside the map`);
    return mapResult(affected, affected.length * BALANCE.money.road.cost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    let conductors = false;
    for (const i of validation.affected) {
      world.road[i] = RoadType.Road;
      markTileDirty(dirty, world, 'roads', i);
      if (clearLine(world, i, dirty)) conductors = true;
      if (world.zone[i] !== ZoneType.None) {
        conductors = true;
        // An empty landfill tile is freed like any zone (one with waste was refused above).
        if (world.zone[i] === ZoneType.Landfill) markTileDirty(dirty, world, 'waste', i);
        setZone(world, i, ZoneType.None);
        markTileDirty(dirty, world, 'ground', i);
      }
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: true, buildings: false, conductors });
  },
};
