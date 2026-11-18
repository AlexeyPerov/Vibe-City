// Finance (GAME_DESIGN proto-2 §4, P2-03; proto-3 §1, P3-01): what funding does to upkeep and capacity, the
// monthly upkeep of everything the city pays for (exact per item, each line rounded once a month, P3-D04), taxes, the one loan and the ledger of the open month. Pure functions;
// the writers are the month close (economy.ts) and the commands (apply.ts, rules/cmd-finance.ts). The
// forecast (forecast.ts) runs the same functions forward, so it cannot disagree with a real close.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, EXPENSE_LINES, type ExpenseLine } from '../config/civic.ts';
import { emptyExpenses, ledgerClosing, loanInterest, loanPrincipalPart, type CashLedger, type LoanState, type MonthCashflow } from '../contracts.ts';
import type { CityStats, EconomyState, FundingLevels, GameState, PerZone } from '../state.ts';
import { RoadType, ZoneType, type Department } from '../types.ts';

const F = BALANCE.funding;

// ---------------------------------------------------------------- funding

/**
 * Monthly expense of something with full upkeep `full` at `funding` percent (GAME_DESIGN proto-2 §4.1),
 * exact: `full · (baseShare + (1 − baseShare) · funding / 100)`. A base share is due even at 0%, so a
 * building that stands costs money whether it works or not. The budget line sums exact amounts and rounds
 * once (`operatingExpenses`, P3-D04).
 */
export function exactUpkeepAtFunding(full: number, funding: number): number {
  return full * (F.baseShare + ((1 - F.baseShare) * funding) / 100);
}

/** `exactUpkeepAtFunding` in whole dollars: what one building alone costs a month (inspector, tool preview). */
export function upkeepAtFunding(full: number, funding: number): number {
  return roundMoney(exactUpkeepAtFunding(full, funding));
}

/** Working capacity of a facility with `nominal` capacity at `funding` percent: whole units, rounded down. */
export function effectiveCapacity(nominal: number, funding: number): number {
  return Math.floor((nominal * funding) / 100);
}

// ---------------------------------------------------------------- money rounding (P3-D04)

/**
 * Whole dollars of an exact amount: `Math.round`, a half goes up (DECISIONS proto-3 P3-D04). The amount is
 * first snapped to millionths, so binary noise of a sum of rates (7 × 0.1 = 0.7000000000000001, 0.45 read
 * as 0.44999…) cannot move it across a half.
 */
export function roundMoney(exact: number): number {
  return Math.round(Math.round(exact * 1e6) / 1e6);
}

// ---------------------------------------------------------------- upkeep

/** One thing the city pays for every month, whether it works or not. */
export interface UpkeepItem {
  line: ExpenseLine;
  /**
   * Monthly upkeep: fixed when `department` is `null`, at 100% funding otherwise. May be fractional (a rate
   * per tile × tiles): items join their line exactly, the line is rounded once (P3-D04).
   */
  full: number;
  /** Department whose funding scales the variable part (`exactUpkeepAtFunding`); `null` for a fixed cost. */
  department: Department | null;
}

/** Lists what one part of the city costs, item by item. */
export type UpkeepSource = (state: GameState, add: (item: UpkeepItem) => void) => void;

/** Ordinary road tiles (the highway is free). */
export function countRoadTiles(state: GameState): number {
  const { road } = state.world;
  let tiles = 0;
  for (let i = 0; i < road.length; i++) if (road[i] === RoadType.Road) tiles += 1;
  return tiles;
}

/** Roads: `money.road.upkeep` (0.10) per ordinary tile, one item for the network (GAME_DESIGN proto-3 §1). */
export const roadUpkeep: UpkeepSource = (state, add) => {
  add({ line: 'roads', full: countRoadTiles(state) * BALANCE.money.road.upkeep, department: null });
};

/**
 * Every placed building by its catalog record, in any state — under construction, without a road or
 * resources, unfunded — while it stands (GAME_DESIGN §4.1). Utilities are fixed, civic kinds scale with
 * their department's funding. R/C/I have no upkeep.
 */
export const buildingUpkeep: UpkeepSource = (state, add) => {
  for (const b of state.buildings) {
    const spec = catalogSpec(b.kind);
    if (spec) add({ line: spec.expenseLine, full: spec.upkeep, department: spec.department });
  }
};

/** Landfill tiles of the city (any contents). */
export function countLandfillTiles(state: GameState): number {
  const { zone } = state.world;
  let tiles = 0;
  for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) tiles += 1;
  return tiles;
}

