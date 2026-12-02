// Funding (GAME_DESIGN proto-3 §3, P3-02): what a funding percent does and which funding a building works
// at. Department funding (`economy.funding`, 0–120 %, parks 0–100 %) is the level `setFunding` last gave
// the department and all its buildings; police, fire, schools, health and power plants (and the
// waste-to-energy plant) keep a funding of their own (`Building.funding`), schools and health a second one
// for buses or ambulances (`fleetFunding`). Everything else — parks, recycling, landfills and, since proto-4
// (P4-00, DECISIONS P4-D07), water buildings — follows its department. Power plants belong to the `power`
// department since proto-4: its slider sets them all, as for police (P3-D14).
//
// AP-37 (P4-00): the output of water pumps and towers follows the `output` curve of the water department's
// level, as a power plant's follows its own funding — linear below 100 %, no more above.
//
// The curves (`fundingEffect`, AP-17) are pure and shared: the services, the coverage field (P3-05), the
// places of schools and health (P3-07) and the station output (P3-10) call them, previews too. Below 100 %
// a factor falls linearly to 0; above it the return diminishes (`BALANCE.fundingCurves`). Expense is not
// here: `finance.ts` takes `upkeep · f / 100` of each part.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import type { FundingLevels, GameState } from '../state.ts';
import { DEPARTMENTS, isServiceKind, STRIKE_DEPARTMENTS, type BuildingKind, type Department, type PlaceableKind, type ServiceKind, type StrikeDepartment } from '../types.ts';
import type { Building } from '../world/buildings.ts';

/** A curve of `BALANCE.fundingCurves`: police and fire strength and radius, places, bus or ambulance radius, station output. */
export type FundingCurve = keyof typeof BALANCE.fundingCurves;

/** Which funding of a building: the staff (`Building.funding`) or the buses or ambulances (`fleetFunding`). */
export type FundingPart = 'staff' | 'fleet';

/**
 * Factor of a curve at funding `f` percent (AP-17): `f / 100` up to 100; above it
 * `1 + bonus · (1 − (1 − t)^power)`, `t = (f − 100) / (max − 100)`. Monotone, 1 at 100, `1 + bonus` at
 * the top of the range.
 */
export function curveFactor(curve: FundingCurve, f: number): number {
  if (!Number.isFinite(f) || f < 0) throw new RangeError(`curveFactor: funding must be ≥ 0, got ${f}`);
  if (f <= 100) return f / 100;
  const { bonus, power } = BALANCE.fundingCurves[curve];
  const t = Math.min(1, (f - 100) / (BALANCE.funding.max - 100));
  return 1 + bonus * (1 - (1 - t) ** power);
}

/**
 * The curve a kind's funding follows, `null` for a plain `f / 100` (parks: effect proportional to funding,
 * BALANCE §5; recycling, the waste-to-energy plant's burning, until P3-09). Staff: police and fire —
 * `coverage` (strength and radius), schools and health — `places`, power plants — `output`. Fleet: the
 * radius of buses or ambulances (`fleet`); a kind without them throws.
 */
export function fundingCurveOf(kind: PlaceableKind, part: FundingPart = 'staff'): FundingCurve | null {
  const spec = placeableSpec(kind);
  if (part === 'fleet') {
    if (spec.fleetShare <= 0) throw new RangeError(`fundingCurveOf: a ${kind} has no buses or ambulances`);
    return 'fleet';
  }
  switch (spec.role) {
    case 'police':
    case 'fire':
      return 'coverage';
    case 'education':
    case 'health':
      return 'places';
    case 'power':
    case 'water':
      return 'output';
    default:
      return null;
  }
}

/**
 * What funding `f` gives a building of `kind`, as a factor of its 100 % value (GAME_DESIGN §3, AP-17):
 * staff — strength and radius of police and fire, places of schools and health, output of a power plant;
 * fleet — the radius of school buses and ambulances. Strikes are not in it (`strikeFactor`, strikes.ts).
 */
export function fundingEffect(kind: PlaceableKind, f: number, part: FundingPart = 'staff'): number {
  const curve = fundingCurveOf(kind, part);
  return curve === null ? f / 100 : curveFactor(curve, f);
}

/** Whole units of `nominal` times `factor`, rounded down; the product is snapped to millionths first (0.7 · 250 is 175, not 174). */
export function wholeUnits(nominal: number, factor: number): number {
  return Math.floor(Math.round(nominal * factor * 1e6) / 1e6);
}

// ---------------------------------------------------------------- which funding a building has

/** Has a funding of its own (`Building.funding`): police, fire, schools, health, power plants, the waste-to-energy plant. */
export function hasOwnFunding(kind: BuildingKind | string): boolean {
  return catalogSpec(kind)?.buildingFunding ?? false;
}

