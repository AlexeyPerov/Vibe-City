// City services (GAME_DESIGN proto-2 §3.1–§3.2, P2-04): police, fire, education and health. A built
// facility serves only while it works — finished, with road access, power and water, funded above 0 % —
// and only up to `serviceCapacity`: its bridge capacity times its funding curve (proto-3 P3-02:
// `fundingEffect` of its own funding) times the strike factor of its department; upkeep is due in every
// status (finance.ts). This module turns the GameState into the plain lists of service-allocation.ts:
// facilities with their status and capacity, active R/C/I with their demand and road access.
//
// Everything here is derived (ARCHITECTURE proto-2 §2): a pure function of buildings, layers and
// funding, never saved and never touching the RNG. The month close (P2-06) allocates once after the
// utilities; the inspector and the city summary may allocate again at any time and get the same answer.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec, serviceOfKind } from '../config/civic.ts';
import type { FacilityStatus, ServiceAllocation } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isZoneKey, SERVICE_KINDS, ZONE_KEYS, type PlaceableKind, type ServiceKind, type StageKey, type ZoneKey } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { fundingEffect, fundingOf, strikeFactor, wholeUnits } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { allocate, type AllocationConsumer, type AllocationFacility } from './service-allocation.ts';
import { hasResource } from './utilities.ts';

const DEMAND = BALANCE.services.demand;

/**
 * Whether a civic building works now and, if not, the first reason (GAME_DESIGN §3.1): still being
 * built, no road connected to the highway within reach of its footprint, no power, no water (only what
 * its catalog record needs), or funded at 0 % (`fundingOf`: its own funding or its department's). For
 * parks it says what `parkStatus` says.
 */
export function facilityStatus(state: GameState, b: Building): FacilityStatus {
  if (!isCivicKind(b.kind)) throw new TypeError(`facilityStatus: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  if (b.state !== 'active') return 'construction';
  if (spec.needs.road && !hasRoadAccess(state, b)) return 'no_road';
  if (spec.needs.power && !hasResource(state.world, b, 'power')) return 'no_power';
  if (spec.needs.water && !hasResource(state.world, b, 'water')) return 'no_water';
  if (spec.department && fundingOf(state, b) <= 0) return 'unfunded';
  return 'working';
}

/**
 * Capacity of a service kind in the proto-2 allocation (bridge until P3-05–P3-07) at staff funding
 * `funding` and strike factor `strike`: `floor(capacity · fundingEffect · strike)` — +10 % at most above
 * 100 %, 20 % of it on strike (GAME_DESIGN §3).
 */
export function serviceCapacity(kind: PlaceableKind, funding: number, strike = 1): number {
  return wholeUnits(placeableSpec(kind).capacity, fundingEffect(kind, funding) * strike);
}

type DemandTable = Record<ServiceKind, Record<ZoneKey, Record<StageKey, number>>>;

/** `serviceDemandOf` of an active building by service, zone and stage, computed once (P2-13: a month close asks ~40 000 times on 128×128). */
const DEMAND_TABLE: DemandTable = (() => {
  const capacity = BALANCE.buildings.capacity;
  const out = {} as DemandTable;
  for (const service of SERVICE_KINDS) {
    const byZone = {} as Record<ZoneKey, Record<StageKey, number>>;
    for (const zone of ZONE_KEYS) {
      const c = capacity[zone];
      const d = DEMAND[service][zone];
      byZone[zone] = { 1: Math.round(c[1] * d), 2: Math.round(c[2] * d), 3: Math.round(c[3] * d), big: Math.round(c.big * d) };
    }
    out[service] = byZone;
  }
  return out;
})();

/**
 * Whole units of `service` an active R/C/I building needs (GAME_DESIGN §3.2): its capacity (residents
 * or jobs) times `services.demand[service][zone]`, rounded. 0 for construction, abandoned and every
 * non-R/C/I building. Education and health never change what a building needs.
 */
export function serviceDemandOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>, service: ServiceKind): number {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return 0;
  return DEMAND_TABLE[service][b.kind][stageKeyOf(b)];
}

/**
 * Facility side of one service building: status, catalog capacity and radius, capacity at its funding and
 * its department's strike (`serviceCapacity`).
 */
export function allocationFacility(state: GameState, b: Building): AllocationFacility {
  if (!isCivicKind(b.kind)) throw new TypeError(`allocationFacility: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  const status = facilityStatus(state, b);
  const service = spec.service;
  return {
    id: b.id,
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    status,
    nominal: spec.capacity,
    effective: status === 'working' && service ? serviceCapacity(b.kind, fundingOf(state, b), strikeFactor(state, service)) : 0,
    radius: spec.reach,
  };
}

/** Every facility of `service` in the city — every kind that provides it — in id order (any status). */
export function serviceFacilities(state: GameState, service: ServiceKind): AllocationFacility[] {
  const out: AllocationFacility[] = [];
  for (const b of state.buildings) if (serviceOfKind(b.kind) === service) out.push(allocationFacility(state, b));
  return out;
}

/** Active R/C/I of the city with their geometry and road access, in id order (shared by the four services). */
interface ZoneConsumers {
  /** One consumer per building; `demand` is set for the service being allocated. */
  consumers: AllocationConsumer[];
  /** Zone and stage of each consumer: its demand is looked up per service. */
  zones: ZoneKey[];
  stages: StageKey[];
}

function activeZoneBuildings(state: GameState): ZoneConsumers {
  const consumers: AllocationConsumer[] = [];
  const zones: ZoneKey[] = [];
  const stages: StageKey[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    consumers.push({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, demand: 0, road: hasRoadAccess(state, b) });
    zones.push(b.kind);
    stages.push(stageKeyOf(b));
  }
  return { consumers, zones, stages };
}

/**
 * The consumer list with the demands of `service`. `allocate` only reads its input during the call, so
 * the four services share one list of objects (P2-13); the next call rewrites the demands.
 */
function consumersOf(zone: ZoneConsumers, service: ServiceKind): AllocationConsumer[] {
  const table = DEMAND_TABLE[service];
  const { consumers, zones, stages } = zone;
  for (let k = 0; k < consumers.length; k++) consumers[k]!.demand = table[zones[k]!][stages[k]!];
  return consumers;
}

/**
 * The consumers of `service` in the city now — every active R/C/I with its geometry, road access and
 * demand of that service, in id order: the list `allocateService` allocates to (a fresh copy).
 */
export function serviceConsumers(state: GameState, service: ServiceKind): AllocationConsumer[] {
  return consumersOf(activeZoneBuildings(state), service);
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