/**
 * Landfills (GAME_DESIGN §5.3, proto-3 §2): `money.landfill.upkeepPerTile` for every landfill tile whatever
 * it holds, scaled by waste funding like a department object; one item for the whole zone.
 */
export const landfillUpkeep: UpkeepSource = (state, add) => {
  const tiles = countLandfillTiles(state);
  if (tiles > 0) add({ line: 'waste', full: tiles * BALANCE.money.landfill.upkeepPerTile, department: 'waste' });
};

/**
 * Everything the monthly expenses consist of. A system with standing costs of its own adds one source
 * here (P3-04 ordinances, P3-09 the collection fee); the close, the inspector and the forecast all read
 * this list.
 */
export const UPKEEP_SOURCES: readonly UpkeepSource[] = [roadUpkeep, buildingUpkeep, landfillUpkeep];

/** What one item costs this month at the city's current funding, exact (not rounded). */
export function upkeepOf(item: UpkeepItem, funding: FundingLevels): number {
  return item.department === null ? item.full : exactUpkeepAtFunding(item.full, funding[item.department]);
}

/**
 * The month's upkeep by line before rounding: every item of every source at the current funding, summed
 * exactly. `operatingExpenses` rounds each line once; a preview takes the change of a rounded line.
 */
export function exactExpenses(state: GameState): Record<ExpenseLine, number> {
  const out = emptyExpenses();
  const { funding } = state.economy;
  const add = (item: UpkeepItem): void => {
    out[item.line] += upkeepOf(item, funding);
  };
  for (const source of UPKEEP_SOURCES) source(state, add);
  return out;
}

/**
 * Operating expenses of a month by line: the exact upkeep of every source at the current funding summed
 * per line and rounded once (`roundMoney`, P3-D04: 7 road tiles cost 1, 4 cost 0, 1 000 cost 100; no
 * remainder carries over), plus `interest` on the loan line. Whole dollars. Pure: the forecast calls it
 * for future months too.
 */
export function operatingExpenses(state: GameState, interest = 0): Record<ExpenseLine, number> {
  const out = exactExpenses(state);
  for (const line of EXPENSE_LINES) out[line] = roundMoney(out[line]);
  out.loanInterest += interest;
  return out;
}

/**
 * How much a whole line of the month changes when `added` (exact, may be negative) joins it: the line is
 * rounded once, so this is the honest change of the bill — a 7-tile road on an empty network adds 1, a
 * 4-tile one 0. Tool previews of networks and landfill use it.
 */
export function lineUpkeepChange(state: GameState, line: ExpenseLine, added: number): number {
  const exact = exactExpenses(state)[line];
  return roundMoney(exact + added) - roundMoney(exact);
}

export function sumExpenses(expenses: Readonly<Record<ExpenseLine, number>>): number {
  let total = 0;
  for (const line of EXPENSE_LINES) total += expenses[line];
  return total;
}

// ---------------------------------------------------------------- taxes

/** Tax income of a month at the set (not effective) rates, whole dollars per zone (GAME_DESIGN §9.4). */
export function taxIncome(stats: Pick<CityStats, 'population' | 'jobsC' | 'jobsI' | 'jobFill'>, taxRates: PerZone<number>): PerZone<number> {
  const { incomePerUnit } = BALANCE.economy;
  return {
    R: Math.round((stats.population * incomePerUnit.R * taxRates.R) / 100),
    C: Math.round((stats.jobsC * stats.jobFill * incomePerUnit.C * taxRates.C) / 100),
    I: Math.round((stats.jobsI * stats.jobFill * incomePerUnit.I * taxRates.I) / 100),
  };
}

// ---------------------------------------------------------------- loan

/** The loan `takeLoan` gives at `tick` (GAME_DESIGN §4.3): the whole principal, nothing repaid yet. */
export function newLoan(tick: number): LoanState {
  const { principal, termMonths, annualRateBp } = BALANCE.loan;
  const loan = { principal, outstanding: principal, termMonths, annualRateBp, monthsPaid: 0, takenTick: tick };
  return { ...loan, payment: loanPrincipalPart(loan) };
}

/** What the next month close takes: interest on the outstanding amount, then a principal part. */
export interface LoanPayment {
  /** `round(outstanding · annualRateBp / 120 000)`: an operating expense (`loanInterest`). */
  interest: number;
  /** Equal whole parts rounded down; the last payment takes the rest. A cash outflow, not an expense. */
  principal: number;
}

export const NO_PAYMENT: Readonly<LoanPayment> = Object.freeze({ interest: 0, principal: 0 });

