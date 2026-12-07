// Landfill zoning (GAME_DESIGN proto-3 §13, P3-09; proto-2 §5.3, P2-05): `zoneLandfill` turns empty land into the
// special landfill zone in blocks of at least 2×2 tiles (BALANCE §16 P: `landfill_block` otherwise), and the rule
// every map command shares — a landfill tile that still holds waste is never dezoned, rezoned, bulldozed, paved
// or built over (`landfill_not_empty`). An empty landfill tile may be freed: dezoned, or taken by a road or a
// utility like any zoned tile (what is left of a block may then be narrower than 2×2: SC4 checks only the zoning).
//
// A landfill is not R/C/I: it never grows, has no density, pays no taxes. It needs road access to take
// waste (no power or water); its upkeep is a waste-department line (`landfillUpkeep`, sim/finance.ts).

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { RoadType, ZoneType, type TileIndex } from '../types.ts';
import type { World } from '../world/world.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { landfillStoredAt } from '../world/waste-store.ts';
import { isWaterTile } from '../world/terrain.ts';
import { forEachInRect } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import { clearLine } from './cmd-networks.ts';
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
 * Of `tiles` that would become landfill, those that end up in a block of at least `minBlock` × `minBlock`
 * landfill tiles (BALANCE §16 P: 2×2), with the landfill already there; the rest are `small`. A tile is kept when
 * some `minBlock` × `minBlock` square holding it is landfill or kept throughout; dropping a tile may break the
 * squares of others, so it repeats until nothing more drops (in tile order: deterministic).
 */
export function landfillBlockTiles(world: World, tiles: readonly TileIndex[]): { kept: TileIndex[]; small: TileIndex[] } {
  const { width, height, zone } = world;
  const n = BALANCE.sanitation.landfill.minBlock;
  const kept = new Set(tiles);
  const landfill = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = y * width + x;
    return zone[i] === ZoneType.Landfill || kept.has(i);
  };
  const inBlock = (i: TileIndex): boolean => {
    const x = i % width;
    const y = (i - x) / width;
    for (let y0 = y - n + 1; y0 <= y; y0++) {
      for (let x0 = x - n + 1; x0 <= x; x0++) {
        let full = true;
        for (let dy = 0; dy < n && full; dy++) for (let dx = 0; dx < n && full; dx++) full = landfill(x0 + dx, y0 + dy);
        if (full) return true;
      }
    }
    return false;
  };
  const small: TileIndex[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const i of tiles) {
      if (!kept.has(i) || inBlock(i)) continue;
      kept.delete(i);
      small.push(i);
      changed = true;
    }
  }
  return { kept: tiles.filter((i) => kept.has(i)), small: small.sort((a, b) => a - b) };
}

/**
 * Zones empty land as landfill at `money.landfill.zoneCost` a tile: grass, trees (cleared for free:
 * nothing grows there) and R/C/I zoning without a building (rezoned, like `zone`). Skipped: roads and
 * the highway (`on_road`), water (`on_water`, proto-5 §1), buildings (`occupied`), tiles already landfill (`same_zone`, free), and tiles that
 * would not be in a block of at least 2×2 landfill tiles (`landfill_block`, P3-09).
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
      else if (isWaterTile(state, i)) issues.tile('on_water', i);
      else if (world.zone[i] === ZoneType.Landfill) issues.tile('same_zone', i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else affected.push(i);
    });
    const blocks = landfillBlockTiles(world, affected);
    for (const i of blocks.small) issues.tile('landfill_block', i);
    return mapResult(blocks.kept, blocks.kept.length * BALANCE.money.landfill.zoneCost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    for (const i of validation.affected) {
      setZone(world, i, ZoneType.Landfill);
      markTileDirty(dirty, world, 'ground', i);
      markTileDirty(dirty, world, 'waste', i);
      // Landfill does not conduct (P4-01): a line there goes, like under a zone (P4-D05).
      clearLine(world, i, dirty);
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, conductors: true });
  },
};
