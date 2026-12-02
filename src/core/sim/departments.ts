// What a department or one building costs and can do at a funding level (GAME_DESIGN proto-2 §4.1, P2-10;
// proto-3 §3, P3-02): the budget window shows it next to each funding slider before `setFunding` is sent,
// the building window (P3-13) before `setBuildingFunding`. Nothing is estimated here: the city is read
// through a view with that level changed — the department's and all its buildings', as the command does —
// by the very functions the month close (`operatingExpenses`), the service allocation
// (`serviceFacilities`), the police and fire fields (`coverageSources`) and the waste step (`wastePlants`, `wasteCapacities`) use, so the preview is what
// the city has after the command. Pure and read-only: the state, its objects and the RNG stay exactly as
// they were.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import { buildingFundingIssue, departmentBuildingsAt } from '../rules/cmd-finance.ts';
import type { CommandOf, ValidationResult } from '../rules/commands.ts';
import { isFundingLevel, type GameState, type StrikeState } from '../state.ts';
import { isFieldService, SERVICE_KINDS, STRIKE_DEPARTMENTS, type Department, type PlaceableKind, type ServiceKind, type StrikeDepartment } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { buildingUpkeepOf, effectiveCapacity, operatingExpenses, roundMoney } from './finance.ts';
import { departmentLevel, fundingEffect, hasFleet, kindStrikeFactor, strikeFactor, wholeUnits } from './funding.ts';
import { coverageSources, stationFactor } from './coverage-field.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { isParkBuilding, workingParks } from './parks.ts';
import { facilityStatus, serviceFacilities, servicePlaces, serviceRadius } from './services.ts';
import { producerSupply } from './utilities.ts';
import { agedUnits, wearOutputFactor } from './wear.ts';
import { wasteCapacities, wastePlants } from './waste.ts';

/** One department at one funding level. */
export interface DepartmentEffect {
  department: Department;
  /**
   * Funding percent the figures are for: the level asked for, or — without one — the level the budget
   * shows now (`departmentLevel`: the mean of the department's buildings, not always a step).
   */
  level: number;
  /** Monthly upkeep of everything the department pays for: its line of `operatingExpenses`. */
  upkeep: number;
  /**
   * Buildings of the department in any status: service buildings, parks and plazas, recycling centers
   * and incinerators. Landfill tiles are not buildings (their upkeep is in `upkeep` all the same).
   */
  buildings: number;
  /** Of them, working at `level` (finished, with road, power and water as needed, and level > 0). */
  working: number;
  /**
   * What the working buildings can do at `level`. Police: the sum of their strength at the centre
   * (coverage field, P3-05: funding curve and strike), rounded. Schools and health: the sum of their places
   * this month (P3-07: staff funding curve and strike) in pupils or patients. Waste: units a
   * month it can collect — burning + landfill intake (`wasteCapacities`; recycling lowers generation instead,
   * P3-09). Power and water (proto-4, P4-00): MWh or m³ a month the finished plants or water buildings give at
   * `level` (`producerSupply`: the funding curve, before the networks decide who takes it). Parks: `null`, the
   * park effect itself scales with `level`.
   */
  capacity: number | null;
  /** The department's strike now (the services; power, water, waste since proto-4), `null` without one; the preview keeps it. */
  strike: StrikeState | null;
}

function isServiceDepartment(d: Department): d is ServiceKind {
  return (SERVICE_KINDS as readonly string[]).includes(d);
}

function isStrikeDepartment(d: Department): d is StrikeDepartment {
  return (STRIKE_DEPARTMENTS as readonly string[]).includes(d);
}

/**
 * A read-only view of `state` after `setFunding(department, level)`: the department at `level` and each
 * of its buildings with funding of their own at `level` (staff and fleet). Shallow copies of the state,
 * the economy, the funding table, the building list and index and the changed records; every other
 * object is shared, so callers must not write through it. The state itself when nothing would change.
 */
export function withFunding(state: GameState, department: Department, level: number): GameState {
  const changed = new Map<number, Building>();
  departmentBuildingsAt(state.buildings, department, level, (b) => {
    changed.set(b.id, { ...b, funding: level, fleetFunding: hasFleet(b.kind) ? level : b.fleetFunding });
  });
  if (state.economy.funding[department] === level && changed.size === 0) return state;
  const funding = { ...state.economy.funding, [department]: level };
  const view: GameState = { ...state, economy: { ...state.economy, funding } };
  if (changed.size > 0) {
    view.buildings = state.buildings.map((b) => changed.get(b.id) ?? b);
    view.buildingIndex = new Map(view.buildings.map((b) => [b.id, b]));
  }
  return view;
}

/**
 * Upkeep, buildings and capacity of `department` at `level` — the city after `setFunding(department,
 * level)` — or, without a level, as it is now (each building at its own funding).
 */
