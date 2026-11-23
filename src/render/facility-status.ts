// What a civic building shows above itself (P2-08): a marker when it does not work — no road, no
// power, no water, its department unfunded — or works at full capacity while people it reaches go
// short (overloaded). A building that works without a road, power or water (police and fire, proto-3 P3-05, P3-06) shows
// the same marker for what it lacks, as SC4 shows its icons ("the status shows the shortage"). Pure
// functions of the state and of the simulation's own derived data (service allocation, the month's waste
// report): no formula of their own (GAME_DESIGN §7 — the inspector and the city summary of P2-11 read the
// same data). Babylon-free.

import type { FacilityStatus } from '../core/contracts.ts';
import { facilityShortages, facilityStatus, type FacilityShortage } from '../core/sim/services.ts';
import type { GameState } from '../core/state.ts';
import { isCivicKind, type CivicKind, type TileRect } from '../core/types.ts';

/** Marker kinds, in the order of `FacilityStatus` reasons; `overloaded` last. */
export const MARKER_KINDS = ['no_road', 'no_power', 'no_water', 'unfunded', 'overloaded'] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

/**
 * The marker of a facility: its first reason not to work, else the first thing it works without
 * (`shortages`), `overloaded` when it works at its limit; none while built.
 */
export function markerOf(status: FacilityStatus, overloaded: boolean, shortages: readonly FacilityShortage[] = []): MarkerKind | null {
  if (status === 'construction') return null;
  if (status !== 'working') return status;
  if (shortages.length > 0) return shortages[0]!;
  return overloaded ? 'overloaded' : null;
}

export interface FacilityVisual {
  id: number;
  kind: CivicKind;
  rect: TileRect;
  status: FacilityStatus;
  marker: MarkerKind | null;
  /** A working waste-to-energy plant: smoke from its stack (proto-2 art/vfx.png). */
  smoking: boolean;
}

// The overload rules live with the inspector's diagnostics (P2-11), so the marker and the inspector agree.
export { overloadedServices, overloadedWastePlants } from '../core/sim/diagnostics.ts';

/** Every civic building with its status and marker, in id order. */
export function facilityVisuals(state: GameState, overloaded: ReadonlySet<number>): FacilityVisual[] {
  const out: FacilityVisual[] = [];
  for (const b of state.buildings) {
    if (!isCivicKind(b.kind)) continue;
    const status = facilityStatus(state, b);
    out.push({
      id: b.id,
      kind: b.kind,
      rect: { x: b.x, y: b.y, w: b.w, h: b.h },
      status,
      marker: markerOf(status, overloaded.has(b.id), status === 'working' ? facilityShortages(state, b) : []),
      smoking: b.kind === 'waste_to_energy' && status === 'working',
    });
  }
  return out;
}
