// Catalog of the buildings the player places (ARCHITECTURE proto-3 §1, GAME_DESIGN proto-3 §2, proto-4 §1): seven
// utilities (four power plants, the water tower, the pump and — since proto-4 — the water treatment plant) and nineteen civic kinds (three police
// buildings, two fire stations, two schools, two health buildings, eight parks, recycling and the
// waste-to-energy plant). One record per kind — footprint, price, upkeep and its budget line, department,
// the SC4 numbers of its role (strength and radius, places, output, air, park effect, flammability) — built
// from `BALANCE.catalog` (balance-proto3.ts) and the proto-4 additions (`BALANCE.treatment`, `BALANCE.stations`:
// life, explosion, water pollution — balance-proto4.ts; DECISIONS proto-4 P4-D13). Commands, preview, inspector, upkeep and the forecast all read
// it, so they cannot disagree. Several kinds share a service: ask `kindsOf(service)`, never "the" kind.
//
// Until their proto-3 owners rewrite the systems, the proto-2 rules read the record's bridge fields
// (`buildDays`, `needs`, DECISIONS P3-D09; the four services left `capacity` and `reach` with P3-05–P3-07, parks
// `reach` and the plants `pollution` with P3-08: SC4 `parkEffect` and `air`; the waste plants their proto-2
// capacity and needs with P3-09: `sanitation`; the networks their proto-2 units with P3-10: `powerUse`, `waterUse`
// and a station's `capacity` are SC4 MWh and m³). Pure data: no procgen or render imports.
// R/C/I are not here: they grow, and their numbers are the stage tables of `BALANCE.buildings`.

import type { AirSource, CoverageNumbers, ParkEffect, ParkNumbers, PlacesNumbers, StationNumbers } from './balance-proto3.ts';
import type { WaterSource } from './balance-proto4.ts';
import {
  CIVIC_KINDS,
  isCivicKind,
  isUtilityKind,
  SERVICE_KINDS,
  UTILITY_KINDS,
  type BuildingKind,
  type CivicKind,
  type Department,
  type PlaceableKind,
  type ServiceKind,
  type UtilityKind,
} from '../types.ts';
import { BALANCE } from './balance.ts';

/**
 * Lines of the monthly expenses (GAME_DESIGN proto-3 §3): roads, power and water, the six departments
 * (waste also pays the collection fee, P3-09), ordinances (P3-04) and loan interest. Loan principal is not
 * an expense (it is a cash outflow of its own, P2-03). Each line is rounded once a month (P3-D04).
 */
export type ExpenseLine = 'roads' | 'power' | 'water' | Department | 'ordinances' | 'loanInterest';
export const EXPENSE_LINES: readonly ExpenseLine[] = [
  'roads',
  'power',
  'water',
  'police',
  'fire',
  'education',
  'health',
  'parks',
  'waste',
  'ordinances',
  'loanInterest',
];

/** What a kind does: one of the four services, parks, power, water or waste. */
export type KindRole = ServiceKind | 'parks' | 'power' | 'water' | 'waste';
export const KIND_ROLES: readonly KindRole[] = ['police', 'fire', 'education', 'health', 'parks', 'power', 'water', 'waste'];

/** What a station produces a month at 100 %: power in MWh or water in m³ (SC4 units). */
export interface StationOutput {
  resource: 'power' | 'water';
  amount: number;
}

