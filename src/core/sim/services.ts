// City services (GAME_DESIGN proto-2 §3.1–§3.2, P2-04; proto-3 §10–§12): police, fire, education and
// health. Since proto-3 P3-05 (police) and P3-06 (fire) police and fire have no places: they cover the city
// by a strength field (coverage-field.ts); fire without a road works at 0.8. Since P3-07 schools and health
// have the SC4 places within a radius from the centre of their footprint (Euclidean, flat inside): places
// follow the staff funding curve and the department's strike (`servicePlaces`), the radius the bus or
// ambulance funding curve (`serviceRadius`, AP-17). All four work without a road, power and water — they
// draw them when the networks give them, and what they lack is shown apart (`facilityShortages`); only
// construction and 0 % funding stop them (`facilityStatus`), a strike leaves 20 %. Upkeep is due in every
// status (finance.ts). This module turns the GameState into the plain lists of service-allocation.ts —
// facilities with their status, places and radius, active R/C/I with their demand (pupils, patients) and
// road access — and sums the police field over the homes (`policeCoverage`) and the fire field over the
// R/C/I (`fireCoverage`).
//
// Everything here is derived (ARCHITECTURE proto-2 §2): a pure function of buildings, layers and
// funding, never saved and never touching the RNG. The month close (P2-06) allocates once after the
// utilities; the inspector and the city summary may allocate again at any time and get the same answer.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec, serviceOfKind } from '../config/civic.ts';
import type { FacilityStatus, ServiceAllocation } from '../contracts.ts';
import type { GameState } from '../state.ts';
import {
  ALLOCATED_SERVICES,
  isAllocatedService,
  isCivicKind,
  isZoneKey,
  ZONE_KEYS,
  type AllocatedService,
  type PlaceableKind,
  type ServiceKind,
  type StageKey,
  type ZoneKey,
} from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { capacityOf } from './economy.ts';
import { coverageField, footprintStrength, type CoverageField } from './coverage-field.ts';
import { fundingEffect, fundingOf, strikeFactor, wholeUnits } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { allocate, allocationGrade, type AllocationConsumer, type AllocationFacility, type PlacesLoad } from './service-allocation.ts';
import { consumptionOf, hasResource } from './utilities.ts';

const DEMAND = BALANCE.places.demand;

/**
 * Whether a civic building works now and, if not, the first reason (GAME_DESIGN §3.1): still being
 * built, no road connected to the highway within reach of its footprint, no power, no water (only what
 * its catalog record needs: the four services need none, P3-05–P3-07), or funded at 0 % (`fundingOf`: its
 * own funding or its department's). For parks it says what `parkStatus` says.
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

/** What a finished building lacks without needing it to work: shown by its status, never stopping it. */
export type FacilityShortage = 'no_road' | 'no_power' | 'no_water';

/**
 * What a finished civic building that works without them lacks now (GAME_DESIGN proto-3 §10–§13: police,
 * fire, schools and health work without a road, power and water, waste plants without water, "the status shows
 * the shortage"): no road connected to the highway within reach, no power or no water it would draw
 * (`consumptionOf`). A need of its catalog record is not listed here — missing, it stops the building
 * (`facilityStatus`), and a stopped building lists nothing. Empty while it is being built.
 */
export function facilityShortages(state: GameState, b: Building): FacilityShortage[] {
  if (!isCivicKind(b.kind) || b.state !== 'active') return [];
  const { needs } = placeableSpec(b.kind);
  // A building a need of its record stops (a recycling centre without power, P3-09) says so by its status alone.
  if ((needs.road || needs.power || needs.water) && facilityStatus(state, b) !== 'working' && facilityStatus(state, b) !== 'unfunded') return [];
  const out: FacilityShortage[] = [];
  if (!needs.road && !hasRoadAccess(state, b)) out.push('no_road');
  if (!needs.power && consumptionOf(b, 'power') > 0 && !hasResource(state.world, b, 'power')) out.push('no_power');
  if (!needs.water && consumptionOf(b, 'water') > 0 && !hasResource(state.world, b, 'water')) out.push('no_water');
  return out;
}

/**
 * Places of a school or health kind (GAME_DESIGN proto-3 §12) at staff funding `funding` and strike factor
 * `strike`: `floor(places · fundingEffect · strike)` — the `places` curve (AP-17: +9.4 % at 110 %, +10 % at
 * 120 %), 20 % on strike (GAME_DESIGN §3). 0 for every other kind (police and fire have none, P3-05, P3-06).
 */