export function loanPaymentDue(loan: LoanState | null | undefined): LoanPayment {
  if (!loan) return NO_PAYMENT;
  const interest = loanInterest(loan);
  const last = loan.monthsPaid >= loan.termMonths - 1;
  const principal = last ? loan.outstanding : Math.min(loan.outstanding, loanPrincipalPart(loan));
  return { interest, principal };
}

/** The loan after its due payment; `null` once the last one is made (the record goes, GAME_DESIGN §4.3). */
export function loanAfterPayment(loan: LoanState): LoanState | null {
  const { principal } = loanPaymentDue(loan);
  const outstanding = loan.outstanding - principal;
  if (outstanding <= 0) return null;
  return { ...loan, outstanding, monthsPaid: loan.monthsPaid + 1 };
}

/** What the next month close takes for every outstanding loan together. */
export function loansPaymentDue(loans: readonly LoanState[]): LoanPayment {
  let interest = 0;
  let principal = 0;
  for (const loan of loans) {
    const due = loanPaymentDue(loan);
    interest += due.interest;
    principal += due.principal;
  }
  return { interest, principal };
}

/** The loans after their due payments, in the same order, without those just repaid. */
export function loansAfterPayment(loans: readonly LoanState[]): LoanState[] {
  const out: LoanState[] = [];
  for (const loan of loans) {
    const next = loanAfterPayment(loan);
    if (next) out.push(next);
  }
  return out;
}

/** Outstanding principal of every loan together. */
export function totalDebt(loans: readonly LoanState[]): number {
  let debt = 0;
  for (const loan of loans) debt += loan.outstanding;
  return debt;
}

export interface LoanScheduleRow {
  /** 1 for the first close (the month the loan was taken), up to the term. */
  month: number;
  interest: number;
  principal: number;
  /** Outstanding after this payment. */
  outstanding: number;
}

export interface LoanSchedule {
  rows: LoanScheduleRow[];
  totalInterest: number;
  totalPrincipal: number;
  /** Everything the loan still costs: interest plus principal. */
  totalPaid: number;
}

/**
 * The remaining payments of `loan` (or of a new loan: `newLoan(tick)`), shown before `takeLoan` and in
 * the budget (GAME_DESIGN §4.3: schedule and total price are visible before confirming).
 */
export function loanSchedule(loan: LoanState | null): LoanSchedule {
  const rows: LoanScheduleRow[] = [];
  let totalInterest = 0;
  let totalPrincipal = 0;
  let current = loan;
  while (current) {
    const { interest, principal } = loanPaymentDue(current);
    totalInterest += interest;
    totalPrincipal += principal;
    rows.push({ month: current.monthsPaid + 1, interest, principal, outstanding: current.outstanding - principal });
    current = loanAfterPayment(current);
  }
  return { rows, totalInterest, totalPrincipal, totalPaid: totalInterest + totalPrincipal };
}

// ---------------------------------------------------------------- ledger

/**
 * A paid command: funds go down by `cost` and the ledger books it as a one-off capital outflow
 * (construction, zoning, demolition). The only way commands spend money (apply.ts).
 */
export function chargeCapital(economy: EconomyState, cost: number): void {
  if (!Number.isSafeInteger(cost) || cost < 0) throw new RangeError(`chargeCapital: cost must be a whole number ≥ 0, got ${cost}`);
  economy.funds -= cost;
  economy.ledger.capitalOutflows += cost;
}

/**
 * An undo's refund (P2-D52): the money comes back and the open month's capital outflows shrink by the same
 * amount, so the month reads as if the undone action had never been paid. Never more than the month spent.
 */
export function refundCapital(economy: EconomyState, amount: number): void {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > economy.ledger.capitalOutflows) {
    throw new RangeError(`refundCapital: amount must be a whole number in 0..${economy.ledger.capitalOutflows}, got ${amount}`);
  }
  economy.funds += amount;
  economy.ledger.capitalOutflows -= amount;
}

/** A loan draw: the money arrives at once and is booked as a loan draw, not as income. */
export function receiveLoan(economy: EconomyState, amount: number): void {
  economy.funds += amount;
  economy.ledger.loanDraws += amount;
}

/** The money side of a closed month, from its ledger: `closingFunds` follows from the flows. */
export function cashflowOf(l: CashLedger): MonthCashflow {
  return {
    openingFunds: l.openingFunds,
    taxes: l.taxes.R + l.taxes.C + l.taxes.I,
    loanDraws: l.loanDraws,
    capitalOutflows: l.capitalOutflows,
    operatingExpenses: sumExpenses(l.operating),
    principalPaid: l.principalPaid,
    closingFunds: ledgerClosing(l),
  };
}
