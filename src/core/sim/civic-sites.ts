// Construction of civic buildings (proto-2): a site placed by `placeBuilding` (rules/cmd-civic.ts)
// becomes active once its `readyAt` (the catalog's `buildDays`) comes, checked every day together with
// the zone sites (growth.ts). Civic buildings never grow: this is their only change in the simulation.

import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { footprintTiles, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { consumptionFactor, consumptionOf, reserveCapacity } from './utilities.ts';

/**
 * The site is finished: the building works (if its needs are met) and draws its catalog consumption,
 * booked for the rest of the month like a finished zone building (D-34). Redrawn and listed as changed.
 */
export function completeCivicConstruction(state: GameState, ctx: ApplyContext, b: Building): void {
  b.state = 'active';
  for (const r of ['power', 'water'] as const) {
    const use = consumptionOf(b, r, consumptionFactor(state, r));
    if (use > 0) reserveCapacity(state, r, use, b);
  }
  for (const i of footprintTiles(state.world, b)) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
  ctx.changes.buildingsChanged.push(b.id);
}
