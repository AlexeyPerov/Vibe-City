// City services (GAME_DESIGN proto-2 §3.1–§3.2, P2-04): police, fire, education and health. A built
// facility serves only while it works — finished, with road access, power and water, its department
// funded — and only up to `effectiveCapacity(nominal, funding)`; upkeep is due in every status
// (finance.ts). This module turns the GameState into the plain lists of service-allocation.ts:
// facilities with their status and capacity, active R/C/I with their demand and road access.
//
// Everything here is derived (ARCHITECTURE proto-2 §2): a pure function of buildings, layers and
// funding, never saved and never touching the RNG. The month close (P2-06) allocates once after the
// utilities; the inspector and the city summary may allocate again at any time and get the same answer.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec, serviceBuildingKind } from '../config/civic.ts';
import type { FacilityStatus, ServiceAllocation } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isZoneKey, SERVICE_KINDS, type ServiceKind } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { effectiveCapacity } from './finance.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { allocate, type AllocationConsumer, type AllocationFacility } from './service-allocation.ts';
import { hasResource } from './utilities.ts';

const DEMAND = BALANCE.services.demand;

/**
 * Whether a civic building works now and, if not, the first reason (GAME_DESIGN §3.1): still being
 * built, no road connected to the highway within reach of its footprint, no power, no water (only what
 * its catalog record needs), or its department funded at 0%. For parks it says what `parkStatus` says.
 */
export function facilityStatus(state: GameState, b: Building): FacilityStatus {
  if (!isCivicKind(b.kind)) throw new TypeError(`facilityStatus: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  if (b.state !== 'active') return 'construction';
  if (spec.needs.road && !hasRoadAccess(state, b)) return 'no_road';
  if (spec.needs.power && !hasResource(state.world, b, 'power')) return 'no_power';
  if (spec.needs.water && !hasResource(state.world, b, 'water')) return 'no_water';
  if (spec.department && state.economy.funding[spec.department] <= 0) return 'unfunded';
  return 'working';
}

/**
 * Whole units of `service` an active R/C/I building needs (GAME_DESIGN §3.2): its capacity (residents
 * or jobs) times `services.demand[service][zone]`, rounded. 0 for construction, abandoned and every
 * non-R/C/I building. Education and health never change what a building needs.
 */
export function serviceDemandOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>, service: ServiceKind): number {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return 0;
  return Math.round(BALANCE.buildings.capacity[b.kind][stageKeyOf(b)] * DEMAND[service][b.kind]);
}

/** Facility side of one service building: status, catalog capacity and radius, capacity at the current funding. */
export function allocationFacility(state: GameState, b: Building): AllocationFacility {
  if (!isCivicKind(b.kind)) throw new TypeError(`allocationFacility: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  const status = facilityStatus(state, b);
  const funding = spec.department ? state.economy.funding[spec.department] : 100;
  return {
    id: b.id,
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    status,
    nominal: spec.capacity,
    effective: status === 'working' ? effectiveCapacity(spec.capacity, funding) : 0,
    radius: spec.radius,
  };
}

/** Every facility of `service` in the city, in id order (any status). */
export function serviceFacilities(state: GameState, service: ServiceKind): AllocationFacility[] {
  const kind = serviceBuildingKind(service);
  const out: AllocationFacility[] = [];
  for (const b of state.buildings) if (b.kind === kind) out.push(allocationFacility(state, b));
  return out;
}

/** Active R/C/I of the city with their geometry and road access, in id order (shared by the four services). */
function activeZoneBuildings(state: GameState): { b: Building; road: boolean }[] {
  const out: { b: Building; road: boolean }[] = [];
  for (const b of state.buildings) {
    if (b.state === 'active' && isZoneKey(b.kind)) out.push({ b, road: hasRoadAccess(state, b) });
  }
  return out;
}

function consumersOf(zone: readonly { b: Building; road: boolean }[], service: ServiceKind): AllocationConsumer[] {
  return zone.map(({ b, road }) => ({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, demand: serviceDemandOf(b, service), road }));
}

/** The allocation of one service in the city now. */
export function allocateService(state: GameState, service: ServiceKind): ServiceAllocation {
  return allocate(service, serviceFacilities(state, service), consumersOf(activeZoneBuildings(state), service));
}

/** The four allocations of one moment. */
export type CityServices = Record<ServiceKind, ServiceAllocation>;

/**
 * Allocates all four services from the current buildings, layers and funding (step 3 of the month
 * close, ARCHITECTURE §4, after the utilities are recomputed). Changes nothing.
 */
export function allocateServices(state: GameState): CityServices {
  const zone = activeZoneBuildings(state);
  const out = {} as CityServices;
  for (const service of SERVICE_KINDS) {
    out[service] = allocate(service, serviceFacilities(state, service), consumersOf(zone, service));
  }
  return out;
}

/** Share of a service's demand the city covers (weighted by demand, not by buildings); 1 with no demand. */
export function cityCoverage(a: ServiceAllocation): number {
  return a.demand === 0 ? 1 : a.served / a.demand;
}
