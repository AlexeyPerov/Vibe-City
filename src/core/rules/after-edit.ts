// Derived layers that follow the base-layer edits of map commands (ARCHITECTURE §5, step 1).
// One place for every command: road layers, then power and water (power grids follow the conductors — zones, power
// lines, buildings — P4-01; water networks follow the pipes and water buildings — P4-02), then desirability when the park effect changed
// (proto-2 §2).

import { refreshParkEffect } from '../sim/fields.ts';
import { workingParkIds } from '../sim/parks.ts';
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
  /** R/C/I zones or power lines changed (P4-01): the conductors of the power grids. */
  conductors?: boolean;
  /** Pipes changed (P4-02): the water networks. */
  pipes?: boolean;
  /** A working park appeared or went (the command knows; road access is compared here). */
  parks?: boolean;
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, k) => id === b[k]);
}

export function afterMapEdit(state: GameState, ctx: ApplyContext, edit: MapEdit): void {
  if (edit.tiles.length === 0) return;
  // Parks work only with road access: the access layer still shows the old roads until the refresh.
  // Both lists are computed from the state, nothing is cached, so a loaded game decides the same way.
  const parksBefore = edit.roads && !edit.parks ? workingParkIds(state) : null;
  if (edit.roads) refreshRoadNetwork(state.world, tileBounds(state.world, edit.tiles), ctx.changes.dirty);
  // Power and water react at once (overlays, info panel), not only at the end of the month.
  if (edit.roads || edit.buildings || edit.conductors || edit.pipes) recomputeUtilities(state, ctx.changes.dirty);
  if (edit.parks || (parksBefore && !sameIds(parksBefore, workingParkIds(state)))) refreshParkEffect(state, ctx);
}
