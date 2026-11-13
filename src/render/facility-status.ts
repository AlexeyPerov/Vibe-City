// What a civic building shows above itself (P2-08): a marker when it does not work — no road, no
// power, no water, its department unfunded — or works at full capacity while people it reaches go
// short (overloaded). Pure functions of the state and of the simulation's own derived data (service
// allocation, the month's waste report): no formula of their own (GAME_DESIGN §7 — the inspector
// and the city summary of P2-11 read the same data). Babylon-free.

import { placeableSpec } from '../core/config/civic.ts';
import type { FacilityStatus, ServiceAllocation, WasteMassReport } from '../core/contracts.ts';
import { footprintsDistance } from '../core/sim/service-allocation.ts';
import { facilityStatus, type CityServices } from '../core/sim/services.ts';
import type { GameState } from '../core/state.ts';
import { isCivicKind, SERVICE_KINDS, type CivicKind, type TileRect } from '../core/types.ts';

/** Marker kinds, in the order of `FacilityStatus` reasons; `overloaded` last. */
export const MARKER_KINDS = ['no_road', 'no_power', 'no_water', 'unfunded', 'overloaded'] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

/** The marker of a facility: its first reason not to work, `overloaded` when it works at its limit; none while built. */
export function markerOf(status: FacilityStatus, overloaded: boolean): MarkerKind | null {
  if (status === 'construction') return null;
  if (status !== 'working') return status;
  return overloaded ? 'overloaded' : null;
}

export interface FacilityVisual {
  id: number;
  kind: CivicKind;
  rect: TileRect;
  status: FacilityStatus;
  marker: MarkerKind | null;
  /** A working incinerator: smoke from its stack (art/vfx.png). */
  smoking: boolean;
}

/**
 * Service facilities that give all they can and still leave short a consumer within their radius
 * (`over_capacity` gap, GAME_DESIGN §3.2): the facility is the bottleneck, not the distance.
 */
export function overloadedServices(state: GameState, services: CityServices): Set<number> {
  const out = new Set<number>();
  for (const service of SERVICE_KINDS) addOverloaded(state, services[service], out);
  return out;
}

function addOverloaded(state: GameState, a: ServiceAllocation, out: Set<number>): void {
  const short = a.consumers.filter((c) => c.gap === 'over_capacity').map((c) => state.buildingIndex.get(c.id)).filter((b) => b !== undefined);
  if (short.length === 0) return;
  for (const f of a.facilities) {
    if (f.status !== 'working' || f.effective <= 0 || f.served < f.effective) continue;
    const b = state.buildingIndex.get(f.id);
    if (!b || !isCivicKind(b.kind)) continue;
    const radius = placeableSpec(b.kind).radius;
    if (short.some((c) => footprintsDistance(b, c) <= radius)) out.add(f.id);
  }
}

/**
 * Waste plants that ran at their capacity in the last closed month while waste stayed on the streets
 * with road access (`unprocessed` of the mass report): more of that kind would have helped.
 */
export function overloadedWastePlants(state: GameState, report: WasteMassReport | null): Set<number> {
  const out = new Set<number>();
  if (!report || report.unprocessed <= 0) return out;
  const recyclingFull = report.recyclingCapacity > 0 && report.recycled >= report.recyclingCapacity;
  const burningFull = report.incinerationCapacity > 0 && report.burned >= report.incinerationCapacity;
  for (const b of state.buildings) {
    if ((b.kind === 'recycling_center' && recyclingFull) || (b.kind === 'incinerator' && burningFull)) out.add(b.id);
  }
  return out;
}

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
      marker: markerOf(status, overloaded.has(b.id)),
      smoking: b.kind === 'incinerator' && status === 'working',
    });
  }
  return out;
}
