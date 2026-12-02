// What a civic building shows above itself (P2-08): a marker when it does not work — no road, no
// power, no water, its department unfunded — or works at full capacity while people it reaches go
// short (overloaded). A building that works without a road, power or water (police and fire, proto-3 P3-05, P3-06) shows
// the same marker for what it lacks, as SC4 shows its icons ("the status shows the shortage"). Pure
// functions of the state and of the simulation's own derived data (service allocation, the month's waste
// report): no formula of their own (GAME_DESIGN §7 — the inspector and the city summary of P2-11 read the
// same data). Babylon-free.
//
// Proto-3 states (P3-12): a striking department's finished buildings show the strike pin (GAME_DESIGN §3: they
// work at 20 %); during a rolling blackout of its grid — or in a grid without a working plant (P4-01) — every building
// that draws power but gets none carries a small "dark" badge (`darkBuildings`; a civic building shows its own `no_power`
// pin instead); working thermal plants and the waste-to-energy plant smoke (`smokeSources`).

import { serviceOfKind } from '../core/config/civic.ts';
import type { FacilityStatus } from '../core/contracts.ts';
import { facilityShortages, facilityStatus, type FacilityShortage } from '../core/sim/services.ts';
import { consumptionOf, hasResource } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import { isCivicKind, type BuildingKind, type CivicKind, type TileRect } from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';

/** Marker kinds, in the order of `FacilityStatus` reasons; then the strike (P3-12); `overloaded` last. */
export const MARKER_KINDS = ['no_road', 'no_power', 'no_water', 'unfunded', 'strike', 'overloaded'] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

/**
 * The marker of a facility: its first reason not to work, else the strike of its department (it works at 20 %,
 * the most it lacks), else the first thing it works without (`shortages`), `overloaded` when it works at its
 * limit; none while built.
 */
export function markerOf(
  status: FacilityStatus,
  overloaded: boolean,
  shortages: readonly FacilityShortage[] = [],
  striking = false,
): MarkerKind | null {
  // A worn-out utility (P4-03) is no civic building: its look of age is P4-06's.
  if (status === 'construction' || status === 'worn_out' || status === 'polluted') return null;
  if (status !== 'working') return status;
  if (striking) return 'strike';
  if (shortages.length > 0) return shortages[0]!;
  return overloaded ? 'overloaded' : null;
}

/** Whether a finished building's department is on strike now (`economy.strikes`, P3-02). */
export function isStriking(state: GameState, b: Pick<Building, 'kind' | 'state'>): boolean {
  if (b.state !== 'active') return false;
  const service = serviceOfKind(b.kind);
  return service !== null && state.economy.strikes[service] !== null;
}

export interface FacilityVisual {
  id: number;
  kind: CivicKind;
  rect: TileRect;
  status: FacilityStatus;
  marker: MarkerKind | null;
  /** A working waste-to-energy plant: smoke from its stack (proto-2 art/vfx.png). */
  smoking: boolean;
  /** Its department strikes (the building works at 20 %). */
  striking: boolean;
}

// The overload rules live with the inspector's diagnostics (P2-11), so the marker and the inspector agree.
export { overloadedServices, overloadedWastePlants } from '../core/sim/diagnostics.ts';

/** Every civic building with its status and marker, in id order. */
export function facilityVisuals(state: GameState, overloaded: ReadonlySet<number>): FacilityVisual[] {
  const out: FacilityVisual[] = [];
  for (const b of state.buildings) {
    if (!isCivicKind(b.kind)) continue;
    const status = facilityStatus(state, b);
    const striking = status === 'working' && isStriking(state, b);
    out.push({
      id: b.id,
      kind: b.kind,
      rect: { x: b.x, y: b.y, w: b.w, h: b.h },
      status,
      marker: markerOf(status, overloaded.has(b.id), status === 'working' ? facilityShortages(state, b) : [], striking),
      smoking: b.kind === 'waste_to_energy' && status === 'working',
      striking,
    });
  }
  return out;
}

/**
 * Ids of the buildings left dark (P3-12, P4-01): active, drawing power (`consumptionOf`) and without power in the
 * last recompute — the share a rolling blackout cuts in its grid (P3-10, AP-24), or everything in a grid without a
 * working plant. Civic buildings are left out (their `no_power` pin says it). In id order.
 */
export function darkBuildings(state: GameState): number[] {
  const out: number[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || isCivicKind(b.kind)) continue;
    // Cheapest first: almost every building has power.
    if (hasResource(state.world, b, 'power') || consumptionOf(b, 'power') <= 0) continue;
    out.push(b.id);
  }
  return out;
}

/** Kinds that smoke while they work: the thermal power plants and the waste-to-energy plant. */
export type SmokeKind = Extract<BuildingKind, 'gas_plant' | 'coal_plant' | 'oil_plant' | 'waste_to_energy'>;
export const SMOKE_KINDS: readonly SmokeKind[] = ['gas_plant', 'coal_plant', 'oil_plant', 'waste_to_energy'];

export function isSmokeKind(kind: string): kind is SmokeKind {
  return (SMOKE_KINDS as readonly string[]).includes(kind);
}

/**
 * The buildings that smoke now (P3-12), in id order: a thermal plant while it feeds its grid (its tile in the
 * power layer: active, with road access and funded — power-grid.ts writes a producer's own footprint as whether it
 * works),
 * a waste-to-energy plant while it works (`facilityVisuals`). A wind turbine never smokes.
 */
export function smokeSources(state: GameState, visuals: readonly FacilityVisual[]): { id: number; kind: SmokeKind }[] {
  const wte = new Set(visuals.filter((v) => v.smoking).map((v) => v.id));
  const out: { id: number; kind: SmokeKind }[] = [];
  for (const b of state.buildings) {
    if (!isSmokeKind(b.kind)) continue;
    const works = b.kind === 'waste_to_energy' ? wte.has(b.id) : b.state === 'active' && hasResource(state.world, b, 'power');
    if (works) out.push({ id: b.id, kind: b.kind });
  }
  return out;
}
