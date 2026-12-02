// What the inspector says about one object (GAME_DESIGN proto-2 §7, P2-11): a home or a workplace, a
// civic building, a park, a landfill tile. Every number comes from the functions the simulation itself
// runs — the service allocation, the police field and `cityCrime` (proto-3 P3-05), the fire field and the
// fire hazard (P3-06), `cityRisks`, the
// indicator targets, `streetWastePressure`, the park field, the landfill intake and decomposition,
// `densityAllows` — so the inspector, the maps and the city summary never use a formula of their own.
// Pure and read-only: derived data, never saved, no RNG.

import { BALANCE } from '../config/balance.ts';
import { burnsWaste, catalogSpec, placeableSpec } from '../config/civic.ts';
import type { CoverageGap, FacilityStatus, ServiceAllocation, WasteMassReport } from '../contracts.ts';
import type { GameState } from '../state.ts';
import {
  ALLOCATED_SERVICES,
  densityOf,
  isCivicKind,
  SERVICE_KINDS,
  ZoneType,
  zoneKeyOf,
  type CivicKind,
  type Density,
  type Department,
  type ServiceKind,
  type TileIndex,
  type TileRect,
} from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { landfillCellAt } from '../world/waste-store.ts';
import { capacityOf } from './economy.ts';
import { buildingUpkeepOf, effectiveCapacity, roundMoney } from './finance.ts';
import { fundingOf } from './funding.ts';
import { densityAllows, hasRoadAccess, MERGE_DENSITY } from './growth-rules.ts';
import { edgeDistance, edgeSourceBox } from './edge-field.ts';
import { isParkBuilding, parkCap, parkEffectAt, parkEffectOf, parkFields, parkTermOf, parksNeglected } from './parks.ts';
import { facilityGrade, withinRadius } from './service-allocation.ts';
import { ordinanceFactor } from './ordinances.ts';
import { coverageField, coverageSource, footprintStrength, sourceStrengthAt, stationFactor, type CoverageField, type CoverageService } from './coverage-field.ts';
import { baseFlammability, extinguishChance, fireHazard, hotspotOf, type FireHazard, type Hotspot } from './fires.ts';
import { allocateServices, allocationFacility, facilityShortages, facilityStatus, type CityServices, type FacilityShortage } from './services.ts';
import { cityCrime, cityRisks, criminality, educationTarget, healthTarget, suppression, unemploymentCrime, wasteHealthExtra, type BuildingRisk, type CityCrime } from './social.ts';
import { hasResource } from './utilities.ts';
import { strikeFactor } from './funding.ts';
import { penaltyRamp } from './social-field.ts';
import { streetWastePressure } from './waste-effects.ts';
import { landfillDecay, landfillIntakePerTile, recyclingEffect } from './waste.ts';
import { waterPollutionAt } from './water-pollution.ts';

const L = BALANCE.sanitation.landfill;
/** `monthsToEmpty` gives up past this (a full tile empties in ~10 years: `landfillDecay`). */
export const EMPTY_HORIZON_MONTHS = 1200;

/**
 * What one moment of the city gives every diagnostic: the allocations of education and health, the police
 * field and the city's crime (P3-05), the fire field and the fire hazard (P3-06), and the risks of R/C/I.
 */
export interface DiagnosticsContext {
  services: CityServices;
  /** The police coverage field of the moment. */
  police: CoverageField;
  /** `cityCrime` of the moment: crime by building, before the police, the strength on each footprint. */
  crime: CityCrime;
  /** The fire coverage field of the moment. */
  fire: CoverageField;
  /** Flammability of every finished building, hot tiles and hotspots (`fireHazard`). */
  hazard: FireHazard;
  /** `cityRisks` with street waste (maps, inspector), by building id. */
  risks: Map<number, BuildingRisk>;
}

/** Allocates the services (unless the caller has them), the fields, crime, the fire hazard and the risks once, for any number of questions. */
export function diagnosticsContext(state: GameState, services: CityServices = allocateServices(state)): DiagnosticsContext {
  const police = coverageField(state, 'police');
  const crime = cityCrime(state, police);
  const fire = coverageField(state, 'fire');
  const hazard = fireHazard(state);
  const risks = new Map<number, BuildingRisk>();
  for (const r of cityRisks(state, { crime, fire, hazard })) risks.set(r.id, r);
  return { services, police, crime, fire, hazard, risks };
}