/** Has buses or ambulances with their own funding (`Building.fleetFunding`): schools and health. */
export function hasFleet(kind: BuildingKind | string): boolean {
  return (catalogSpec(kind)?.fleetShare ?? 0) > 0;
}

/**
 * The (staff) funding a building works and pays at: its own when its kind has one, else its department's
 * (water buildings since proto-4, P4-00); 100 for R/C/I.
 */
export function fundingOf(state: GameState, b: Pick<Building, 'kind' | 'funding'>): number {
  const spec = catalogSpec(b.kind);
  if (!spec) return 100;
  if (spec.buildingFunding) return b.funding;
  return spec.department ? state.economy.funding[spec.department] : 100;
}

/**
 * Funding a new building of `kind` starts with (DECISIONS P3-D14): the level of its department — what
 * `setFunding` last set — for both staff and fleet; `buildingFunding.default` (100) for kinds without
 * funding of their own (their records keep the neutral value, P3-D12). A power plant takes the level of the
 * `power` department since proto-4 (P4-00, DECISIONS P4-D13): in proto-3 it had no department and started at 100.
 */
export function initialFunding(funding: Readonly<FundingLevels>, kind: BuildingKind): { funding: number; fleetFunding: number } {
  const spec = catalogSpec(kind);
  const neutral = BALANCE.buildingFunding.default;
  const level = spec?.buildingFunding && spec.department ? funding[spec.department] : neutral;
  return { funding: spec?.buildingFunding ? level : neutral, fleetFunding: spec && spec.fleetShare > 0 ? level : neutral };
}

/** Whether `b` belongs to `department` (its catalog department; utilities and R/C/I belong to none). */
export function inDepartment(b: Pick<Building, 'kind'>, department: Department): boolean {
  return catalogSpec(b.kind)?.department === department;
}

/**
 * Mean (staff) funding of the department's buildings — `fundingOf` each — exact; `null` without one.
 * `activeOnly`: finished buildings only (a strike needs staff at work, strikes.ts).
 */
export function meanFunding(state: GameState, department: Department, activeOnly = false): number | null {
  let sum = 0;
  let n = 0;
  for (const b of state.buildings) {
    if (!inDepartment(b, department) || (activeOnly && b.state !== 'active')) continue;
    sum += fundingOf(state, b);
    n += 1;
  }
  return n === 0 ? null : sum / n;
}

/**
 * The level the budget shows for a department (GAME_DESIGN §3: the slider shows the mean of its buildings,
 * as SC4 does): the mean funding of its buildings in whole percent, the department's own level without
 * buildings. Not always a multiple of the step once buildings have their own funding.
 */
export function departmentLevel(state: GameState, department: Department): number {
  const mean = meanFunding(state, department);
  return mean === null ? state.economy.funding[department] : Math.round(mean);
}

// ---------------------------------------------------------------- strikes

/**
 * Efficiency of a department's buildings: `strikes.efficiency` (20 %) while a service strikes, and
 * `utilityStrikes.efficiency` (20 %, X15) while power, water or waste strikes (P4-05) — `economy.strikes`, decided by
 * strikes.ts; 1 otherwise. It multiplies whatever the funding curve gives.
 */
export function strikeFactor(state: GameState, department: StrikeDepartment): number {
  if (!state.economy.strikes[department]) return 1;
  return isServiceKind(department) ? BALANCE.strikes.efficiency : BALANCE.utilityStrikes.efficiency;
}

/** The strike factor of a building's department (power plants: power; pumps, towers, treatment: water; waste plants: waste); 1 for the rest. */
export function kindStrikeFactor(state: GameState, kind: BuildingKind): number {
  const department = catalogSpec(kind)?.department;
  return department && (STRIKE_DEPARTMENTS as readonly string[]).includes(department) ? strikeFactor(state, department as StrikeDepartment) : 1;
}

/**
 * A fingerprint of every funding level of the city — the eight departments and each building's own staff
 * and fleet funding — for readers that cache what funding changes (markers, maps, HUD details). A funding
 * command changes no tile (no world change, P2-08), so they compare this instead. O(buildings).
 */
export function fundingKey(state: GameState): string {
  const f = state.economy.funding;
  let own = 0;
  for (const b of state.buildings) {
    if (b.funding !== 100 || b.fleetFunding !== 100) own = (Math.imul(own, 31) + b.id * 1009 + b.funding * 7 + b.fleetFunding) | 0;
  }
  return `${DEPARTMENTS.map((d) => f[d]).join(',')}|${own}`;
}
