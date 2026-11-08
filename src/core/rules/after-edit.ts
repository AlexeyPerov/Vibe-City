// Derived layers that follow the base-layer edits of map commands (ARCHITECTURE §5, step 1).
// One place for every command: road layers, then power and water (they depend on road access).

import { recomputeUtilities } from '../sim/utilities.ts';
import type { GameState } from '../state.ts';
import type { TileIndex } from '../types.ts';
import { tileBounds } from './area.ts';
import type { ApplyContext } from './registry.ts';
import { refreshRoadNetwork } from './roads.ts';

export interface MapEdit {
  /** Tiles whose base layers changed. */
  tiles: readonly TileIndex[];
  /** The `road` layer changed. */
  roads: boolean;
  /** Buildings were added or removed. */
  buildings: boolean;
}

export function afterMapEdit(state: GameState, ctx: ApplyContext, edit: MapEdit): void {
  if (edit.tiles.length === 0) return;
  if (edit.roads) refreshRoadNetwork(state.world, tileBounds(state.world, edit.tiles), ctx.changes.dirty);
  // Power and water react at once (overlays, info panel), not only at the end of the month.
  if (edit.roads || edit.buildings) recomputeUtilities(state, ctx.changes.dirty);
}