/** The field of a field service in `ctx`. */
export function fieldOf(ctx: DiagnosticsContext, service: CoverageService): CoverageField {
  return service === 'police' ? ctx.police : ctx.fire;
}

/** Residents of an active R building, jobs of an active C or I; 0 for anything else. */
export function peopleOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>): number {
  if (b.state !== 'active') return 0;
  return b.kind === 'R' || b.kind === 'C' || b.kind === 'I' ? capacityOf(b.kind, stageKeyOf(b)) : 0;
}

/** Share of the service shortage penalties now (social-field.ts): the population ramp. */
export interface ShortageView {
  factor: number;
  /** 0 up to 1 000 residents, 1 from 5 000. */
  ramp: number;
}

export function shortageView(state: Pick<GameState, 'stats'>): ShortageView {
  const ramp = penaltyRamp(state.stats.population);
  return { factor: ramp, ramp };
}

// ---------------------------------------------------------------- homes and workplaces

/** One service as one building gets it. */
export interface BuildingService {
  service: ServiceKind;
  /** Units it needs (0: not a consumer of this service, like shops for the schools; police and fire: always 0, no places). */
  demand: number;
  served: number;
  /**
   * Effect coverage 0..1 — what education and health read (P2-D19); police: the share of the most it
   * suppresses (`suppression(strength) / max`); fire: the share of the most it puts out
   * (`extinguishChance(strength) / max`).
   */
  coverage: number;
  /**
   * Why it is not fully served; `not_needed` when it has no demand. Police and fire: `none` where the field
   * reaches it, `not_working` where only stations that do not work would, `out_of_range` otherwise.
   */
  gap: CoverageGap | 'not_needed';
  /** No demand, but a working facility reaches it (its effect coverage is 1); police and fire: the field reaches it. */
  reached: boolean;
  /** Police and fire: the strength of the field on the footprint (mean of the tiles); `null` for the allocated services. */
  strength: number | null;
}

function consumerOf(a: ServiceAllocation, id: number) {
  let lo = 0;
  let hi = a.consumers.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = a.consumers[mid]!;
    if (c.id === id) return c;
    if (c.id < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/**
 * Whether a building of `service` that does not work (being built, unfunded) would reach `b` at its catalog
 * strength: why a building without police or fire strength has none.
 */
function stoppedStationReaches(state: GameState, service: CoverageService, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  for (const f of state.buildings) {
    if (!isCivicKind(f.kind) || placeableSpec(f.kind).service !== service || facilityStatus(state, f) === 'working') continue;
    const nominal = coverageSource(f.kind, f, 1, f.id);
    if (!nominal) continue;
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (sourceStrengthAt(nominal, x, y) > 0) return true;
  }
  return false;
}

/** Police as building `b` gets it: the field's strength on its footprint and the share of crime it prevents. */
function policeService(state: GameState, ctx: DiagnosticsContext, b: Building): BuildingService {
  const strength = ctx.crime.strength.get(b.id) ?? footprintStrength(ctx.police, b);
  const reached = strength > 0;
  const gap: CoverageGap = reached ? 'none' : stoppedStationReaches(state, 'police', b) ? 'not_working' : 'out_of_range';
  const max = BALANCE.crime.suppression.max;
  return { service: 'police', demand: 0, served: 0, coverage: suppression(strength) / max, gap, reached, strength };
}

/** Fire as building `b` gets it (P3-06): the field's strength on its footprint and the share of fires it puts out. */
function fireService(state: GameState, ctx: DiagnosticsContext, b: Building): BuildingService {
  const strength = footprintStrength(ctx.fire, b);
  const reached = strength > 0;
  const gap: CoverageGap = reached ? 'none' : stoppedStationReaches(state, 'fire', b) ? 'not_working' : 'out_of_range';
  const max = BALANCE.fire.extinguish.max;
  return { service: 'fire', demand: 0, served: 0, coverage: extinguishChance(strength) / max, gap, reached, strength };
}

/** The four services of an active R/C/I building. */
export function buildingServices(state: GameState, ctx: DiagnosticsContext, b: Building): BuildingService[] {
  const id = b.id;
  return SERVICE_KINDS.map((service) => {
    if (service === 'police') return policeService(state, ctx, b);
    if (service === 'fire') return fireService(state, ctx, b);
    const a = ctx.services[service];
    const c = consumerOf(a, id);
    if (c) return { service, demand: c.demand, served: c.served, coverage: c.coverage, gap: c.gap, reached: false, strength: null };
    const reached = a.reached.includes(id);
    return { service, demand: 0, served: 0, coverage: reached ? 1 : 0, gap: 'not_needed', reached, strength: null };
  });
}

/** Density of a lot or footprint (its lowest tile) and what it allows (GAME_DESIGN §1). */
export interface DensityLimit {
  density: Density;
  /** Highest stage it allows, 0 for `none`. */
  maxStage: number;
  /** Four high lots in a square may merge into 2×2. */
  merge: boolean;
  /** The building stands above it (a lowered density): it keeps its stage but does not grow. */
  above: boolean;
}

export function densityLimit(state: GameState, rect: TileRect, b: Building | null = null): DensityLimit {
  const { world } = state;
  let lowest = 3;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) lowest = Math.min(lowest, world.density[y * world.width + x] ?? 0);
  }
  const density = densityOf(lowest) ?? 'none';
  const maxStage = density === 'none' ? 0 : BALANCE.density.maxStage[density];
  const above = b !== null && b.state !== 'construction' && !densityAllows(density, stageKeyOf(b));
  return { density, maxStage, merge: density === MERGE_DENSITY, above };
}