export interface PlaceableSpec {
  kind: PlaceableKind;
  class: 'utility' | 'civic';
  role: KindRole;
  /** Footprint in tiles, SC4 1 : 1; the long side runs along X. */
  w: number;
  h: number;
  cost: number;
  /** Full monthly upkeep at 100 % (P2-03 scales it by department funding). */
  upkeep: number;
  /** Price of bulldozing it (no refund of the build cost). */
  demolishCost: number;
  /** Budget line that pays the upkeep. */
  expenseLine: ExpenseLine;
  /**
   * Department whose funding scales upkeep and capacity: its role (power plants `power`, water buildings `water`
   * since proto-4, P4-00, DECISIONS P4-D07; the waste-to-energy plant `waste`). Never `null` since proto-4.
   */
  department: Department | null;
  /** Has its own funding 0–120 % (`Building.funding`): police, fire, schools, health and power plants (GAME_DESIGN §3). */
  buildingFunding: boolean;
  /** Share of `upkeep` that pays buses or ambulances (`Building.fleetFunding`); 0 for other kinds. */
  fleetShare: number;
  /** SC4 flammability 0–255 (`core/sim/fires.ts`, P3-06; R/C/I take theirs from `BALANCE.fire.flammability`). */
  flammability: number;
  /** Police and fire: SC4 strength at the centre of the footprint and at the edge of `radius`; 0 for other kinds. */
  strength: number;
  strengthEdge: number;
  /**
   * SC4 radius in tiles: of police, fire, schools and health Euclidean from the footprint's centre; of a park the
   * larger of its Res and Com radii, from the footprint's edge (P3-08); 0 for other kinds.
   */
  radius: number;
  /** Schools and health: SC4 places (pupils, patients) at 100 %; 0 for other kinds. */
  places: number;
  /** Stations: power or water a month at 100 % (the waste plant: the most its burning can give); `null` otherwise. */
  output: StationOutput | null;
  /**
   * SC4 air pollution: strength on the footprint and radius from its edge (`core/sim/air.ts`, P3-08); negative:
   * parks clean the air; `null` when SC4 gives none.
   */
  air: AirSource | null;
  /** Parks: SC4 effect on R (`res`) and C (`com`), strength on the footprint and radius from its edge (P3-08); `null` for other kinds. */
  parkEffect: { res: ParkEffect; com: ParkEffect } | null;
  /** SC4 power (MWh) and water (m³) it consumes a month. */
  consumption: { power: number; water: number };
  /**
   * SC4 water pollution: strength on the footprint, at the edge of the radius, radius from its edge (P4-00;
   * effect — P4-04); negative: the treatment plant cleans the water; `null` when SC4 gives none.
   */
  waterPollution: WaterSource | null;
  /** SC4 life expectancy in years at full funding (plants and water buildings, P4-00; wear — P4-03); `null`: it does not wear. */
  life: number | null;
  /** Explodes at the end of its life (power plants and the waste-to-energy plant, not the wind turbine); others stop. */
  explodes: boolean;
  /** The service it provides (police, fire, education, health), if any. */
  service: ServiceKind | null;

  /**
   * Power (MWh) and water (m³) an active building draws a month from the networks (`consumptionOf`, P3-10): its SC4
   * `consumption` where it draws that resource, else 0 — a kind draws what it needs (a pump power), and police,
   * fire, schools, health and recycling draw both, needing neither or only some (P3-05–P3-09); parks and power plants
   * draw nothing.
   */
  powerUse: number;
  waterUse: number;

  // Bridge fields (DECISIONS P3-D09): what the proto-2 rules read until the proto-3 owners rewrite them.
  /** Days of construction after placing; 0: active at once (utilities). */
  buildDays: number;
  /** What it needs to work. A missing need allows placing with a warning (ARCHITECTURE §3), it does not block. */
  needs: { road: boolean; power: boolean; water: boolean };
  /**
   * Capacity at 100 %: of a station the power (MWh) or water (m³) a month of its `output` (P3-10); of a waste plant
   * (P3-09, `sanitation`) the residents a recycling centre serves (25 000) or the units a month the waste-to-energy
   * plant burns (500); 0 for parks and the four services (police and fire: a coverage field of `strength` and
   * `radius` since P3-05, P3-06; schools and health: `places` within `radius` since P3-07).
   */
  capacity: number;
}

const CAT = BALANCE.catalog;
const BR = BALANCE.bridge;

/** The rows of a catalog table with their kinds (the tables are keyed by kind). */
function rows<T>(table: Readonly<Record<string, T>>): [PlaceableKind, T][] {
  return Object.entries(table) as [PlaceableKind, T][];
}

