// Finance (GAME_DESIGN proto-2 §4, P2-03; proto-3 §1, §3, P3-01, P3-02): what funding does to upkeep, the
// monthly upkeep of everything the city pays for (exact per item, each line rounded once a month, P3-D04),
// taxes, the loans and the ledger of the open month. Pure functions;
// the writers are the month close (economy.ts) and the commands (apply.ts, rules/cmd-finance.ts). The
// forecast (forecast.ts) runs the same functions forward, so it cannot disagree with a real close.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, EXPENSE_LINES, type ExpenseLine } from '../config/civic.ts';
import { annuityPayment, emptyExpenses, ledgerClosing, loanInterest, loanPrincipalDue, type CashLedger, type LoanState, type MonthCashflow } from '../contracts.ts';
import type { CityStats, EconomyState, GameState, PerZone } from '../state.ts';
import { DEVELOPER_TYPES, RoadType, ZONE_KEYS, ZoneType, type BuildingKind, type PerType, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { PipeCode, PowerLineCode } from '../world/world.ts';
import { fundingOf } from './funding.ts';
import { ordinanceUpkeep } from './ordinances.ts';
import { wearUpkeepFactor } from './wear.ts';
import { collectionFeeUpkeep } from './waste.ts';
import { stageIncomeFactor } from './stages.ts';
import { percentOf } from './taxes.ts';

// ---------------------------------------------------------------- funding

/**
 * Monthly expense of something with full upkeep `full` at `funding` percent (GAME_DESIGN proto-3 §3),
 * exact: `full · funding / 100` — proportional, nothing at 0 % (BALANCE §5; the proto-2 base share is
 * gone, P3-02). A building under construction or idle pays the same. The budget line sums exact amounts
 * and rounds once (`operatingExpenses`, P3-D04).
 */
export function exactUpkeepAtFunding(full: number, funding: number): number {
  return (full * funding) / 100;
}

/** `exactUpkeepAtFunding` in whole dollars: what one building alone costs a month (inspector, tool preview). */
export function upkeepAtFunding(full: number, funding: number): number {
  return roundMoney(exactUpkeepAtFunding(full, funding));
}

/**
 * Exact monthly upkeep of a catalog kind at staff funding `staff` and fleet funding `fleet` (GAME_DESIGN
 * §3): schools and health split their upkeep into staff and buses or ambulances (`fleetShare`, AP-21), each
 * part at its own funding; every other kind pays `upkeep · staff / 100`. R/C/I cost nothing.
 */
export function kindUpkeepAt(kind: BuildingKind, staff: number, fleet: number = staff): number {
  const spec = catalogSpec(kind);
  if (!spec) return 0;
  const fleetPart = spec.upkeep * spec.fleetShare;
  return exactUpkeepAtFunding(spec.upkeep - fleetPart, staff) + exactUpkeepAtFunding(fleetPart, fleet);
}

/**
 * Exact monthly upkeep of a placed building at the funding it has (`fundingOf`: its own or its department's), its
 * fleet at `fleetFunding`, × the growth of upkeep by its share of life (`wearUpkeepFactor`, P4-03); a ruin costs
 * nothing (AP-30).
 */
export function buildingUpkeepOf(state: GameState, b: Pick<Building, 'kind' | 'funding' | 'fleetFunding' | 'wear' | 'state'>): number {
  if (b.state === 'abandoned') return 0;
  return kindUpkeepAt(b.kind, fundingOf(state, b), b.fleetFunding) * wearUpkeepFactor(b);
}

/**
 * Working capacity of something with `nominal` capacity at `funding` percent, linear: whole units, rounded
 * down. Waste plants and landfill intake (AP-17, P3-09); schools and health follow their curves (`servicePlaces`).
 */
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
   * What it costs this month at the funding in effect, exact. May be fractional (a rate per tile × tiles,
   * a share of upkeep): items join their line exactly, the line is rounded once (P3-D04).
   */
  amount: number;
}

/**
 * What the month close knows that a source cannot read from the state: the units the waste step of the same
 * close collected (P3-09, the collection fee). Absent outside a close: a source then estimates the coming month.
 */
export interface CloseFacts {
  collected: number;
}

/** Lists what one part of the city costs, item by item. */
export type UpkeepSource = (state: GameState, add: (item: UpkeepItem) => void, close?: CloseFacts) => void;

