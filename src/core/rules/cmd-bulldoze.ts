// bulldoze over a rectangle (GAME_DESIGN §3, §9.5): roads (not the highway), power lines (5 a tile, P4-01), trees
// and buildings of any kind. A building touched by one tile goes as a whole; zones under it stay. Removing a working
// park takes its effect away at once (proto-2 §2); the build cost is never refunded. A removed source
// leaves its waste backlog as a street pile on its anchor tile (proto-2 §5.1); a landfill tile that
// holds waste is not touched and is reported (`landfill_not_empty`, P2-05).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import { isParkBuilding, parkStatus } from '../sim/parks.ts';
import { releaseBacklog } from '../sim/waste.ts';
import type { GameState } from '../state.ts';
import { RoadType, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { footprintTiles, removeBuilding } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { forEachInRect, PowerLineCode } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { checkRect, IssueList, mapResult } from './area.ts';
import type { CommandOf } from './commands.ts';
import { isHeldLandfill } from './cmd-landfill.ts';
import { clearLine } from './cmd-networks.ts';
import type { ApplyContext, CommandHandler } from './registry.ts';

/**
 * Demolition price of a building (GAME_DESIGN proto-3 §1): placed kinds (utilities, civic) — the SC4
 * `demolish` of their catalog record; R/C/I by stage and footprint, as in proto-2 (AP-14).
 */
export function demolitionCost(b: Pick<Building, 'kind' | 'stage' | 'state' | 'w' | 'h'>): number {
  const { demolish } = BALANCE.money;
  const tiles = b.w * b.h;
  const placed = catalogSpec(b.kind);
  if (placed) return placed.demolishCost;
  if (b.state === 'abandoned') return demolish.abandonedPerTile * tiles;
  return demolish.buildingPerLevelTile * b.stage * tiles;
}

export const bulldoze: CommandHandler<CommandOf<'bulldoze'>> = {
  validate(state, cmd) {
    const { world } = state;
    const { demolish } = BALANCE.money;
    const issues = new IssueList();
    const area = checkRect(world, cmd.rect, issues);
    if (!area.ok) return area.result;
    const affected: TileIndex[] = [];
    const buildings = new Set<number>();
    let cost = 0;
    forEachInRect(world, area.rect, (i) => {
      const id = world.building[i] ?? 0;
      if (id !== 0) {
        if (buildings.has(id)) return;
        const building = state.buildingIndex.get(id);
        if (!building) throw new Error(`Tile ${i} points at unknown building ${id}`);
        buildings.add(id);
        cost += demolitionCost(building);
        affected.push(...footprintTiles(world, building));
      } else if (world.road[i] === RoadType.Highway) {
        issues.tile('highway_protected', i);
      } else if (world.road[i] === RoadType.Road) {
        affected.push(i);
        cost += demolish.road;
      } else if (world.powerLine[i] === PowerLineCode.Line) {
        affected.push(i);
        cost += BALANCE.networks.powerLine.demolish;
      } else if (world.tree[i] !== 0) {
        affected.push(i);
        cost += demolish.tree;
      } else if (isHeldLandfill(state, i)) {
        issues.tile('landfill_not_empty', i);
      }
    });
    // Footprints may stick out of the rect above or to the left: keep a plain index order.
    affected.sort((a, b) => a - b);
    return mapResult(affected, cost, issues);
  },

  apply(state, _cmd, validation, ctx) {
    const { world } = state;
    const { dirty } = ctx.changes;
    const buildingIds = new Set<number>();
    let roads = false;
    let conductors = false;
    for (const i of validation.affected) {
      const id = world.building[i] ?? 0;
      if (id !== 0) {
        buildingIds.add(id);
      } else if (world.road[i] === RoadType.Road) {
        world.road[i] = RoadType.None;
        markTileDirty(dirty, world, 'roads', i);
        roads = true;
      } else if (clearLine(world, i, dirty)) {
        conductors = true;
      } else if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
    }
    const parks = demolishBuildings(state, ctx, buildingIds);
    afterMapEdit(state, ctx, { tiles: validation.affected, roads, buildings: buildingIds.size > 0, conductors, parks });
  },
};

/**
 * Takes buildings down the way the bulldozer does (the caller has validated and charges
 * `demolitionCost`; it refreshes the derived layers with `afterMapEdit` once): each record goes whole, its
 * street backlog becomes a pile on its anchor tile (`releaseBacklog`), its tiles are redrawn; zones under
 * it stay. Also `placeBuilding` with `replace` (cmd-place.ts). Returns whether a working park went, so the
 * caller refreshes the park effect.
 */
export function demolishBuildings(state: GameState, ctx: ApplyContext, ids: Iterable<number>): boolean {
  const { world } = state;
  const { dirty } = ctx.changes;
  let parks = false;
  for (const id of ids) {
    // Status before the removal and before the road refresh: was its effect on the map?
    const park = state.buildingIndex.get(id);
    if (park && isParkBuilding(park) && parkStatus(state, park) === 'working') parks = true;
    const removed = removeBuilding(state, id);
    if (!removed) continue;
    ctx.changes.buildingsRemoved.push(id);
    releaseBacklog(state, removed, dirty);
    for (const i of footprintTiles(world, removed)) markTileDirty(dirty, world, 'buildings', i);
  }
  return parks;
}
