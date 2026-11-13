// Placing civic buildings (GAME_DESIGN proto-2 §2, §3.1): parks and plazas (P2-02), the police station,
// fire station, school and hospital (P2-04), the recycling center and the incinerator (P2-05).
// `placeBuilding` (cmd-place.ts) checks the kind and the map bounds, then asks here per footprint tile
// and hands the apply over.
//
// All or nothing on free land: a road or a building under the footprint is `occupied`, R/C/I zoning
// `zoned` and a landfill `special_zone` (`landfill_not_empty` while it holds waste) — placing never
// clears a zone silently (dezone first). Trees
// go for free, as under utilities; their tiles are in `affected` like the rest of the footprint. The
// building starts as a construction site for the catalog's `buildDays` and pays upkeep from then on
// (P2-03), working or not. Missing road, power or water does not block placing (ARCHITECTURE §3): a
// service facility stands idle with its reason (`facilityStatus`, sim/services.ts) until it has them.
// Once finished it draws its catalog power and water (`completeCivicConstruction`); services are
// allocated monthly from the state, so placing or bulldozing one needs no extra refresh here.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { nextInt } from '../rng.ts';
import { isParkBuilding, parkStatus } from '../sim/parks.ts';
import type { GameState } from '../state.ts';
import { RoadType, ZoneType, type CivicKind, type TileIndex } from '../types.ts';
import { addBuilding, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { afterMapEdit } from './after-edit.ts';
import { heldLandfillIssue } from './cmd-landfill.ts';
import type { IssueCode } from './commands.ts';
import type { ApplyContext } from './registry.ts';

/** Why footprint tile `i` cannot take a civic building, or `null` when it can. */
export function civicTileIssue(state: GameState, i: TileIndex): IssueCode | null {
  const { world } = state;
  if (world.road[i] !== RoadType.None || world.building[i] !== 0) return 'occupied';
  const zone = world.zone[i] ?? ZoneType.None;
  if (zone === ZoneType.Landfill) return heldLandfillIssue(state, i) ?? 'special_zone';
  return zone === ZoneType.None ? null : 'zoned';
}

/**
 * Puts a validated civic building with its top-left tile at (x, y) on `tiles` (its footprint):
 * clears trees, adds the record as a construction site (active at once when `buildDays` is 0) and
 * refreshes the derived layers. The look is a bounded variant from the simulation RNG, as for zone
 * buildings (a small procedural mesh cache, P2-08).
 */
export function placeCivic(
  state: GameState,
  ctx: ApplyContext,
  kind: CivicKind,
  x: number,
  y: number,
  tiles: readonly TileIndex[],
): Building {
  const { world } = state;
  const { dirty } = ctx.changes;
  const { w, h, buildDays } = placeableSpec(kind);
  for (const i of tiles) {
    if (world.tree[i] !== 0) {
      world.tree[i] = 0;
      markTileDirty(dirty, world, 'decor', i);
    }
    markTileDirty(dirty, world, 'buildings', i);
  }
  const building = addBuilding(state, {
    kind,
    x,
    y,
    w,
    h,
    level: 1,
    variant: nextInt(state.rng, BALANCE.buildings.variants),
    state: buildDays > 0 ? 'construction' : 'active',
    readyAt: state.tick + buildDays,
    bornAt: state.tick,
    troubleMonths: 0,
  });
  ctx.changes.buildingsAdded.push(building.id);
  const parks = isParkBuilding(building) && parkStatus(state, building) === 'working';
  afterMapEdit(state, ctx, { tiles, roads: false, buildings: true, parks });
  return building;
}
