// Network commands. buildPowerLine (GAME_DESIGN proto-4 §2, DECISIONS P4-D05): a path of 4-adjacent tiles from the power line tool
// (the tool makes it L-shaped; the core accepts any such path). A line tile goes on bare land or a tree (the tree
// is cleared for free, as under a road, AP-14) at 2 a tile (BALANCE §4 P). Tiles with a road, a zone, a building
// or a line already are skipped for free: zones and buildings conduct themselves and power jumps a road (4 tiles,
// AP-25); a path of skips alone is `nothing_to_do`. A landfill tile is refused (`special_zone`, or
// `landfill_not_empty` while it holds waste, P2-05): it does not conduct and takes no line, so the player sees the gap.
//
// buildPipe and removePipes (GAME_DESIGN proto-4 §3, DECISIONS P4-D06): pipes lie underground, under anything — a
// road, a building, a zone, a tree or a line — at 11 a tile (X37); a whole pipe on the path is skipped for free, a
// broken one is laid again at 11. removePipes takes the pipes of a rectangle out at 1 a tile: the bulldozer of the
// Underground view. Bulldozing roads and buildings never touches a pipe.

import { BALANCE } from '../config/balance.ts';
import { RoadType, ZoneType, type TileCoord, type TileIndex } from '../types.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { forEachInRect, idx, inBounds, PipeCode, PowerLineCode, type World } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { checkRect, IssueList, isTileCoord, mapResult } from './area.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import { rejected, type CommandOf, type ValidationResult } from './commands.ts';
import type { GameState } from '../state.ts';
import type { CommandHandler } from './registry.ts';

/**
 * The tiles a path visits, in path order without repeats, or the refusal of a malformed one: tiles need integer
 * coordinates and consecutive ones must be 4-neighbours. Off-map tiles are counted, not listed.
 */
export function pathTiles(state: GameState, path: unknown): { tiles: TileIndex[]; outside: number } | ValidationResult {
  const { world } = state;
  if (!Array.isArray(path) || path.length === 0) return rejected('invalid_value', 'path must be a non-empty array of tiles');
  const tiles: TileIndex[] = [];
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
    tiles.push(i);
  }
  return { tiles, outside };
}

/** Whether a power line may go on tile `i`: bare land or a tree (no road, zone — landfill included — building or line). */
export function lineFits(state: GameState, i: TileIndex): boolean {
  const { world } = state;
  return world.road[i] === RoadType.None && world.zone[i] === ZoneType.None && world.building[i] === 0 && world.powerLine[i] === PowerLineCode.None;
}

export const buildPowerLine: CommandHandler<CommandOf<'buildPowerLine'>> = {
  validate(state, cmd) {
    const path = pathTiles(state, cmd.path);
    if ('ok' in path) return path;
    const issues = new IssueList();
    if (path.outside > 0) issues.note('out_of_bounds', `${path.outside} path tile(s) outside the map`);
    // Landfill neither conducts nor takes a line: red, with the landfill's own reason (as zoning says it).
    for (const i of path.tiles) if (state.world.zone[i] === ZoneType.Landfill) issues.tile(heldLandfillIssue(state, i) ?? 'special_zone', i);
    const affected = path.tiles.filter((i) => lineFits(state, i));
    return mapResult(affected, affected.length * BALANCE.networks.powerLine.cost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    for (const i of validation.affected) {
      world.powerLine[i] = PowerLineCode.Line;
      markTileDirty(dirty, world, 'networks', i);
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, conductors: true });
  },
};

/**
 * Takes the power line off tile `i` if it has one (a zone or a road takes the tile, DECISIONS P4-D05: no refund, the
 * zone conducts in its place), marking it for redraw. Returns whether there was one.
 */
export function clearLine(world: World, i: TileIndex, dirty: DirtySet): boolean {
  if (world.powerLine[i] === PowerLineCode.None) return false;
  world.powerLine[i] = PowerLineCode.None;
  markTileDirty(dirty, world, 'networks', i);
  return true;
}

export const buildPipe: CommandHandler<CommandOf<'buildPipe'>> = {
  validate(state, cmd) {
    const path = pathTiles(state, cmd.path);
    if ('ok' in path) return path;
    const issues = new IssueList();
    if (path.outside > 0) issues.note('out_of_bounds', `${path.outside} path tile(s) outside the map`);
    const affected = path.tiles.filter((i) => state.world.pipe[i] !== PipeCode.Pipe);
    return mapResult(affected, affected.length * BALANCE.networks.pipe.cost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    for (const i of validation.affected) {
      world.pipe[i] = PipeCode.Pipe;
      markTileDirty(dirty, world, 'networks', i);
      markTileDirty(dirty, world, 'overlays', i);
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, pipes: true });
  },
};

export const removePipes: CommandHandler<CommandOf<'removePipes'>> = {
  validate(state, cmd) {
    const { world } = state;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const affected: TileIndex[] = [];
    forEachInRect(world, area.rect, (i) => {
      if (world.pipe[i] !== PipeCode.None) affected.push(i);
    });
    return mapResult(affected, affected.length * BALANCE.networks.pipe.demolish, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    for (const i of validation.affected) {
      world.pipe[i] = PipeCode.None;
      markTileDirty(dirty, world, 'networks', i);
      markTileDirty(dirty, world, 'overlays', i);
    }
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: false, pipes: true });
  },
};