function nonzeroAir(air: AirSource): AirSource | null {
  return air.strength === 0 ? null : { strength: air.strength, radius: air.radius };
}

interface Common {
  kind: PlaceableKind;
  role: KindRole;
  w: number;
  h: number;
  cost: number;
  upkeep: number;
  demolish: number;
  flammability: number;
  power: number;
  water: number;
}

/**
 * The fields every kind has, plus neutral values of the role-specific ones. `draws`: the power and water
 * it takes from the networks while it gets them — by default what it needs; police and fire draw both and
 * need neither (P3-05, P3-06: they work without them and show what they lack).
 */
function base(n: Common, needs: PlaceableSpec['needs'], buildDays: number, draws: { power: boolean; water: boolean } = needs): PlaceableSpec {
  // Every role is a department since proto-4: power and water too (P4-00, DECISIONS P4-D07).
  const department: Department = n.role;
  const ST = BALANCE.stations;
  const life = (ST.life as Readonly<Record<string, number>>)[n.kind] ?? null;
  const water = (ST.water as Readonly<Record<string, WaterSource>>)[n.kind];
  return {
    kind: n.kind,
    class: isUtilityKind(n.kind) ? 'utility' : 'civic',
    role: n.role,
    w: n.w,
    h: n.h,
    cost: n.cost,
    upkeep: n.upkeep,
    demolishCost: n.demolish,
    expenseLine: department,
    department,
    buildingFunding: false,
    fleetShare: 0,
    flammability: n.flammability,
    strength: 0,
    strengthEdge: 0,
    radius: 0,
    places: 0,
    output: null,
    air: null,
    parkEffect: null,
    consumption: { power: n.power, water: n.water },
    waterPollution: water && water.strength !== 0 ? { ...water } : null,
    life,
    explodes: (ST.explodes as readonly string[]).includes(n.kind),
    service: null,
    buildDays,
    needs,
    powerUse: draws.power ? n.power : 0,
    waterUse: draws.water ? n.water : 0,
    capacity: 0,
  };
}

/**
 * Police, fire, schools and health work without a road, power and water (GAME_DESIGN proto-3 §10–§12,
 * P3-05–P3-07); they still draw them when they can.
 */
const NEEDS_NONE = { road: false, power: false, water: false } as const;
const DRAWS_ALL = { power: true, water: true } as const;
/** Parks and power plants needed a road (to the network they feed or that reaches them). */
const NEEDS_ROAD = { road: true, power: false, water: false } as const;
/** A water building pumps only while it gets power (D-34). */
const NEEDS_POWER = { road: true, power: true, water: false } as const;

function serviceSpecs(): PlaceableSpec[] {
  const out: PlaceableSpec[] = [];
  // Police: a coverage field of strength and radius (P3-05), no places, no proto-2 capacity or reach.
  for (const [kind, n] of rows<CoverageNumbers>(CAT.police)) {
    out.push({
      ...base({ ...n, kind, role: 'police' }, NEEDS_NONE, BR.buildDays.police, DRAWS_ALL),
      buildingFunding: true,
      strength: n.strength,
      strengthEdge: n.strengthEdge,
      radius: n.radius,
      service: 'police',
    });
  }
  // Fire: a coverage field like police (P3-06), no places; without a road it works at 0.8 (`coverage.noRoad`).
  for (const [kind, n] of rows<CoverageNumbers>(CAT.fire)) {
    out.push({
      ...base({ ...n, kind, role: 'fire' }, NEEDS_NONE, BR.buildDays.fire, DRAWS_ALL),
      buildingFunding: true,
      strength: n.strength,
      strengthEdge: n.strengthEdge,
      radius: n.radius,
      service: 'fire',
    });
  }
  const places: [ServiceKind & ('education' | 'health'), Readonly<Record<string, PlacesNumbers>>][] = [
    ['education', CAT.education],
    ['health', CAT.health],
  ];
  for (const [service, table] of places) {
    for (const [kind, n] of rows(table)) {
      // Places in a radius from the centre (P3-07): no proto-2 capacity or reach; they work without a road,
      // power and water (SC4) and draw them when they can, like police and fire.
      out.push({
        ...base({ ...n, kind, role: service }, NEEDS_NONE, BR.buildDays[service], DRAWS_ALL),
        buildingFunding: true,
        fleetShare: n.fleetUpkeep / n.upkeep,
        radius: n.radius,
        places: n.places,
        service,
      });
    }
  }
  return out;
}