/** Ordinary road tiles (the highway is free). */
export function countRoadTiles(state: GameState): number {
  const { road } = state.world;
  let tiles = 0;
  for (let i = 0; i < road.length; i++) if (road[i] === RoadType.Road) tiles += 1;
  return tiles;
}

/** Roads: `money.road.upkeep` (0.10) per ordinary tile, one item for the network (GAME_DESIGN proto-3 §1). */
export const roadUpkeep: UpkeepSource = (state, add) => {
  add({ line: 'roads', amount: countRoadTiles(state) * BALANCE.money.road.upkeep });
};

/**
 * Every placed building by its catalog record, in any state — under construction, without a road or
 * resources, unfunded — while it stands (GAME_DESIGN §4.1): `buildingUpkeepOf`, at its own funding (police,
 * fire, schools and health with their fleet, power plants, the waste-to-energy plant) or its department's
 * (parks, recycling); water buildings at 100 %. R/C/I have no upkeep.
 */
export const buildingUpkeep: UpkeepSource = (state, add) => {
  for (const b of state.buildings) {
    const spec = catalogSpec(b.kind);
    if (spec) add({ line: spec.expenseLine, amount: buildingUpkeepOf(state, b) });
  }
};

/** Power line tiles of the city (P4-01). */
export function countPowerLineTiles(state: GameState): number {
  const { powerLine } = state.world;
  let tiles = 0;
  for (let i = 0; i < powerLine.length; i++) if (powerLine[i] === PowerLineCode.Line) tiles += 1;
  return tiles;
}

/** The exact monthly upkeep of `tiles` power line tiles: 0.10 a tile × the power department's level / 100 (P4-01). */
export function powerLineUpkeepOf(state: GameState, tiles: number): number {
  return exactUpkeepAtFunding(tiles * BALANCE.networks.powerLine.upkeep, state.economy.funding.power);
}

/**
 * Power lines (GAME_DESIGN proto-4 §1, §10): `networks.powerLine.upkeep` (0.10, BALANCE §4 P) per tile, scaled by the
 * power department's level like its plants — lines have no funding of their own (P4-D07); one item of the power line.
 */
export const powerLineUpkeep: UpkeepSource = (state, add) => {
  const tiles = countPowerLineTiles(state);
  if (tiles > 0) add({ line: 'power', amount: powerLineUpkeepOf(state, tiles) });
};

/** Pipe tiles of the city, whole or broken (P4-02). */
export function countPipeTiles(state: GameState): number {
  const { pipe } = state.world;
  let tiles = 0;
  for (let i = 0; i < pipe.length; i++) if (pipe[i] !== PipeCode.None) tiles += 1;
  return tiles;
}

/** The exact monthly upkeep of `tiles` pipe tiles: 0.10 a tile × the water department's level / 100 (P4-02). */
export function pipeUpkeepOf(state: GameState, tiles: number): number {
  return exactUpkeepAtFunding(tiles * BALANCE.networks.pipe.upkeep, state.economy.funding.water);
}

/**
 * Pipes (GAME_DESIGN proto-4 §1, §10): `networks.pipe.upkeep` (0.10, BALANCE §4, §15 P) per tile, whole or broken,
 * scaled by the water department's level — pipes have no funding of their own (P4-D07); one item of the water line.
 */
export const pipeUpkeep: UpkeepSource = (state, add) => {
  const tiles = countPipeTiles(state);
  if (tiles > 0) add({ line: 'water', amount: pipeUpkeepOf(state, tiles) });
};

/** Landfill tiles of the city (any contents). */
export function countLandfillTiles(state: GameState): number {
  const { zone } = state.world;
  let tiles = 0;
  for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) tiles += 1;
  return tiles;
}

/**
 * Landfills (GAME_DESIGN proto-3 §2, §13): `money.landfill.upkeepPerTile` for every landfill tile whatever
 * it holds, scaled by waste funding like a department object; one item for the whole zone. The collection
 * fee is another item of the waste line (`collectionFeeUpkeep`, P3-09).
 */
export const landfillUpkeep: UpkeepSource = (state, add) => {
  const tiles = countLandfillTiles(state);
  if (tiles > 0) add({ line: 'waste', amount: exactUpkeepAtFunding(tiles * BALANCE.money.landfill.upkeepPerTile, state.economy.funding.waste) });
};