export function departmentEffect(state: GameState, department: Department, level?: number): DepartmentEffect {
  if (level !== undefined && !isFundingLevel(level, department)) throw new RangeError(`departmentEffect: ${level} is not a funding level of ${department}`);
  const view = level === undefined ? state : withFunding(state, department, level);
  const shown = level ?? departmentLevel(state, department);
  const strike = isStrikeDepartment(department) ? state.economy.strikes[department] : null;
  const upkeep = operatingExpenses(view)[department];
  if (isFieldService(department)) {
    // Police and fire: no places (P3-05, P3-06) — the capacity is the strength of their stations, summed.
    let buildings = 0;
    let working = 0;
    for (const b of view.buildings) {
      if (catalogSpec(b.kind)?.service !== department) continue;
      buildings += 1;
      if (facilityStatus(view, b) === 'working') working += 1;
    }
    const capacity = Math.round(coverageSources(view, department).reduce((sum, s) => sum + s.strength, 0));
    return { department, level: shown, upkeep, buildings, working, capacity, strike };
  }
  if (isServiceDepartment(department)) {
    const facilities = serviceFacilities(view, department);
    let working = 0;
    let capacity = 0;
    for (const f of facilities) {
      if (f.status === 'working') working += 1;
      capacity += f.effective;
    }
    return { department, level: shown, upkeep, buildings: facilities.length, working, capacity, strike };
  }
  if (department === 'waste') {
    const plants = wastePlants(view);
    const caps = wasteCapacities(view);
    const working = plants.filter((p) => p.working).length;
    return { department, level: shown, upkeep, buildings: plants.length, working, capacity: caps.incineration + caps.intake, strike };
  }
  if (department === 'power' || department === 'water') {
    let buildings = 0;
    let working = 0;
    let capacity = 0;
    for (const b of view.buildings) {
      if (catalogSpec(b.kind)?.department !== department) continue;
      buildings += 1;
      const supply = b.state === 'active' ? producerSupply(view, b, department) : 0;
      if (supply > 0) working += 1;
      capacity += supply;
    }
    return { department, level: shown, upkeep, buildings, working, capacity, strike };
  }
  const parks = view.buildings.filter(isParkBuilding).length;
  return { department, level: shown, upkeep, buildings: parks, working: workingParks(view).length, capacity: null, strike };
}

/** One building with funding of its own at a staff and fleet funding (the building window, P3-13). */
export interface BuildingFundingEffect {
  id: number;
  funding: number;
  /** Fleet funding of a school or health building; the neutral value otherwise. */
  fleetFunding: number;
  /** Its monthly upkeep alone, rounded (`buildingUpkeepOf`; the budget line rounds the sum once). */
  upkeep: number;
  /**
   * Factors of its 100 % values (`fundingEffect`, AP-17): `staff` — strength and radius of police and fire,
   * places of schools and health, output of a power plant; `fleet` — the radius of buses or ambulances
   * (`null` without them). The strike is apart: `strike` multiplies both while the department strikes.
   */
  staff: number;
  fleet: number | null;
  strike: number;
  /**
   * What it gives at these values while it works, by the functions its system runs (the building window's
   * figures, P3-13): police and fire — strength at the centre of its field (`stationFactor`: curve, strike and,
   * for fire, the road), rounded; schools and health — places this month (`servicePlaces`, strike included);
   * a power plant — MWh a month (the `output` curve); the waste-to-energy plant — units a month it can burn.
   */
  capacity: number;
  /**
   * Police and fire: the radius of the field; schools and health: the radius of buses or ambulances
   * (`serviceRadius`) — tiles from the centre, one decimal. `null` for the plants.
   */
  radius: number | null;
}

/**
 * What one building would cost and give after `setBuildingFunding` with `cmd` (fields left out keep
 * their value): the same validation as the command — a rejection is returned as is — and the same upkeep
 * and curves the month close and the systems use.
 */
export function buildingFundingEffect(state: GameState, cmd: CommandOf<'setBuildingFunding'>): BuildingFundingEffect | ValidationResult {
  const issue = buildingFundingIssue(state, cmd);
  if (issue) return issue;
  const b = state.buildingIndex.get(cmd.id)!;
  const kind = b.kind as PlaceableKind;
  const after = { ...b, funding: cmd.funding ?? b.funding, fleetFunding: cmd.fleetFunding ?? b.fleetFunding };
  const spec = placeableSpec(kind);
  const service = spec.service;
  const strike = service ? strikeFactor(state, service) : 1;
  let capacity: number;
  let radius: number | null = null;
  if (service === 'police' || service === 'fire') {
    const road = BALANCE.coverage.noRoad[service] === 1 || hasRoadAccess(state, b);
    const factor = stationFactor(kind, after.funding, strike, road);
    capacity = Math.round(spec.strength * factor);
    radius = Math.round(spec.radius * factor * 10) / 10;
  } else if (service) {
    capacity = servicePlaces(kind, after.funding, strike);
    radius = Math.round(serviceRadius(kind, after.fleetFunding) * 10) / 10;
  } else if (spec.class === 'utility' && spec.output) {
    capacity = agedUnits(wholeUnits(spec.output.amount, fundingEffect(kind, after.funding) * kindStrikeFactor(state, kind)), wearOutputFactor(b));
  } else {
    capacity = effectiveCapacity(spec.capacity, after.funding);
  }
  return {
    id: b.id,
    funding: after.funding,
    fleetFunding: after.fleetFunding,
    upkeep: roundMoney(buildingUpkeepOf(state, after)),
    staff: fundingEffect(kind, after.funding),
    fleet: hasFleet(kind) ? fundingEffect(kind, after.fleetFunding, 'fleet') : null,
    strike,
    capacity,
    radius,
  };
}