function parkSpecs(): PlaceableSpec[] {
  // The beach (proto-5, P5-01, AP-58) closes the parks: its numbers are in the proto-5 section.
  const beach: [PlaceableKind, ParkNumbers] = ['beach', BALANCE.beach];
  return [...rows<ParkNumbers>(CAT.parks), beach].map(([kind, n]) => ({
    ...base({ ...n, kind, role: 'parks' }, NEEDS_ROAD, n.w * n.h === 1 ? BR.buildDays.parksSmall : BR.buildDays.parksLarge),
    air: nonzeroAir(n.air),
    parkEffect: { res: { ...n.res }, com: { ...n.com } },
    // What a park reaches: the larger of its Res and Com radii from the footprint's edge (P3-08).
    radius: Math.max(n.res.radius, n.com.radius),
  }));
}

function stationSpecs(): PlaceableSpec[] {
  const out: PlaceableSpec[] = [];
  for (const [kind, n] of rows<StationNumbers>(CAT.power)) {
    out.push({
      ...base({ ...n, kind, role: 'power' }, NEEDS_ROAD, BR.buildDays.power),
      buildingFunding: true,
      output: { resource: 'power', amount: n.output },
      air: nonzeroAir(n.air),
      capacity: n.output,
    });
  }
  for (const [kind, n] of rows<StationNumbers>(CAT.water)) {
    out.push({
      ...base({ ...n, kind, role: 'water' }, NEEDS_POWER, BR.buildDays.water),
      output: { resource: 'water', amount: n.output },
      air: nonzeroAir(n.air),
      capacity: n.output,
    });
  }
  // The water treatment plant (proto-4, P4-00): a water building with no output that needs power (BALANCE §15 P:
  // it uses 50 MWh, pipes it does not need) and a road like every station (P3-D22); it draws water when it is
  // watered, like the services. Its effect on the water comes with P4-04.
  const { water_treatment: treatment } = BALANCE.treatment;
  out.push({
    ...base({ ...treatment, kind: 'water_treatment', role: 'water' }, NEEDS_POWER, BR.buildDays.water, DRAWS_ALL),
    air: nonzeroAir(treatment.air),
  });
  const { recycling_center: recycling, waste_to_energy: wte } = CAT.waste;
  const S = BALANCE.sanitation;
  // P3-09: waste buildings other than the landfill stop without power (BALANCE §14 P, research 04 «Водные и мусорные
  // здания, кроме свалки, без питания не работают») and need a road (the waste comes by it); water they draw
  // when they get it, like the services. The waste-to-energy plant is a power plant: a road, no power.
  out.push({
    ...base({ ...recycling, kind: 'recycling_center', role: 'waste' }, NEEDS_POWER, BR.buildDays.waste, DRAWS_ALL),
    air: nonzeroAir(recycling.air),
    capacity: S.recycling.residents,
  });
  out.push({
    ...base({ ...wte, kind: 'waste_to_energy', role: 'waste' }, NEEDS_ROAD, BR.buildDays.waste, { power: false, water: true }),
    // A power plant (GAME_DESIGN §3): its funding scales the waste it burns, and so the power it gives (P3-09).
    buildingFunding: true,
    output: { resource: 'power', amount: wte.output },
    air: nonzeroAir(wte.air),
    capacity: S.burning.perMonth,
  });
  return out;
}

