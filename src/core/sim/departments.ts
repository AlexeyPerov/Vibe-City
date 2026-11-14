// What a department costs and can do at a funding level (GAME_DESIGN proto-2 §4.1, P2-10): the budget
// window shows it next to each funding slider before `setFunding` is sent. Nothing is estimated here:
// the city is read through a view with that one level changed, by the very functions the month close
// (`operatingExpenses`), the service allocation (`serviceFacilities`) and the waste step
// (`wastePlants`, `wasteCapacities`) use, so the preview is what the city has after the command. Pure
// and read-only: the state, its objects and the RNG stay exactly as they were.

import { isFundingLevel, type GameState } from '../state.ts';
import { SERVICE_KINDS, type Department, type ServiceKind } from '../types.ts';
import { operatingExpenses } from './finance.ts';
import { isParkBuilding, workingParks } from './parks.ts';
import { serviceFacilities } from './services.ts';
import { wasteCapacities, wastePlants } from './waste.ts';

/** One department at one funding level. */
export interface DepartmentEffect {
  department: Department;
  /** Funding percent the figures are for. */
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
   * What the working buildings can do at `level`. Services: the sum of `effectiveCapacity` in the
   * service's units (residents, risk-weighted capacity, pupils, residents). Waste: units a month —
   * recycling + incineration + landfill intake (`wasteCapacities`). Parks: `null`, the park effect
   * itself scales with `level`.
   */
  capacity: number | null;
}

function isServiceDepartment(d: Department): d is ServiceKind {
  return (SERVICE_KINDS as readonly string[]).includes(d);
}

/**
 * A read-only view of `state` with `department` funded at `level`: shallow copies of the state, the
 * economy and the funding table; every other object is shared, so callers must not write through it.
 */
export function withFunding(state: GameState, department: Department, level: number): GameState {
  if (state.economy.funding[department] === level) return state;
  const funding = { ...state.economy.funding, [department]: level };
  return { ...state, economy: { ...state.economy, funding } };
}

/** Upkeep, buildings and capacity of `department` at `level` (default: its current funding). */
export function departmentEffect(state: GameState, department: Department, level: number = state.economy.funding[department]): DepartmentEffect {
  if (!isFundingLevel(level)) throw new RangeError(`departmentEffect: ${level} is not a funding level`);
  const view = withFunding(state, department, level);
  const upkeep = operatingExpenses(view)[department];
  if (isServiceDepartment(department)) {
    const facilities = serviceFacilities(view, department);
    let working = 0;
    let capacity = 0;
    for (const f of facilities) {
      if (f.status === 'working') working += 1;
      capacity += f.effective;
    }
    return { department, level, upkeep, buildings: facilities.length, working, capacity };
  }
  if (department === 'waste') {
    const plants = wastePlants(view);
    const caps = wasteCapacities(view);
    const working = plants.filter((p) => p.working).length;
    return { department, level, upkeep, buildings: plants.length, working, capacity: caps.recycling + caps.incineration + caps.intake };
  }
  const parks = view.buildings.filter(isParkBuilding).length;
  return { department, level, upkeep, buildings: parks, working: workingParks(view).length, capacity: null };
}
