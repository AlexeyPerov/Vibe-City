// Funding and loans (GAME_DESIGN proto-2 §4.1, §4.3; proto-3 §3, §4, P3-02, P3-03). All are free commands, so
// they work with negative funds too (only a cost is refused then, D-20). Funding changes what facilities
// can do and their upkeep from now on; the month's expense is taken at its close, the history is never
// rewritten. `setFunding` sets a department and every one of its buildings; `setBuildingFunding` one
// building of a kind with funding of its own, until the next `setFunding`. A loan is paid out at once
// and repaid by its annuity at every month close; up to 10 run at once.

import { BALANCE } from '../config/balance.ts';
import { refreshParkEffect } from '../sim/fields.ts';
import { loanRefusal, newLoan, receiveLoan, type LoanRefusal } from '../sim/finance.ts';
import { hasFleet, hasOwnFunding, inDepartment } from '../sim/funding.ts';
import { fundingMovesParks } from '../sim/parks.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import { producesFor } from '../config/civic.ts';
import { fundingMax, isFundingLevel, type GameState } from '../state.ts';
import { isDepartment, type Department } from '../types.ts';
import { getBuilding, isBuildingFundingLevel, type Building } from '../world/buildings.ts';
import { accepted, rejected, type CommandOf, type IssueCode, type ValidationResult } from './commands.ts';
import type { CommandHandler } from './registry.ts';

const F = BALANCE.funding;
const BF = BALANCE.buildingFunding;

/**
 * Calls `onChange` for each building of `department` with funding of its own whose staff or fleet funding
 * is not `level` yet. Shared by the command and the read-only preview view (departments.ts writes a copy).
 */
export function departmentBuildingsAt(buildings: readonly Building[], department: Department, level: number, onChange: (b: Building) => void): void {
  for (const b of buildings) {
    if (!inDepartment(b, department) || !hasOwnFunding(b.kind)) continue;
    const fleet = hasFleet(b.kind);
    if (b.funding === level && (!fleet || b.fleetFunding === level)) continue;
    onChange(b);
  }
}

/**
 * What `setFunding` does to the state (also for tests and tools that set funding without a tick): the
 * department's level and the staff and fleet funding of each of its buildings with funding of their own.
 * Returns the ids of the buildings it changed. The level is not validated here.
 */
export function applyDepartmentFunding(state: GameState, department: Department, level: number): number[] {
  state.economy.funding[department] = level;
  const changed: number[] = [];
  departmentBuildingsAt(state.buildings, department, level, (b) => {
    b.funding = level;
    if (hasFleet(b.kind)) b.fleetFunding = level;
    changed.push(b.id);
  });
  return changed;
}

export const setFunding: CommandHandler<CommandOf<'setFunding'>> = {
  validate(_state, cmd) {
    if (!isDepartment(cmd.department)) return rejected('invalid_value', 'department must be one of DEPARTMENTS');
    if (!isFundingLevel(cmd.level, cmd.department)) {
      return rejected('invalid_value', `level must be a whole percent ${F.min}..${fundingMax(cmd.department)} in steps of ${F.step}`);
    }
    return accepted();
  },
  apply(state, cmd, _validation, ctx) {
    const moved = state.economy.funding[cmd.department] !== cmd.level;
    // No world change: a funding level changes no tile or model (P2-08); readers key on `fundingKey`.
    applyDepartmentFunding(state, cmd.department, cmd.level);
    // The park effect follows funding at once (P2-02 keeps it in desirability, which growth reads).
    if (moved && cmd.department === 'parks' && fundingMovesParks(state)) refreshParkEffect(state, ctx);
    // The output of power plants and water buildings follows their funding (P3-10, AP-37): the networks change at once.
    if (moved && (cmd.department === 'power' || cmd.department === 'water')) recomputeUtilities(state, ctx.changes.dirty);
  },
};

/** What `setBuildingFunding` may not do, or `null` (shared by the command and previews). */
export function buildingFundingIssue(state: GameState, cmd: CommandOf<'setBuildingFunding'>): ValidationResult | null {
  const b = typeof cmd.id === 'number' ? getBuilding(state, cmd.id) : undefined;
  if (!b) return rejected('unknown_building', `no building ${String(cmd.id)}`);
  if (cmd.funding === undefined && cmd.fleetFunding === undefined) return rejected('invalid_value', 'give funding, fleetFunding or both');
  const range = `a whole percent ${BF.min}..${BF.max} in steps of ${BF.step}`;
  if (cmd.funding !== undefined) {
    if (!hasOwnFunding(b.kind)) return rejected('no_own_funding', `a ${b.kind} follows its department's funding`);
    if (!isBuildingFundingLevel(cmd.funding)) return rejected('invalid_value', `funding must be ${range}`);
  }
  if (cmd.fleetFunding !== undefined) {
    if (!hasFleet(b.kind)) return rejected('no_own_funding', `a ${b.kind} has no buses or ambulances`);
    if (!isBuildingFundingLevel(cmd.fleetFunding)) return rejected('invalid_value', `fleetFunding must be ${range}`);
  }
  return null;
}

export const setBuildingFunding: CommandHandler<CommandOf<'setBuildingFunding'>> = {
  validate(state, cmd) {
    return buildingFundingIssue(state, cmd) ?? accepted();
  },
  apply(state, cmd, _validation, ctx) {
    const b = getBuilding(state, cmd.id)!;
    const moved = cmd.funding !== undefined && b.funding !== cmd.funding;
    if (cmd.funding !== undefined) b.funding = cmd.funding;
    if (cmd.fleetFunding !== undefined) b.fleetFunding = cmd.fleetFunding;
    // A power plant's output follows its funding (P3-10, AP-17): the networks change at once. The waste-to-energy
    // plant's funding changes what it burns, so its power only from the next month (P3-09).
    if (moved && producesFor(b.kind) === 'power') recomputeUtilities(state, ctx.changes.dirty);
  },
};

const LOAN_ISSUES: Record<LoanRefusal, IssueCode> = { amount: 'loan_amount', count: 'loan_limit', debt: 'debt_limit' };

/** What `takeLoan { amount }` may not do now, or `null` (shared by the command and the budget window). */
export function takeLoanIssue(state: GameState, amount: unknown): ValidationResult | null {
  const L = BALANCE.loans;
  const refusal = loanRefusal(state.economy.loans, typeof amount === 'number' ? amount : Number.NaN);
  if (refusal === null) return null;
  const why: Record<LoanRefusal, string> = {
    amount: `amount must be ${L.min}..${L.max} in steps of ${L.step}`,
    count: `at most ${L.maxCount} loans at once`,
    debt: `at most ${L.maxDebt} owed in all`,
  };
  return rejected(LOAN_ISSUES[refusal], why[refusal]);
}

export const takeLoan: CommandHandler<CommandOf<'takeLoan'>> = {
  validate(state, cmd) {
    return takeLoanIssue(state, cmd.amount) ?? accepted();
  },
  apply(state, cmd) {
    const loan = newLoan(state.tick, cmd.amount);
    state.economy.loans.push(loan);
    receiveLoan(state.economy, loan.principal);
  },
};