const SPECS: readonly PlaceableSpec[] = [...serviceSpecs(), ...parkSpecs(), ...stationSpecs()];

const CATALOG: Readonly<Record<PlaceableKind, PlaceableSpec>> = Object.freeze(
  Object.fromEntries(SPECS.map((s) => [s.kind, Object.freeze(s)])) as Record<PlaceableKind, PlaceableSpec>,
);

/** Every placeable kind in catalog order (GAME_DESIGN §2): services, parks, power, water, waste. */
export const PLACEABLE_KINDS: readonly PlaceableKind[] = SPECS.map((s) => s.kind);

/** The catalog record of a placeable kind (frozen: copy before changing). */
export function placeableSpec(kind: PlaceableKind): PlaceableSpec {
  return CATALOG[kind];
}

/** Catalog record of any building kind; `null` for R/C/I (they follow the stage tables). */
export function catalogSpec(kind: BuildingKind | string): PlaceableSpec | null {
  return isUtilityKind(kind) || isCivicKind(kind) ? CATALOG[kind] : null;
}

/** Kinds of `role` in catalog order. */
export function kindsOfRole(role: KindRole): PlaceableKind[] {
  return PLACEABLE_KINDS.filter((k) => CATALOG[k].role === role);
}

/** The building kinds that provide `service`, in catalog order (several per service since proto-3). */
export function kindsOf(service: ServiceKind): CivicKind[] {
  return CIVIC_KINDS.filter((k) => CATALOG[k].service === service);
}

/** Civic kinds whose upkeep and capacity follow `department`'s funding, in catalog order. */
export function kindsOfDepartment(department: Department): CivicKind[] {
  return CIVIC_KINDS.filter((k) => CATALOG[k].department === department);
}

/** The service a kind provides, `null` for parks, waste, utilities and R/C/I. */
export function serviceOfKind(kind: BuildingKind | string): ServiceKind | null {
  return catalogSpec(kind)?.service ?? null;
}

/** Kinds that produce power or water for the networks: utilities with an output (not the treatment plant). */
export function producesFor(kind: BuildingKind | string): 'power' | 'water' | null {
  return isUtilityKind(kind) ? (CATALOG[kind].output?.resource ?? null) : null;
}

/** A waste kind that burns waste for power: the waste-to-energy plant (recycling has no output). */
export function burnsWaste(kind: BuildingKind | string): boolean {
  const spec = catalogSpec(kind);
  return spec !== null && spec.role === 'waste' && spec.output !== null;
}

/** Utility kinds by the resource they produce, in catalog order. */
export function utilityKindsOf(resource: 'power' | 'water'): UtilityKind[] {
  return UTILITY_KINDS.filter((k) => CATALOG[k].output?.resource === resource);
}

/**
 * The kind the services palette places for a service — and that a fix of the city summary builds — until
 * P3-13's palettes offer every kind of the service: the successor of the proto-2 building.
 */
const DEFAULT_KIND: Readonly<Record<ServiceKind, CivicKind>> = {
  police: 'police_station',
  fire: 'fire_station',
  education: 'primary_school',
  health: 'clinic',
};

export function defaultKindOf(service: ServiceKind): CivicKind {
  return DEFAULT_KIND[service];
}

/** The first kind of the `P` and `U` keys and the kind a fix builds: the proto-2 successors (each palette offers all, P3-13). */
export const DEFAULT_POWER_KIND: UtilityKind = 'coal_plant';
export const DEFAULT_WATER_KIND: UtilityKind = 'water_pump';

// Self-check at load: every service has its kinds, every kind of the type lists has a record.
for (const service of SERVICE_KINDS) {
  if (kindsOf(service).length === 0) throw new Error(`civic.ts: no kind provides ${service}`);
}
for (const kind of [...UTILITY_KINDS, ...CIVIC_KINDS]) {
  if (!CATALOG[kind]) throw new Error(`civic.ts: ${kind} has no catalog record`);
}
