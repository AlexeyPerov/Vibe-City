// buildRoad (GAME_DESIGN §3, proto-5 §1): a path of 4-adjacent tiles from the road tool (the tool makes it
// L-shaped; the core accepts any such path). Existing roads and the highway are skipped for free; a
// landfill tile that holds waste is refused (`landfill_not_empty`, P2-05), an empty one is paved over. A power
// line on the path goes without a refund (P4-D05); an undo brings it back.
//
// Terrain (P5-01): consecutive land tiles of the path differ by at most `terrain.slope.road` metres (`too_steep`,
// AP-43), and so does a new land tile from any land road beside it (the network joins side neighbours). Water is crossed only by a bridge (answer В1 «а», AP-45): a run of water tiles in the path must be straight,
// with a land tile of the path before and after it on the same line (`bridge_shape`), at most
// `terrain.bridge.maxLength` tiles long (`bridge_too_long`), and its ends may differ by the road grade over its span.
// A bridge tile is a road tile over water and costs `bridge.costFactor` times a road tile; its upkeep is a road's.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { RoadType, ZoneType, type TileCoord, type TileIndex } from '../types.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { isWaterTile, type TerrainView } from '../world/terrain.ts';
import { idx, inBounds } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList, isTileCoord, mapResult } from './area.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import { clearLine } from './cmd-networks.ts';
import { rejected, type CommandOf, type IssueCode } from './commands.ts';
import type { CommandHandler } from './registry.ts';

/** Price of a new road on tile `i`: a road tile, or a bridge tile over water (AP-45). */
export function roadTileCost(t: TerrainView, i: TileIndex): number {
  const cost = BALANCE.money.road.cost;
  return isWaterTile(t, i) ? cost * BALANCE.terrain.bridge.costFactor : cost;
}

/** Price of new roads on `tiles`: what `buildRoad` charges and its undo gives back. */
export function roadTilesCost(t: TerrainView, tiles: readonly TileIndex[]): number {
  let sum = 0;
  for (const i of tiles) sum += roadTileCost(t, i);
  return sum;
}

/**
 * What is wrong with the path's water and slope, by tile (P5-01): bridges and climbs. `steps` are the in-bounds path
 * tiles in order (repeats included), `fresh` whether each would get a new road.
 */
function terrainIssues(state: GameState, steps: readonly TileCoord[], fresh: (i: TileIndex) => boolean): Map<TileIndex, IssueCode> {
  const { world } = state;
  const { road: climb } = BALANCE.terrain.slope;
  const { maxLength } = BALANCE.terrain.bridge;
  const out = new Map<TileIndex, IssueCode>();
  const index = steps.map((t) => idx(world, t.x, t.y));
  const wet = index.map((i) => isWaterTile(state, i));
  const height = (k: number): number => world.elevation[index[k] ?? 0] ?? 0;
  const flag = (k: number, code: IssueCode): void => {
    const i = index[k] ?? 0;
    if (fresh(i) && !out.has(i)) out.set(i, code);
  };
  // Climbs between neighbouring land tiles of the path.
  for (let k = 1; k < steps.length; k++) {
    if (wet[k] || wet[k - 1]) continue;
    if (Math.abs(height(k) - height(k - 1)) > climb) {
      flag(k, 'too_steep');
      flag(k - 1, 'too_steep');
    }
  }
  // A new land tile joins every road beside it (the network links side neighbours): none of them may be a cliff away.
  for (let k = 0; k < steps.length; k++) {
    const i = index[k] ?? 0;
    if (wet[k] || !fresh(i)) continue;
    const x = steps[k]!.x;
    const y = steps[k]!.y;
    const h = height(k);
    for (const [nx, ny] of [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]] as const) {
      if (nx < 0 || ny < 0 || nx >= world.width || ny >= world.height) continue;
      const j = ny * world.width + nx;
      if (world.road[j] === RoadType.None || isWaterTile(state, j)) continue;
      if (Math.abs(h - (world.elevation[j] ?? 0)) > climb) flag(k, 'too_steep');
    }
  }
  // Runs of water: each one a bridge.
  for (let k = 0; k < steps.length; ) {
    if (!wet[k]) {
      k += 1;
      continue;
    }
    let end = k;
    while (end + 1 < steps.length && wet[end + 1]) end += 1;
    const run = { from: k, to: end };
    k = end + 1;
    const before = run.from - 1;
    const after = run.to + 1;
    let code: IssueCode | null = null;
    if (before < 0 || after >= steps.length) code = 'bridge_shape';
    else {
      const a = steps[before] as TileCoord;
      const b = steps[after] as TileCoord;
      const straight = a.x === b.x || a.y === b.y;
      const span = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      const length = run.to - run.from + 1;
      // On one line from land to land, without doubling back over itself.
      if (!straight || span !== length + 1) code = 'bridge_shape';
      else if (length > maxLength) code = 'bridge_too_long';
      else if (Math.abs(height(after) - height(before)) > climb * span) code = 'too_steep';
    }
    if (code) for (let r = run.from; r <= run.to; r++) flag(r, code);
  }
  return out;
}

export const buildRoad: CommandHandler<CommandOf<'buildRoad'>> = {
  validate(state, cmd) {
    const { world } = state;
    const path: unknown = cmd.path;
    if (!Array.isArray(path) || path.length === 0) {
      return rejected('invalid_value', 'path must be a non-empty array of tiles');
    }
    const issues = new IssueList();
    const candidates: TileIndex[] = [];
    const seen = new Set<TileIndex>();
    const steps: TileCoord[] = [];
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
      steps.push({ x: tile.x, y: tile.y });
      const i = idx(world, tile.x, tile.y);
      if (seen.has(i)) continue;
      seen.add(i);
      if (world.road[i] !== RoadType.None) continue;
      const held = heldLandfillIssue(state, i);
      if (held) issues.tile(held, i);
      else if (world.building[i] !== 0) issues.tile('occupied', i);
      else candidates.push(i);
    }
    const terrain = terrainIssues(state, steps, (i) => world.road[i] === RoadType.None);
    const affected: TileIndex[] = [];
    for (const i of candidates) {
      const code = terrain.get(i);
      if (code) issues.tile(code, i);
      else affected.push(i);
    }
    if (outside > 0) issues.note('out_of_bounds', `${outside} path tile(s) outside the map`);
    return mapResult(affected, roadTilesCost(state, affected), issues);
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