/**
 * Everything the monthly expenses consist of. A system with standing costs of its own adds one source
 * here (P3-04 the ordinances in force, `ordinanceUpkeep`; P4-01 power lines, `powerLineUpkeep`; P4-02 pipes, `pipeUpkeep`; P3-09 the collection fee, `collectionFeeUpkeep` —
 * waste.ts, a hoisted function: the import cycle is safe); the close, the inspector and the forecast all read
 * this list.
 */
export const UPKEEP_SOURCES: readonly UpkeepSource[] = [roadUpkeep, powerLineUpkeep, pipeUpkeep, buildingUpkeep, landfillUpkeep, collectionFeeUpkeep, ordinanceUpkeep];

/**
 * The month's upkeep by line before rounding: every item of every source at the current funding, summed
 * exactly. `operatingExpenses` rounds each line once; a preview takes the change of a rounded line. `close`:
 * what the month close knows (the units collected); without it the collection fee is the coming month's estimate.
 */
export function exactExpenses(state: GameState, close?: CloseFacts): Record<ExpenseLine, number> {
  const out = emptyExpenses();
  const add = (item: UpkeepItem): void => {
    out[item.line] += item.amount;
  };
  for (const source of UPKEEP_SOURCES) source(state, add, close);
  return out;
}

/**
 * Operating expenses of a month by line: the exact upkeep of every source at the current funding summed
 * per line and rounded once (`roundMoney`, P3-D04: 7 road tiles cost 1, 4 cost 0, 1 000 cost 100; no
 * remainder carries over), plus `interest` on the loan line. Whole dollars. Pure: the forecast calls it
 * for future months too. `close`: what the month close knows (`exactExpenses`).
 */