/** A building's street backlog and what it costs (GAME_DESIGN §5.1). */
export interface BacklogView {
  units: number;
  /** Harmless units per building. */
  free: number;
  /** Penalties of the units above `free` (`streetWastePressure`): desirability and health ≤ 0, fire risk ≥ 0. */
  desirability: number;
  health: number;
  fireRisk: number;
  /** The building has a road to the highway: its waste can be collected. */
  reachable: boolean;
}

export function backlogOf(state: GameState, b: Building): BacklogView {
  const p = streetWastePressure(b.waste);
  return {
    units: b.waste,
    free: BALANCE.waste.street.freePerBuilding,
    desirability: p.desirability,
    health: p.health,
    fireRisk: p.fireRisk,
    reachable: hasRoadAccess(state, b),
  };
}

/**
 * Where a building's crime comes from (GAME_DESIGN proto-3 §10, AP-05, AP-06; the inspector, P3-14) — the terms of
 * `cityCrime`. A home breeds its own: criminality by its education plus the unemployment points, times the
 * ordinances, on the index scale (`crime.fullScale` % = 100); a shop or factory carries the mean of the homes within
 * `crime.district` tiles. Then the police strength on its footprint prevents a share of it.
 */
export interface CrimeBreakdown {
  source: 'home' | 'district';
  /** Home: criminality percent of its residents by its education (`criminality`), and the education it reads. */
  criminality: number | null;
  education: number | null;
  /** Home: percentage points the city's unemployment adds (`unemploymentCrime`). */
  unemployment: number | null;
  /** `ordinanceFactor(state, 'crime')`. */
  ordinance: number;
  /** Index before the police (a home's own, a workplace's district mean), unrounded. */
  raw: number;
  /** Police strength on the footprint, and the share of crime it prevents (0..`crime.suppression.max`). */
  strength: number;
  prevented: number;
  /** Crime 0..100 after the police: what the maps and the risks read. */
  crime: number;
}

/** Where a building's flammability comes from (P3-06; the inspector, P3-14): the terms of `flammabilityOf`. */
export interface FlammabilityBreakdown {
  /** By kind and stage (`fire.flammability`). */
  base: number;
  /** Street waste above the harmless backlog adds this many points (before the factors). */
  waste: number;
  /** It gets no water: × `fire.noWater`. */
  noWater: boolean;
  abandoned: boolean;
  /** `ordinanceFactor(state, 'flammability')`. */
  ordinance: number;
  /** Flammability now, 0..`fire.max`, whole (the inspector's value). */
  total: number;
  /** Fire strength on the footprint and the share of fires it puts out. */
  strength: number;
  putOut: number;
}

