// Derived layers that follow the base-layer edits of map commands (ARCHITECTURE §5, step 1).
// One place for every command: road layers, then power and water (power grids follow the conductors — zones, power
// lines, buildings — P4-01; water networks follow the pipes and water buildings — P4-02), then desirability when the park effect changed
// (proto-2 §2).

import { refreshParkEffect } from '../sim/fields.ts';
import { workingParkIds } from '../sim/parks.ts';
import { recomputeUtilities, type KeepGeometry } from '../sim/utilities.ts';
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

/**
 * What a map edit leaves of the networks' geometry (P4-09): the power grids follow the conductors — zones, power lines,
 * building footprints —, the water networks the pipes and water buildings; a road changes only who has road access.
 * `null`: the edit touches neither the networks nor road access (no recompute).
 */
export function keptGeometry(edit: MapEdit): KeepGeometry | null {
  if (!(edit.roads || edit.buildings || edit.conductors || edit.pipes)) return null;
  return { grids: !edit.buildings && !edit.conductors, networks: !edit.buildings && !edit.pipes };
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
  const keep = keptGeometry(edit);
  if (keep) recomputeUtilities(state, ctx.changes.dirty, keep);
  if (edit.parks || (parksBefore && !sameIds(parksBefore, workingParkIds(state)))) refreshParkEffect(state, ctx);
}
