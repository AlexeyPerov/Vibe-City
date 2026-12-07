// Placing civic buildings (GAME_DESIGN proto-2 §2, §3.1): parks and plazas (P2-02), the police station,
// fire station, school and hospital (P2-04), the recycling center and the incinerator (P2-05).
// `placeBuilding` (cmd-place.ts) checks the kind, the map bounds and the footprint — the same rule for
// every placeable kind (P2-D53: empty zoned lots and trees are cleared, R/C/I buildings replaced only on
// request) — clears it and hands the record over to `placeCivic`.
//
// The building starts as a construction site for the catalog's `buildDays` and pays upkeep from then on
// (P2-03), working or not. Missing road, power or water does not block placing (ARCHITECTURE §3): a
// service facility stands idle with its reason (`facilityStatus`, sim/services.ts) until it has them.
// Once finished it draws its catalog power and water (`completeCivicConstruction`); services are
// allocated monthly from the state, so placing or bulldozing one needs no extra refresh here.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { nextInt } from '../rng.ts';
import { initialFunding } from '../sim/funding.ts';
import type { GameState } from '../state.ts';
import type { CivicKind, Facing } from '../types.ts';
import { addBuilding, type Building } from '../world/buildings.ts';
import type { ApplyContext } from './registry.ts';

/**
 * Adds a validated civic building with its top-left tile at (x, y) on its cleared footprint: a
 * construction site (active at once when `buildDays` is 0). The caller refreshes the derived layers. The
 * look is a bounded variant from the simulation RNG, as for zone buildings (a small procedural mesh
 * cache, P2-08).
 */
export function placeCivic(
  state: GameState,
  ctx: ApplyContext,
  kind: CivicKind,
  x: number,
  y: number,
  layout?: { w: number; h: number; facing: Facing },
): Building {
  const spec = placeableSpec(kind);
  const { buildDays } = spec;
  const { w, h, facing } = layout ?? { w: spec.w, h: spec.h, facing: 0 };
  const building = addBuilding(state, {
    kind,
    x,
    y,
    w,
    h,
    stage: 1,
    variant: nextInt(state.rng, BALANCE.buildings.variants),
    state: buildDays > 0 ? 'construction' : 'active',
    readyAt: state.tick + buildDays,
    bornAt: state.tick,
    troubleMonths: 0,
    facing,
    ...initialFunding(state.economy.funding, kind),
  });
  ctx.changes.buildingsAdded.push(building.id);
  return building;
}