/** The crime terms of an active R/C/I (`null` otherwise), from the `cityCrime` of `ctx`. */
export function crimeBreakdown(state: GameState, ctx: DiagnosticsContext, b: Building): CrimeBreakdown | null {
  const raw = ctx.crime.raw.get(b.id);
  const crime = ctx.crime.byId.get(b.id);
  if (raw === undefined || crime === undefined) return null;
  const strength = ctx.crime.strength.get(b.id) ?? 0;
  const home = b.kind === 'R';
  return {
    source: home ? 'home' : 'district',
    criminality: home ? criminality(b.education) : null,
    education: home ? b.education : null,
    unemployment: home ? unemploymentCrime(state.stats.unemployment) : null,
    ordinance: ctx.crime.ordinance,
    raw,
    strength,
    prevented: suppression(strength),
    crime,
  };
}

/** The flammability terms of a finished building (`null` while it is being built), from `ctx`'s hazard and fire field. */
export function flammabilityBreakdown(state: GameState, ctx: DiagnosticsContext, b: Building): FlammabilityBreakdown | null {
  if (b.state === 'construction') return null;
  const F = BALANCE.fire;
  const backlog = backlogOf(state, b);
  const strength = footprintStrength(ctx.fire, b);
  return {
    base: baseFlammability(b),
    waste: backlog.units > backlog.free ? backlog.fireRisk * F.wastePerPoint : 0,
    noWater: !hasResource(state.world, b, 'water'),
    abandoned: b.state === 'abandoned',
    ordinance: ordinanceFactor(state, 'flammability'),
    total: Math.round(ctx.hazard.flammability.get(b.id) ?? 0),
    strength,
    putOut: extinguishChance(strength),
  };
}

/** The proto-2 view of a home or workplace. */
export interface ZoneDiagnostics {
  /** The four services while active; empty otherwise. */
  services: BuildingService[];
  /** 0..100 while active, `null` otherwise; fire risk includes the street backlog's share. */
  crime: number | null;
  fireRisk: number | null;
  /** Flammability 0–255 now (P3-06, street backlog included), whole; `null` while it is being built. */
  flammability: number | null;
  /** The fire hotspot its footprint lies in, if any (P3-06). */
  hotspot: Hotspot | null;
  /** Where its crime comes from (P3-14); `null` unless active. */
  crimeParts: CrimeBreakdown | null;
  /** Where its flammability comes from (P3-14); `null` while it is being built. */
  fireParts: FlammabilityBreakdown | null;
  /** R only, while active: the value and the target it moves to each month. */
  education: { value: number; target: number } | null;
  health: { value: number; target: number } | null;
  backlog: BacklogView;
  density: DensityLimit;
}

export function zoneDiagnostics(state: GameState, ctx: DiagnosticsContext, b: Building): ZoneDiagnostics {
  const active = b.state === 'active';
  const services = active ? buildingServices(state, ctx, b) : [];
  const risk = ctx.risks.get(b.id);
  const cover = (s: ServiceKind): number => services.find((x) => x.service === s)?.coverage ?? 0;
  const home = active && b.kind === 'R';
  const pollution = state.world.pollution[b.y * state.world.width + b.x] ?? 0;
  return {
    services,
    crime: risk?.crime ?? null,
    fireRisk: risk?.fireRisk ?? null,
    flammability: b.state === 'construction' ? null : Math.round(ctx.hazard.flammability.get(b.id) ?? 0),
    hotspot: b.state === 'construction' ? null : hotspotOf(ctx.hazard, b),
    crimeParts: active ? crimeBreakdown(state, ctx, b) : null,
    fireParts: flammabilityBreakdown(state, ctx, b),
    education: home ? { value: b.education, target: educationTarget(cover('education')) } : null,
    health: home ? { value: b.health, target: healthTarget(cover('health'), pollution, wasteHealthExtra(b), ordinanceFactor(state, 'healthTarget'), waterPollutionAt(state, b.x, b.y)) } : null,
    backlog: backlogOf(state, b),
    density: densityLimit(state, b, b),
  };
}

// ---------------------------------------------------------------- civic buildings

