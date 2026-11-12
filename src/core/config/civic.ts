// Catalog of the buildings the player places (ARCHITECTURE proto-2 §1): the two utilities of the first
// prototype and the civic buildings of proto-2. One record per kind — footprint, price, upkeep and the
// budget line that pays it, department, construction time, resource use and requirements, nominal
// capacity and radius — built from BALANCE. Commands, preview, inspector, upkeep and the forecast all
// read it, so they cannot disagree. Pure data: no procgen or render imports. R/C/I are not here: they
// grow, and their numbers are the stage tables of `BALANCE.buildings`.

import {
  CIVIC_KINDS,
  isCivicKind,
  isUtilityKind,
  UTILITY_KINDS,
  type CivicKind,
  type Department,
  type PlaceableKind,
  type ServiceKind,
} from '../types.ts';
import { BALANCE } from './balance.ts';

/**
 * Lines of the monthly expenses (GAME_DESIGN proto-2 §4.2): roads, power and water of the first
 * prototype, the six departments, and loan interest. Loan principal is not an expense (it is a cash
 * outflow of its own, P2-03).
 */
export type ExpenseLine = 'roads' | 'power' | 'water' | Department | 'loanInterest';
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
  'loanInterest',
];

export interface PlaceableSpec {
  kind: PlaceableKind;
  class: 'utility' | 'civic';
  w: 1 | 2;
  h: 1 | 2;
  cost: number;
  /** Full monthly upkeep: fixed for utilities, at 100% funding for civic kinds (P2-03 scales it). */
  upkeep: number;
  /** Budget line that pays the upkeep. */
  expenseLine: ExpenseLine;
  /** Department whose funding scales upkeep and capacity; `null` for utilities. */
  department: Department | null;
  /** Days of construction after placing; 0: active at once (utilities, as in the first prototype). */
  buildDays: number;
  /** Power and water an active building draws (`consumptionOf`). */
  powerUse: number;
  waterUse: number;
  /** What it needs to work. A missing need allows placing with a warning (ARCHITECTURE §3), it does not block. */
  needs: { road: boolean; power: boolean; water: boolean };
  /** Output at 100% funding: power or water of a utility, the kind's units of a civic building (balance-proto2). */
  capacity: number;
  /** Chebyshev reach from the nearest footprint tile; 0 — the whole connected road network. */
  radius: number;
  /** Price of bulldozing it (no refund of the build cost). */
  demolishCost: number;
  /** The service it provides (police, fire, education, health), if any. */
  service: ServiceKind | null;
}

const SERVICE_OF: Readonly<Record<CivicKind, ServiceKind | null>> = {
  park: null,
  plaza: null,
  police_station: 'police',
  fire_station: 'fire',
  school: 'education',
  hospital: 'health',
  recycling_center: null,
  incinerator: null,
};

function utilitySpec(kind: (typeof UTILITY_KINDS)[number]): PlaceableSpec {
  const u = BALANCE.utilities[kind];
  return {
    kind,
    class: 'utility',
    w: u.w,
    h: u.h,
    cost: u.cost,
    upkeep: u.upkeep,
    expenseLine: kind === 'power_plant' ? 'power' : 'water',
    department: null,
    buildDays: 0,
    powerUse: u.powerUse,
    waterUse: 0,
    // A plant feeds the network it touches; a pump also needs power (D-34).
    needs: { road: true, power: kind === 'water_pump', water: false },
    capacity: u.capacity,
    radius: 0,
    demolishCost: Math.round(u.cost * BALANCE.costs.utilityDemolishShare),
    service: null,
  };
}

function civicSpec(kind: CivicKind): PlaceableSpec {
  const c = BALANCE.civic[kind];
  return {
    kind,
    class: 'civic',
    w: c.w,
    h: c.h,
    cost: c.cost,
    upkeep: c.upkeep,
    expenseLine: c.department,
    department: c.department,
    buildDays: c.buildDays,
    powerUse: c.powerUse,
    waterUse: c.waterUse,
    needs: { road: true, power: c.needsPower, water: c.needsWater },
    capacity: c.capacity,
    radius: c.radius,
    demolishCost: Math.round(c.cost * BALANCE.civicDemolishShare),
    service: SERVICE_OF[kind],
  };
}

const CATALOG: Readonly<Record<PlaceableKind, PlaceableSpec>> = Object.freeze(
  Object.fromEntries([
    ...UTILITY_KINDS.map((k) => [k, Object.freeze(utilitySpec(k))]),
    ...CIVIC_KINDS.map((k) => [k, Object.freeze(civicSpec(k))]),
  ]) as Record<PlaceableKind, PlaceableSpec>,
);

/** Every placeable kind in catalog order: utilities, then civic kinds. */
export const PLACEABLE_KINDS: readonly PlaceableKind[] = [...UTILITY_KINDS, ...CIVIC_KINDS];

/** The catalog record of a placeable kind (frozen: copy before changing). */
export function placeableSpec(kind: PlaceableKind): PlaceableSpec {
  return CATALOG[kind];
}

/** Catalog record of any building kind; `null` for R/C/I (they follow the stage tables). */
export function catalogSpec(kind: string): PlaceableSpec | null {
  return isUtilityKind(kind) || isCivicKind(kind) ? CATALOG[kind] : null;
}

/** Civic kinds whose upkeep and capacity follow `department`'s funding, in catalog order. */
export function kindsOfDepartment(department: Department): CivicKind[] {
  return CIVIC_KINDS.filter((k) => CATALOG[k].department === department);
}

/** The building kind that provides `service`. */
export function serviceBuildingKind(service: ServiceKind): CivicKind {
  const kind = CIVIC_KINDS.find((k) => SERVICE_OF[k] === service);
  if (!kind) throw new Error(`No building provides ${service}`);
  return kind;
}