export function operatingExpenses(state: GameState, interest = 0, close?: CloseFacts): Record<ExpenseLine, number> {
  const out = exactExpenses(state, close);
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

/**
 * Tax income a month per resident (R) or filled job (C, I) of a building at a 100 % rate (GAME_DESIGN proto-3 §5):
 * `taxes.incomePerUnit` (AP-01) × its stage's factor (AP-02: larger buildings pay less per head; by stage 1–8 since
 * P5-02, `stageIncomeFactor`).
 */
export function incomePerUnitOf(b: Pick<Building, 'kind' | 'stage' | 'developer'> & { kind: ZoneKey }): number {
  return BALANCE.taxes.incomePerUnit[b.kind] * stageIncomeFactor(b);
}

/**
 * Tax income of a month at the rates set now (not the remembered peak: income follows the current rate,
 * GAME_DESIGN proto-3 §5), whole dollars per zone: for each developer type its rate (tenths of a percent, P5-03) ×
 * income per unit of the stage × its occupied residents or jobs (`taxUnits`: occupancy, AP-55, and the −25 % a level of a
 * building that declined), summed over the types of the zone and rounded once per zone. Proto-2's job fill is gone:
 * occupancy fills the jobs (P5-03). Income by type and building value — P5-06.
 */
export function taxIncome(stats: Pick<CityStats, 'taxUnits'>, taxRates: PerType<number>): PerZone<number> {
  const out: PerZone<number> = { R: 0, C: 0, I: 0 };
  const sums: PerZone<number> = { R: 0, C: 0, I: 0 };
  for (const t of DEVELOPER_TYPES) {
    const zone = BALANCE.developers.types[t].zone;
    sums[zone] += (stats.taxUnits[t] * BALANCE.taxes.incomePerUnit[zone] * percentOf(taxRates[t])) / 100;
  }
  for (const zone of ZONE_KEYS) out[zone] = roundMoney(sums[zone]);
  return out;
}

// ---------------------------------------------------------------- loans (GAME_DESIGN proto-3 §4)

/**
 * The loan `takeLoan { amount }` gives at `tick`: the whole amount, nothing repaid yet, the SC4 term and
 * rate (`BALANCE.loans`) and its annuity payment.
 */
export function newLoan(tick: number, amount: number): LoanState {
  const { termMonths, annualRateBp } = BALANCE.loans;
  const loan = { principal: amount, outstanding: amount, termMonths, annualRateBp, monthsPaid: 0, takenTick: tick };
  return { ...loan, payment: annuityPayment(loan) };
}

/** What the next month close takes. */
export interface LoanPayment {
  /** `round(outstanding · annualRateBp / 120 000)`: an operating expense (`loanInterest`). */
  interest: number;
  /** `payment − interest`; the last payment takes the rest. A cash outflow, not an expense. */
  principal: number;
}

export const NO_PAYMENT: Readonly<LoanPayment> = Object.freeze({ interest: 0, principal: 0 });

export function loanPaymentDue(loan: LoanState | null | undefined): LoanPayment {
  if (!loan) return NO_PAYMENT;
  return { interest: loanInterest(loan), principal: loanPrincipalDue(loan) };
}

/** The loan after its due payment; `null` once the last one is made (the record goes, GAME_DESIGN §4.3). */
export function loanAfterPayment(loan: LoanState): LoanState | null {
  const outstanding = loan.outstanding - loanPrincipalDue(loan);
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

/** The bounds `takeLoan` checks (`BALANCE.loans`; tests pass others). */
export interface LoanLimits {
  readonly maxCount: number;
  readonly step: number;
  readonly min: number;
  readonly max: number;
  readonly maxDebt: number;
}

/** Why a new loan of `amount` cannot be taken now, or `null` (`takeLoan`, its preview and the budget window). */
export type LoanRefusal = 'amount' | 'count' | 'debt';

/**
 * What stops a loan of `amount` next to `loans` (GAME_DESIGN proto-3 §4, BALANCE §6): `amount` — not a
 * whole step of 5 000 in 5 000..200 000; `count` — 10 loans already run; `debt` — the outstanding total
 * with it would pass 2 000 000. Funds do not matter (a loan is allowed with negative funds). `limits`
 * exist for tests: with the SC4 numbers 10 × 200 000 is exactly the debt cap, so `debt` binds only
 * through `count`.
 */
export function loanRefusal(loans: readonly LoanState[], amount: number, limits: LoanLimits = BALANCE.loans): LoanRefusal | null {
  if (!Number.isSafeInteger(amount) || amount < limits.min || amount > limits.max || amount % limits.step !== 0) return 'amount';
  if (loans.length >= limits.maxCount) return 'count';
  if (totalDebt(loans) + amount > limits.maxDebt) return 'debt';
  return null;
}

/** The largest amount a new loan may have now (0: none may be taken). */
export function largestLoan(loans: readonly LoanState[], limits: LoanLimits = BALANCE.loans): number {
  if (loans.length >= limits.maxCount) return 0;
  const room = Math.min(limits.max, limits.maxDebt - totalDebt(loans));
  const amount = Math.floor(room / limits.step) * limits.step;
  return amount >= limits.min ? amount : 0;
}

export interface LoanScheduleRow {
  /** 1 for the next close (for a new loan: the month it is taken), counting on. */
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
  /** Everything the loans still cost: interest plus principal. */
  totalPaid: number;
}

/**
 * The remaining payments of every loan in `loans` together, month by month from the next close on, until
 * the last one is repaid — or the first `months` of them. The month close takes exactly these amounts
 * (`loansPaymentDue`, `loansAfterPayment`), so the budget window's schedule and the forecast (which reads
 * its first 12 rows) cannot disagree with the closes (GAME_DESIGN proto-3 §4).
 */
export function loansSchedule(loans: readonly LoanState[], months = Number.POSITIVE_INFINITY): LoanSchedule {
  const rows: LoanScheduleRow[] = [];
  let totalInterest = 0;
  let totalPrincipal = 0;
  let current: readonly LoanState[] = loans;
  for (let month = 1; month <= months && current.length > 0; month++) {
    const { interest, principal } = loansPaymentDue(current);
    current = loansAfterPayment(current);
    totalInterest += interest;
    totalPrincipal += principal;
    rows.push({ month, interest, principal, outstanding: totalDebt(current) });
  }
  return { rows, totalInterest, totalPrincipal, totalPaid: totalInterest + totalPrincipal };
}

/** The remaining payments of one loan (or of an offer: `newLoan(tick, amount)`), shown before `takeLoan`. */
export function loanSchedule(loan: LoanState | null): LoanSchedule {
  return loansSchedule(loan ? [loan] : []);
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
    gambling: l.gambling,
    loanDraws: l.loanDraws,
    capitalOutflows: l.capitalOutflows,
    operatingExpenses: sumExpenses(l.operating),
    principalPaid: l.principalPaid,
    closingFunds: ledgerClosing(l),
  };
}