/** A civic building at work: status, funding, capacity and, for services, its load and reach. */
export interface FacilityDiagnostics {
  kind: CivicKind;
  status: FacilityStatus;
  /** What a working building that does not need them lacks: road, power, water (police, fire: P3-05, P3-06). */
  shortages: FacilityShortage[];
  department: Department | null;
  funding: number;
  /** Upkeep a month at the current funding, and at 100%. */
  upkeep: number;
  upkeepFull: number;
  /**
   * Capacity at 100% funding and now (0 unless working), in the service's units or the waste plant's.
   * Police and fire: strength at the centre of its field (P3-05, P3-06), at 100 % and now (funding curve,
   * strike and, for fire, the road factor). Schools and health: places at 100 % and this month (staff
   * funding curve and strike, P3-07). Waste (P3-09): residents a recycling centre serves, units a month the
   * waste-to-energy plant burns, both × funding (linear).
   */
  nominal: number;
  effective: number;
  /**
   * 0 for parks' own rule (see `ParkDiagnostics`) and waste plants. Police and fire: the radius of their
   * field now; schools and health: the radius they take pupils or patients from at their bus or ambulance
   * funding (P3-07) — tiles from the centre (Euclidean), one decimal.
   */
  radius: number;
  service: ServiceKind | null;
  /** Schools and health: units it serves now (`null` for other kinds). */
  served: number | null;
  /** Schools and health: demand of the consumers with a road within its radius, and what of it is unserved. */
  demandInReach: number | null;
  unservedInReach: number | null;
  /**
   * Schools and health (P3-07): its places without the strike, its users (what it serves plus its share of
   * the demand unmet in its radius) and its grade 0–5 (`facilityGrade`); `null` for other kinds or while it
   * does not work.
   */
  places: number | null;
  users: number | null;
  grade: number | null;
  /** Works at its limit while people it reaches go short (the overload marker, P2-08). */
  overloaded: boolean;
  /**
   * The waste-to-energy plant (P3-09, AP-16): power it gives this month from last month's burning, MWh (`output`),
   * and the most it can give; `null` for other kinds.
   */
  power: { output: number; most: number } | null;
}

/**
 * Service facilities giving all they can while a consumer within their radius goes short of places
 * (`over_capacity`): the facility is the bottleneck, not the distance — it has more users than it serves
 * (P3-07: its users are what it serves plus its share of the demand unmet in its radius). The overload
 * marker (P2-08) and the inspector read this one rule.
 */
export function overloadedServices(_state: GameState, services: CityServices): Set<number> {
  const out = new Set<number>();
  for (const service of ALLOCATED_SERVICES) {
    for (const f of services[service].facilities) {
      if (f.status === 'working' && f.effective > 0 && f.served >= f.effective && f.users > f.served + 1e-9) out.add(f.id);
    }
  }
  return out;
}

/**
 * Waste plants at their limit while waste stayed on the streets with road access in the last closed month
 * (`unprocessed` of the mass report): more of that kind would have helped. Waste-to-energy plants: they burnt all
 * they could; recycling centres (P3-09): the city has more residents than the working centres serve now.
 */
export function overloadedWastePlants(state: GameState, report: WasteMassReport | null): Set<number> {
  const out = new Set<number>();
  if (!report || report.unprocessed <= 0) return out;
  const recycling = recyclingEffect(state);
  const recyclingFull = recycling.centres > 0 && recycling.served < recycling.population;
  const burningFull = report.incinerationCapacity > 0 && report.burned >= report.incinerationCapacity;
  for (const b of state.buildings) {
    const spec = catalogSpec(b.kind);
    if (spec?.role !== 'waste') continue;
    if (spec.output === null ? recyclingFull : burningFull) out.add(b.id);
  }
  return out;
}

/** The service a civic kind provides (its department, when that is one of the four services). */
export function serviceOf(kind: CivicKind): ServiceKind | null {
  const d = placeableSpec(kind).department;
  return SERVICE_KINDS.find((s) => s === d) ?? null;
}

