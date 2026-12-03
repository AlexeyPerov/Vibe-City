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

import { catalogSpec, producesFor, serviceOfKind } from '../core/config/civic.ts';
import { kindStrikeFactor } from '../core/sim/funding.ts';
import { wearStageOf } from '../core/sim/wear.ts';
import { pumpPolluted, waterPollutionField } from '../core/sim/water-pollution.ts';
import { PipeCode } from '../core/world/world.ts';
import type { FacilityStatus } from '../core/contracts.ts';
import { facilityShortages, facilityStatus, type FacilityShortage } from '../core/sim/services.ts';
import { consumptionOf, hasResource } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import { isCivicKind, isUtilityKind, type BuildingKind, type CivicKind, type TileRect } from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';

/**
 * Marker kinds, in the order of `FacilityStatus` reasons; then the strike (P3-12); the utilities' own (P4-06): worn out
 * (condition below 10 %), standing in polluted water, a broken pipe beside it; `overloaded` last.
 */
export const MARKER_KINDS = ['no_road', 'no_power', 'no_water', 'unfunded', 'strike', 'worn', 'polluted', 'pipe_broken', 'overloaded'] as const;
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
  // Utilities have their own markers (`utilityVisuals`, P4-06): a civic building never has these statuses.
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

/** A utility's marker (P4-06): where it stands and what it shows. */
export interface UtilityVisual {
  id: number;
  rect: TileRect;
  marker: Extract<MarkerKind, 'worn' | 'polluted' | 'pipe_broken' | 'strike'>;
}

/** Whether a broken pipe lies on or next to (Chebyshev 1) a footprint: a water building there loses its supply. */
function brokenPipeBeside(state: GameState, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  const { width, height, pipe } = state.world;
  for (let y = Math.max(0, b.y - 1); y <= Math.min(height - 1, b.y + b.h); y++) {
    for (let x = Math.max(0, b.x - 1); x <= Math.min(width - 1, b.x + b.w); x++) if (pipe[y * width + x] === PipeCode.Broken) return true;
  }
  return false;
}

/**
 * The markers over plants and water buildings (P4-06), in id order, the first that applies: worn out (condition below
 * 10 %, P4-03), a pump or tower standing in water polluted above 512 (P4-04), a broken pipe on or next to a water
 * building (P4-05), its department on strike (power or water, P4-05). Ruins and sites carry none.
 */
export function utilityVisuals(state: GameState): UtilityVisual[] {
  const out: UtilityVisual[] = [];
  let field: Float64Array | null = null;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isUtilityKind(b.kind)) continue;
    const water = catalogSpec(b.kind)?.department === 'water';
    let marker: UtilityVisual['marker'] | null = null;
    if (wearStageOf(b) === 2) marker = 'worn';
    else if (producesFor(b.kind) === 'water' && pumpPolluted((field ??= waterPollutionField(state)), state.world.width, b)) marker = 'polluted';
    else if (water && brokenPipeBeside(state, b)) marker = 'pipe_broken';
    else if (kindStrikeFactor(state, b.kind) < 1) marker = 'strike';
    if (marker) out.push({ id: b.id, rect: { x: b.x, y: b.y, w: b.w, h: b.h }, marker });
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
