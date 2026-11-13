// Landfill zoning (GAME_DESIGN proto-2 §5.3, P2-05): `zoneLandfill` turns empty land into the special
// landfill zone, and the rule every map command shares — a landfill tile that still holds waste is
// never dezoned, rezoned, bulldozed, paved or built over (`landfill_not_empty`). An empty landfill tile
// may be freed: dezoned, or taken by a road or a utility like any zoned tile.
//
// A landfill is not R/C/I: it never grows, has no density, pays no taxes. It needs road access to take
// waste (no power or water); its upkeep is a waste-department line (`landfillUpkeep`, sim/finance.ts).

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { RoadType, ZoneType, type TileIndex } from '../types.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { landfillStoredAt } from '../world/waste-store.ts';
import { forEachInRect } from '../world/world.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import type { CommandOf, IssueCode } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/** Whether tile `i` is a landfill tile that still holds waste. */
export function isHeldLandfill(state: GameState, i: TileIndex): boolean {
  return state.world.zone[i] === ZoneType.Landfill && landfillStoredAt(state.waste, i) > 0;
}

/** `landfill_not_empty` for a landfill tile with contents, else `null`: the shared guard of map commands. */
export function heldLandfillIssue(state: GameState, i: TileIndex): IssueCode | null {
  return isHeldLandfill(state, i) ? 'landfill_not_empty' : null;
}

/**
 * Zones empty land as landfill at `waste.landfill.zoneCost` a tile: grass, trees (cleared for free:
 * nothing grows there) and R/C/I zoning without a building (rezoned, like `zone`). Skipped: roads and
 * the highway (`on_road`), buildings (`occupied`), tiles already landfill (`same_zone`, free).
 */
export const zoneLandfill: CommandHandler<CommandOf<'zoneLandfill'>> = {
  validate(state, cmd) {
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      if (world.road[i] !== RoadType.None) issues.tile('on_road', i);
      else if (world.zone[i] === ZoneType.Landfill) issues.tile('same_zone', i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    });
    return mapResult(affected, affected.length * BALANCE.waste.landfill.zoneCost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    for (const i of validation.affected) {
      setZone(world, i, ZoneType.Landfill);
      markTileDirty(dirty, world, 'ground', i);
      markTileDirty(dirty, world, 'waste', i);
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
    }
  },
};