export function facilityDiagnostics(
  state: GameState,
  ctx: DiagnosticsContext,
  b: Building,
  wasteReport: WasteMassReport | null = null,
): FacilityDiagnostics {
  if (!isCivicKind(b.kind)) throw new TypeError(`facilityDiagnostics: ${b.kind} is not a civic building`);
  const spec = placeableSpec(b.kind);
  const department = spec.department;
  const funding = fundingOf(state, b);
  const status = facilityStatus(state, b);
  const service = serviceOf(b.kind);
  const shortages = facilityShortages(state, b);
  if (service === 'police' || service === 'fire') {
    // No places: the field's strength at its centre and its radius, at its funding, the strike and (fire)
    // the road (P3-05, P3-06).
    const road = BALANCE.coverage.noRoad[service] === 1 || hasRoadAccess(state, b);
    const factor = status === 'working' ? stationFactor(b.kind, funding, strikeFactor(state, service), road) : 0;
    return {
      kind: b.kind,
      status,
      shortages,
      department,
      funding,
      upkeep: roundMoney(buildingUpkeepOf(state, b)),
      upkeepFull: spec.upkeep,
      nominal: spec.strength,
      effective: Math.round(spec.strength * factor),
      radius: Math.round(spec.radius * factor * 10) / 10,
      service,
      served: null,
      demandInReach: null,
      unservedInReach: null,
      places: null,
      users: null,
      grade: null,
      overloaded: false,
      power: null,
    };
  }
  if (service) {
    // Schools and health (P3-07): places in a radius from the centre, at its funding, strike and buses.
    const a = ctx.services[service];
    const facility = allocationFacility(state, b);
    const load = a.facilities.find((f) => f.id === b.id);
    const working = status === 'working';
    let demandInReach = 0;
    let unservedInReach = 0;
    for (const c of a.consumers) {
      const consumer = state.buildingIndex.get(c.id);
      if (!working || !consumer || c.gap === 'no_road' || !withinRadius(b, consumer, facility.radius)) continue;
      demandInReach += c.demand;
      unservedInReach += c.demand - c.served;
    }
    return {
      kind: b.kind,
      status,
      shortages,
      department,
      funding,
      upkeep: roundMoney(buildingUpkeepOf(state, b)),
      upkeepFull: spec.upkeep,
      nominal: spec.places,
      effective: load?.effective ?? facility.effective,
      radius: working ? Math.round(facility.radius * 10) / 10 : 0,
      service,
      served: load?.served ?? 0,
      demandInReach,
      unservedInReach,
      places: working ? (load?.places ?? facility.places) : null,
      users: working ? (load?.users ?? 0) : null,
      grade: load ? facilityGrade(load) : null,
      overloaded: overloadedServices(state, ctx.services).has(b.id),
      power: null,
    };
  }
  const overloaded = spec.role === 'waste' && overloadedWastePlants(state, wasteReport).has(b.id);
  return {
    kind: b.kind,
    status,
    shortages,
    department,
    funding,
    upkeep: roundMoney(buildingUpkeepOf(state, b)),
    upkeepFull: spec.upkeep,
    nominal: spec.capacity,
    effective: status === 'working' ? effectiveCapacity(spec.capacity, funding) : 0,
    radius: spec.radius,
    service,
    served: null,
    demandInReach: null,
    unservedInReach: null,
    places: null,
    users: null,
    grade: null,
    overloaded,
    power: burnsWaste(b.kind) ? { output: b.output, most: spec.output?.amount ?? 0 } : null,
  };
}

// ---------------------------------------------------------------- parks

/** What a park adds to the homes and shops around it (GAME_DESIGN proto-3 §9, P3-08: Res on R, Com on C). */
export interface ParkDiagnostics {
  /** The larger of its Res and Com radii, tiles from its footprint's edge. */
  radius: number;
  /** Its SC4 Res and Com effects: strength on its footprint and radius from the edge, before funding and the cap. */
  res: { strength: number; radius: number };
  com: { strength: number; radius: number };
  /** Parks funding, percent; `neglected`: below `parks.neglectedBelow` (the parks look run down). */
  funding: number;
  neglected: boolean;
  /** R and C lots (built or not) its effect for their zone reaches. */
  lots: number;
  /** What it adds there now — its effect by distance × funding, 0 unless working: mean and most (before the cap). */
  ownMean: number;
  ownMax: number;
  /** The whole parks term of those lots now (every park, capped, × funding): the mean. */
  termMean: number;
  /** The caps of the sum on R and C lots (`parks.cap`). */
  cap: { R: number; C: number };
}