export function servicePlaces(kind: PlaceableKind, funding: number, strike = 1): number {
  const { places } = placeableSpec(kind);
  return places > 0 ? wholeUnits(places, fundingEffect(kind, funding) * strike) : 0;
}

/**
 * Radius of a school or health kind at bus or ambulance funding `fleetFunding` (GAME_DESIGN proto-3 §3, §12):
 * the catalog radius times the `fleet` curve (AP-17: half at 50 %, +10 % at 120 %), in tiles from the centre
 * of the footprint, snapped to millionths (exact comparisons, `withinRadius`). A strike leaves it alone: it
 * cuts the places. 0 for kinds without buses or ambulances.
 */
export function serviceRadius(kind: PlaceableKind, fleetFunding: number): number {
  const spec = placeableSpec(kind);
  if (spec.fleetShare <= 0 || spec.radius <= 0) return 0;
  return Math.round(spec.radius * fundingEffect(kind, fleetFunding, 'fleet') * 1e6) / 1e6;
}

type DemandTable = Record<AllocatedService, Record<ZoneKey, Record<StageKey, number>>>;

/** `serviceDemandOf` of an active building by service, zone and stage, computed once (P2-13: a month close asks ~40 000 times on 128×128). */
const DEMAND_TABLE: DemandTable = (() => {
  const capacity = BALANCE.buildings.capacity;
  const out = {} as DemandTable;
  for (const service of ALLOCATED_SERVICES) {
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
 * Whole units of an allocated `service` an active R/C/I building needs (GAME_DESIGN §3.2): its capacity
 * (residents or jobs) times `places.demand[service][zone]` (pupils, patients a resident: AP-22), rounded. 0
 * for construction, abandoned and every non-R/C/I building. Education and health never change what a
 * building needs.
 */
export function serviceDemandOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>, service: AllocatedService): number {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return 0;
  return DEMAND_TABLE[service][b.kind][stageKeyOf(b)];
}

/**
 * Facility side of one building of an allocated service: status, catalog places, places at its staff
 * funding without and with its department's strike (`servicePlaces`), and its radius — at its bus or
 * ambulance funding while it works (`serviceRadius`), the catalog radius while it does not (who it would
 * reach: their gap is `not_working`, as police and fire name stopped stations at their catalog strength).
 */
export function allocationFacility(state: GameState, b: Building): AllocationFacility {
  if (!isCivicKind(b.kind)) throw new TypeError(`allocationFacility: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  const service = spec.service;
  if (!isAllocatedService(service)) throw new TypeError(`allocationFacility: a ${b.kind} has no places`);
  const status = facilityStatus(state, b);
  const working = status === 'working';
  const funding = fundingOf(state, b);
  return {
    id: b.id,
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    status,
    nominal: spec.places,
    places: working ? servicePlaces(b.kind, funding) : 0,
    effective: working ? servicePlaces(b.kind, funding, strikeFactor(state, service)) : 0,
    radius: working ? serviceRadius(b.kind, b.fleetFunding) : spec.radius,
  };
}

/** Every facility of an allocated `service` in the city — every kind that provides it — in id order (any status). */
export function serviceFacilities(state: GameState, service: AllocatedService): AllocationFacility[] {
  const out: AllocationFacility[] = [];
  for (const b of state.buildings) if (serviceOfKind(b.kind) === service) out.push(allocationFacility(state, b));
  return out;
}

/** Active R/C/I of the city with their geometry and road access, in id order (shared by the allocated services). */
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
 * the allocated services share one list of objects (P2-13); the next call rewrites the demands.
 */
function consumersOf(zone: ZoneConsumers, service: AllocatedService): AllocationConsumer[] {
  const table = DEMAND_TABLE[service];
  const { consumers, zones, stages } = zone;
  for (let k = 0; k < consumers.length; k++) consumers[k]!.demand = table[zones[k]!][stages[k]!];
  return consumers;
}

/**
 * The consumers of `service` in the city now — every active R/C/I with its geometry, road access and
 * demand of that service, in id order: the list `allocateService` allocates to (a fresh copy).
 */
export function serviceConsumers(state: GameState, service: AllocatedService): AllocationConsumer[] {
  return consumersOf(activeZoneBuildings(state), service);
}

/** The allocation of one allocated service in the city now. */
export function allocateService(state: GameState, service: AllocatedService): ServiceAllocation {
  return allocate(service, serviceFacilities(state, service), consumersOf(activeZoneBuildings(state), service));
}

/** The allocations of one moment: education and health (police and fire have no places since P3-05, P3-06). */
export type CityServices = Record<AllocatedService, ServiceAllocation>;

/**
 * Allocates the allocated services from the current buildings, layers and funding (step 3 of the month
 * close, ARCHITECTURE §4, after the utilities are recomputed). Changes nothing.
 */
export function allocateServices(state: GameState): CityServices {
  const zone = activeZoneBuildings(state);
  const out = {} as CityServices;
  for (const service of ALLOCATED_SERVICES) {
    out[service] = allocate(service, serviceFacilities(state, service), consumersOf(zone, service));
  }
  return out;
}

/** Share of a service's demand the city covers (weighted by demand, not by buildings); 1 with no demand. */
export function cityCoverage(a: ServiceAllocation): number {
  return a.demand === 0 ? 1 : a.served / a.demand;
}

/**
 * The places grade of schools or health now (P3-07): places of the working buildings without the strike,
 * their users and `placesGrade` — from `services` when the caller has the allocations of the moment.
 */
export function serviceGrade(state: GameState, service: AllocatedService, services?: CityServices): PlacesLoad {
  return allocationGrade(services?.[service] ?? allocateService(state, service));
}

// ---------------------------------------------------------------- police (P3-05)

/** The police field over the homes of the city now: residents by the strength on their homes. */
export interface PoliceCoverage {
  /** Residents of the active homes (R). */
  residents: number;
  /** Of them, living where the field reaches (strength > 0)… */
  reached: number;
  /** …and where it suppresses all it can (strength ≥ `crime.suppression.full`: the most police does, AP-05). */
  protected: number;
}

/** `policeCoverage` of the city now, from the police field of the moment (or `field`). */
export function policeCoverage(state: GameState, field: CoverageField = coverageField(state, 'police')): PoliceCoverage {
  const full = BALANCE.crime.suppression.full;
  const out: PoliceCoverage = { residents: 0, reached: 0, protected: 0 };
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R') continue;
    const residents = capacityOf('R', stageKeyOf(b));
    const s = footprintStrength(field, b);
    out.residents += residents;
    if (s > 0) out.reached += residents;
    if (s >= full) out.protected += residents;
  }
  return out;
}

/** Police's coverage figure: the share of residents at full suppression (PLAN proto-3 §6), 1 without residents. */
export function policeShare(c: PoliceCoverage): number {
  return c.residents === 0 ? 1 : c.protected / c.residents;
}

// ---------------------------------------------------------------- fire (P3-06)

/** The fire field over the active R/C/I of the city now: buildings and their people by the strength on them. */
export interface FireCoverage {
  /** Active R/C/I buildings. */
  buildings: number;
  /** Of them, where the field reaches (strength > 0: a fire may be put out)… */
  reached: number;
  /** …and in fire cover: strength ≥ `fire.covered` (50, the edge of a station at 100 %; PLAN proto-3 §6). */
  covered: number;
  /** Residents and jobs of all of them, and of those in fire cover. */
  people: number;
  coveredPeople: number;
}

/** `fireCoverage` of the city now, from the fire field of the moment (or `field`). */
export function fireCoverage(state: GameState, field: CoverageField = coverageField(state, 'fire')): FireCoverage {
  const covered = BALANCE.fire.covered;
  const out: FireCoverage = { buildings: 0, reached: 0, covered: 0, people: 0, coveredPeople: 0 };
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const people = capacityOf(b.kind, stageKeyOf(b));
    const s = footprintStrength(field, b);
    out.buildings += 1;
    out.people += people;
    if (s > 0) out.reached += 1;
    if (s >= covered) {
      out.covered += 1;
      out.coveredPeople += people;
    }
  }
  return out;
}

/** Fire's coverage figure: the share of active R/C/I in fire cover (PLAN proto-3 §6), 1 without any. */
export function fireShare(c: FireCoverage): number {
  return c.buildings === 0 ? 1 : c.covered / c.buildings;
}

/**
 * Coverage 0..1 of any service in the city now — the one figure the services window, the autoplayer and
 * the balance tools compare: an allocated service's share of demand served (`cityCoverage`, from
 * `services` when the caller has them), police's share of residents at full suppression (`policeShare`),
 * fire's share of R/C/I in fire cover (`fireShare`).
 */
export function serviceCoverage(state: GameState, service: ServiceKind, services?: CityServices): number {
  if (service === 'police') return policeShare(policeCoverage(state));
  if (service === 'fire') return fireShare(fireCoverage(state));
  return cityCoverage(services?.[service] ?? allocateService(state, service));
}