export function parkDiagnostics(state: GameState, b: Building): ParkDiagnostics {
  if (!isParkBuilding(b)) throw new TypeError(`parkDiagnostics: ${b.kind} is not a park`);
  const spec = placeableSpec(b.kind);
  const { world } = state;
  const funding = state.economy.funding.parks;
  const working = facilityStatus(state, b) === 'working';
  const fields = parkFields(state);
  const box = edgeSourceBox(b, spec.radius, world.width, world.height);
  let lots = 0;
  let own = 0;
  let ownMax = 0;
  let term = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = y * world.width + x;
      const zone = zoneKeyOf(world.zone[i] ?? 0);
      if (zone !== 'R' && zone !== 'C') continue;
      const effect = parkEffectAt(b.kind, zone, edgeDistance(b, x, y));
      if (effect <= 0) continue;
      lots += 1;
      const mine = working ? (effect * funding) / 100 : 0;
      own += mine;
      ownMax = Math.max(ownMax, mine);
      term += parkTermOf(fields, zone, i);
    }
  }
  return {
    radius: spec.radius,
    res: { ...parkEffectOf(b.kind, 'R') },
    com: { ...parkEffectOf(b.kind, 'C') },
    funding,
    neglected: parksNeglected(state),
    lots,
    ownMean: lots > 0 ? own / lots : 0,
    ownMax,
    termMean: lots > 0 ? term / lots : 0,
    cap: { R: parkCap('R'), C: parkCap('C') },
  };
}

// ---------------------------------------------------------------- landfills

/** Why a landfill tile takes nothing this month. */
export type IntakeStop = 'no_road' | 'unfunded' | 'full';

/** One landfill tile (GAME_DESIGN §5.3): contents, intake, decomposition and when it can be dezoned. */
export interface LandfillDiagnostics {
  tile: TileIndex;
  stored: number;
  capacity: number;
  free: number;
  /** stored / capacity, 0..1. */
  fill: number;
  /** A road to the highway within reach: needed to take waste. */
  access: boolean;
  /** Waste funding, percent. */
  funding: number;
  /** Most it may take this month (`landfillIntakes`): 0 without road, funding or room. */
  intakeLimit: number;
  intakeStop: IntakeStop | null;
  /**
   * Units the next month's decomposition takes (`landfillDecay`, P3-09): `decayPermille` of the contents, at most
   * `decayMax`, whether or not the tile takes waste.
   */
  decay: number;
  decayPermille: number;
  decayMax: number;
  /** Months until it is empty if it takes nothing more; `null` beyond `EMPTY_HORIZON_MONTHS`; 0 when empty. */
  monthsToEmpty: number | null;
  /** Empty: the zone can be removed, or a road or a utility may take the tile. */
  canDezone: boolean;
  /** Landfill tiles of the city. */
  tiles: number;
}

/**
 * Months of decomposition alone until `stored` reaches 0 (a tile that takes nothing more): `landfillDecay` month by
 * month, as `wasteMonthly` and `decomposeLandfills` apply it.
 */
export function monthsToEmpty(stored: number, remainder: number, limit = EMPTY_HORIZON_MONTHS): number | null {
  let s = stored;
  let rem = remainder;
  for (let m = 0; m <= limit; m++) {
    if (s === 0) return m;
    const step = landfillDecay(s, rem);
    rem = step.remainder;
    s -= step.units;
  }
  return null;
}

/** The landfill tile `tile`, `null` when the tile is not zoned landfill. */
export function landfillDiagnostics(state: GameState, tile: TileIndex): LandfillDiagnostics | null {
  const { world, waste } = state;
  if (world.zone[tile] !== ZoneType.Landfill) return null;
  const { capacityPerTile, decayPermille, decayMaxPerTile } = L;
  const cell = landfillCellAt(waste, tile);
  const stored = cell?.stored ?? 0;
  const free = Math.max(0, capacityPerTile - stored);
  const funding = state.economy.funding.waste;
  const access = world.access[tile] === 1;
  const perTile = landfillIntakePerTile(funding);
  const intakeLimit = access ? Math.min(free, perTile) : 0;
  const intakeStop: IntakeStop | null = !access ? 'no_road' : perTile === 0 ? 'unfunded' : free === 0 ? 'full' : null;
  let tiles = 0;
  for (let i = 0; i < world.zone.length; i++) if (world.zone[i] === ZoneType.Landfill) tiles += 1;
  return {
    tile,
    stored,
    capacity: capacityPerTile,
    free,
    fill: stored / capacityPerTile,
    access,
    funding,
    intakeLimit,
    intakeStop,
    decay: landfillDecay(stored, cell?.remainder ?? 0).units,
    decayPermille,
    decayMax: decayMaxPerTile,
    monthsToEmpty: monthsToEmpty(stored, cell?.remainder ?? 0),
    canDezone: stored === 0,
    tiles,
  };
}
