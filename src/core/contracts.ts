// Contracts of the proto-2 and proto-3 data that the systems produce (P2-00, P3-00): shapes, units and
// invariants fixed before the systems exist, so the simulation, inspector, forecast, UI and saves agree.
// Nothing here runs the systems; the few functions are the invariant checks every producer and loader
// must pass. The saved storage itself (density, building fields, funding, loans, strikes, tax memory,
// ordinances, options, incidents, waste store) is in state.ts and world/. Owner of each part: see its
// comment, specs/proto-2/ARCHITECTURE.md §2–§3 and specs/proto-3/ARCHITECTURE.md §2.

import { EXPENSE_LINES, type ExpenseLine } from './config/civic.ts';
import type { MonthReport, PerZone } from './state.ts';
import { DEVELOPER_TYPES, type Department, type PlaceableKind, type ServiceKind, type TileIndex } from './types.ts';

// ---------------------------------------------------------------- finance (P2-03)

/**
 * A loan of `economy.loans` (GAME_DESIGN proto-3 §4, SC4 annuity — BALANCE §6; the record is dropped after
 * the last payment). Whole dollars; the rate in basis points a year. Every month close, starting with the
 * month it was taken, charges interest `round(outstanding · annualRateBp / 120 000)` (an operating
 * expense) and repays `payment − interest` of principal (a cash outflow); the last payment, at month
 * `termMonths`, repays whatever is left. `payment` is the annuity `⌊P · r / (1 − (1 + r)^−n)⌋`,
 * r = annualRateBp / 120 000 (`annuityPayment`): 123 for 10 000, 2 479 for 200 000 at 8.5 % over 120.
 */
export interface LoanState {
  principal: number;
  outstanding: number;
  termMonths: number;
  /** Interest a year in basis points (850 = 8.5 %). */
  annualRateBp: number;
  /** The regular monthly payment, interest and principal together (`annuityPayment`). */
  payment: number;
  /** Closed months paid so far, 0..termMonths − 1 while outstanding. */
  monthsPaid: number;
  /** Tick of the `takeLoan` command. */
  takenTick: number;
}

/**
 * The annuity payment of a loan: `⌊P · r / (1 − (1 + r)^−n)⌋` with r = annualRateBp / 120 000 (BALANCE §6
 * P: 8.5 % a year, r = 0.085 / 12). `(1 + r)^n` is a loop of multiplications, not `Math.pow`, so every
 * engine computes the same whole dollars (D-15). Without interest: `⌊P / n⌋`.
 */
export function annuityPayment(loan: Pick<LoanState, 'principal' | 'termMonths' | 'annualRateBp'>): number {
  const { principal, termMonths, annualRateBp } = loan;
  if (annualRateBp === 0) return Math.floor(principal / termMonths);
  const r = annualRateBp / 120_000;
  let growth = 1;
  for (let k = 0; k < termMonths; k++) growth *= 1 + r;
  return Math.floor((principal * r) / (1 - 1 / growth));
}

/** Interest of a month on the outstanding amount: `round(outstanding · annualRateBp / 120 000)`. */
export function loanInterest(loan: Pick<LoanState, 'outstanding' | 'annualRateBp'>): number {
  return Math.round((loan.outstanding * loan.annualRateBp) / 120_000);
}

/**
 * Principal the next close repays: `payment − interest` (never more than what is owed, never below 0);
 * the last payment of the term takes all that is left.
 */
export function loanPrincipalDue(loan: LoanState): number {
  if (loan.monthsPaid >= loan.termMonths - 1) return loan.outstanding;
  return Math.max(0, Math.min(loan.outstanding, loan.payment - loanInterest(loan)));
}

/** What a loan of these terms still owes after `months` payments of its schedule. */
export function outstandingAfter(loan: Pick<LoanState, 'principal' | 'termMonths' | 'annualRateBp' | 'payment'>, months: number): number {
  let current: LoanState = { ...loan, outstanding: loan.principal, monthsPaid: 0, takenTick: 0 };
  for (let k = 0; k < months; k++) {
    current = { ...current, outstanding: current.outstanding - loanPrincipalDue(current), monthsPaid: k + 1 };
  }
  return current.outstanding;
}

function isWhole(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** What is wrong with a loan record, or `null`: bounds, its payment and the outstanding amount its schedule implies. */
export function loanIssue(loan: LoanState): string | null {
  if (!isWhole(loan.principal, 1)) return 'principal: expected a whole number ≥ 1';
  if (!isWhole(loan.termMonths, 1, 1200)) return 'termMonths: expected 1..1200';
  if (!isWhole(loan.annualRateBp, 0, 100_000)) return 'annualRateBp: expected 0..100 000';
  if (!isWhole(loan.monthsPaid, 0, loan.termMonths - 1)) return 'monthsPaid: expected 0..termMonths − 1 while outstanding';
  if (!isWhole(loan.takenTick)) return 'takenTick: expected a whole tick';
  const payment = annuityPayment(loan);
  if (loan.payment !== payment) return `payment: ${loan.payment}, the schedule says ${payment}`;
  const expected = outstandingAfter(loan, loan.monthsPaid);
  return loan.outstanding === expected ? null : `outstanding: ${loan.outstanding}, the schedule says ${expected}`;
}

/**
 * Money of the open month (`economy.ledger`, GAME_DESIGN §4.2): every movement of funds is posted
 * here at the moment it happens — paid commands as `capitalOutflows`, a loan as `loanDraws` — and
 * the month close posts taxes, operating expenses and principal. Whole dollars, flows ≥ 0. A
 * preview or a rejected command posts nothing. Invariant: `ledgerClosing(ledger) === economy.funds`.
 */
export interface CashLedger {
  /** Funds when the month opened. */
  openingFunds: number;
  taxes: PerZone<number>;
  /** Income of the gambling ordinance (P3-04), the one income line besides taxes. */
  gambling: number;
  loanDraws: number;
  /** One-off construction, zoning, demolition costs of the month. */
  capitalOutflows: number;
  operating: Record<ExpenseLine, number>;
  principalPaid: number;
}

/** Every expense line at 0 (a new month, a report without spending). */
export function emptyExpenses(): Record<ExpenseLine, number> {
  return Object.fromEntries(EXPENSE_LINES.map((line) => [line, 0])) as Record<ExpenseLine, number>;
}

/** The ledger of a month that opens with `openingFunds` and has no movement yet. */
export function openLedger(openingFunds: number): CashLedger {
  return { openingFunds, taxes: { R: 0, C: 0, I: 0 }, gambling: 0, loanDraws: 0, capitalOutflows: 0, operating: emptyExpenses(), principalPaid: 0 };
}

export function ledgerClosing(l: CashLedger): number {
  let operating = 0;
  for (const value of Object.values(l.operating)) operating += value;
  return l.openingFunds + l.taxes.R + l.taxes.C + l.taxes.I + l.gambling + l.loanDraws - l.capitalOutflows - operating - l.principalPaid;
}

/** What is wrong with a ledger against the funds it must explain, or `null`. */
export function ledgerIssue(l: CashLedger, funds: number): string | null {
  if (!Number.isSafeInteger(l.openingFunds)) return 'openingFunds: expected a whole number';
  const lines = Object.keys(l.operating ?? {});
  if (lines.length !== EXPENSE_LINES.length || !EXPENSE_LINES.every((line) => lines.includes(line))) {
    return `operating: expected the lines ${EXPENSE_LINES.join(', ')}`;
  }
  const flows: [string, number][] = [
    ['taxes.R', l.taxes.R],
    ['taxes.C', l.taxes.C],
    ['taxes.I', l.taxes.I],
    ['gambling', l.gambling],
    ['loanDraws', l.loanDraws],
    ['capitalOutflows', l.capitalOutflows],
    ['principalPaid', l.principalPaid],
    ...Object.entries(l.operating).map(([line, v]): [string, number] => [`operating.${line}`, v]),
  ];
  const bad = flows.find(([, v]) => !isWhole(v));
  if (bad) return `${bad[0]}: expected a whole number ≥ 0`;
  const closing = ledgerClosing(l);
  return closing === funds ? null : `ledger closes at ${closing}, funds are ${funds}`;
}

/** What a closed month adds to `MonthReport` (P2-03 extends it). `expenses` grows to every `ExpenseLine`. */
export interface MonthCashflow {
  openingFunds: number;
  taxes: number;
  /** Gambling ordinance income (P3-04). */
  gambling: number;
  loanDraws: number;
  capitalOutflows: number;
  operatingExpenses: number;
  principalPaid: number;
  closingFunds: number;
}

export interface MonthReportProto2 {
  /** Taxed population (snapshot of step 1 of the close, ARCHITECTURE §4) and the population after the close. */
  populationForTaxes: number;
  populationEnd: number;
  /** Income of the gambling ordinance (P3-04): an income line of its own, not a tax. */
  gambling: number;
  /** Operating result: taxes + gambling − operating expenses (interest included, principal and one-offs not). */
  operatingNet: number;
  cashflow: MonthCashflow;
}

function sumValues(record: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const value of Object.values(record)) total += value;
  return total;
}

/**
 * What is wrong with a closed month, or `null` (loaders, tests): every expense line whole and ≥ 0, the
 * operating result equal to taxes minus expenses, and a cash flow that adds up, agrees with the taxes
 * and expenses and closes at the report's funds.
 */
export function monthReportIssue(r: MonthReport): string | null {
  const lines = Object.keys(r.expenses ?? {});
  if (lines.length !== EXPENSE_LINES.length || !EXPENSE_LINES.every((line) => lines.includes(line))) {
    return `expenses: expected the lines ${EXPENSE_LINES.join(', ')}`;
  }
  for (const line of EXPENSE_LINES) if (!isWhole(r.expenses[line])) return `expenses.${line}: expected a whole number ≥ 0`;
  for (const z of ['R', 'C', 'I'] as const) if (!isWhole(r.income[z])) return `income.${z}: expected a whole number ≥ 0`;
  if (!Number.isSafeInteger(r.funds)) return 'funds: expected a whole number';
  if (!isWhole(r.gambling)) return 'gambling: expected a whole number ≥ 0';
  if (!isWhole(r.populationForTaxes) || !isWhole(r.populationEnd)) return 'population: expected whole numbers ≥ 0';
  const byType = r.populationByType as Record<string, unknown> | undefined;
  if (typeof byType !== 'object' || byType === null || Object.keys(byType).length !== DEVELOPER_TYPES.length) {
    return `populationByType: expected the types ${DEVELOPER_TYPES.join(', ')}`;
  }
  for (const t of DEVELOPER_TYPES) if (!isWhole(byType[t])) return `populationByType.${t}: expected a whole number ≥ 0`;
  const taxes = r.income.R + r.income.C + r.income.I;
  const operating = sumValues(r.expenses);
  const net = taxes + r.gambling - operating;
  if (r.operatingNet !== net) return `operatingNet: ${r.operatingNet}, taxes + gambling − expenses is ${net}`;
  const c = r.cashflow;
  if (typeof c !== 'object' || c === null) return 'cashflow: expected an object';
  if (!Number.isSafeInteger(c.openingFunds) || !Number.isSafeInteger(c.closingFunds)) return 'cashflow: expected whole funds';
  for (const key of ['taxes', 'gambling', 'loanDraws', 'capitalOutflows', 'operatingExpenses', 'principalPaid'] as const) {
    if (!isWhole(c[key])) return `cashflow.${key}: expected a whole number ≥ 0`;
  }
  if (c.taxes !== taxes || c.gambling !== r.gambling || c.operatingExpenses !== operating) return 'cashflow: taxes, gambling or expenses differ from the report';
  const closing = c.openingFunds + c.taxes + c.gambling + c.loanDraws - c.capitalOutflows - c.operatingExpenses - c.principalPaid;
  if (c.closingFunds !== closing) return `cashflow: closes at ${c.closingFunds}, the flows say ${closing}`;
  return c.closingFunds === r.funds ? null : `cashflow: closes at ${c.closingFunds}, funds are ${r.funds}`;
}

/** One month of the conditional 12-month forecast (GAME_DESIGN §4.2): unchanged city, exact debt schedule. */
export interface ForecastMonth {
  monthStartTick: number;
  taxes: number;
  /** Gambling ordinance income (P3-04). */
  gambling: number;
  operatingExpenses: number;
  interest: number;
  principal: number;
  closingFunds: number;
}

/** What the forecast does not assume; the UI shows them next to it. */
export type ForecastAssumption = 'no_growth' | 'no_demolition' | 'no_new_loans' | 'current_taxes_and_funding' | 'construction_upkeep_included';

export interface Forecast {
  months: ForecastMonth[];
  /** Index into `months` of the first month that closes below zero, or `null`. */
  firstNegative: number | null;
  assumptions: ForecastAssumption[];
}

// ---------------------------------------------------------------- services (P2-04)

/**
 * Why a facility serves nobody, or `working` (GAME_DESIGN §3.1); the first reason wins in this order:
 * construction, no road, no power, no water, unfunded. Upkeep is paid in every status. `worn_out`: a plant or water
 * building at the end of its life that stopped (P4-03), `polluted`: a water pump or tower over water polluted above 512
 * (P4-04) — only utilities have them.
 */
export type FacilityStatus = 'working' | 'construction' | 'no_road' | 'no_power' | 'no_water' | 'unfunded' | 'worn_out' | 'polluted';

export interface FacilityLoad {
  id: number;
  status: FacilityStatus;
  /** Catalog places at 100% funding. */
  nominal: number;
  /**
   * Places at its staff funding without the strike while working (`servicePlaces`, P3-02: up to +10 % above
   * 100 % funding, so it may exceed `nominal`), else 0 — what its grade counts (P3-07).
   */
  places: number;
  /** Places this month: `places` with its department's strike while working, else 0. */
  effective: number;
  served: number;
  /**
   * Who uses it (P3-07): what it serves plus an equal share of the demand still unmet in its radius among
   * the working facilities that reach it; ≥ `served`, not whole. Its grade is `placesGrade(places, users)`.
   */
  users: number;
}

/**
 * Why a consumer is not fully covered, so the inspector and the city summary can tell the causes apart
 * (GAME_DESIGN §3.2, P2-D19): `no_road` — the building itself has no road access; `out_of_range` — no
 * facility of the service within its radius; `not_working` — only facilities that do not work (their
 * `FacilityStatus` says why: construction, road, power, water, funding) reach it; `over_capacity` — a
 * working facility reaches it, but its capacity went to nearer consumers. `none` once fully served.
 */
export type CoverageGap = 'none' | 'no_road' | 'out_of_range' | 'not_working' | 'over_capacity';
export const COVERAGE_GAPS: readonly CoverageGap[] = ['none', 'no_road', 'out_of_range', 'not_working', 'over_capacity'];

export interface ConsumerCoverage {
  /** R/C/I building id. */
  id: number;
  /** Whole demand units (`places.demand`: pupils, patients), ≥ 1: buildings without demand are not consumers. */
  demand: number;
  served: number;
  /** served / demand, 0..1. */
  coverage: number;
  /** `none` exactly when served = demand. */
  gap: CoverageGap;
}

/**
 * Result of one service's monthly allocation: pairs facility–consumer within the radius (Euclidean between
 * footprint centres, P3-07), by distance, then facility id, then consumer id; each step takes min(remaining
 * places, unmet demand), so a consumer is never served twice and coverage never exceeds 1. Derived, not saved.
 */
export interface ServiceAllocation {
  service: ServiceKind;
  demand: number;
  served: number;
  /** Every facility of the service, ascending id. */
  facilities: FacilityLoad[];
  /** Consumers with demand, ascending id. */
  consumers: ConsumerCoverage[];
  /**
   * Active R/C/I without demand of this service (C/I for schools) that a working facility reaches,
   * both with road access, ascending id. Their effect coverage is 1; any other building without demand
   * has 0 — no facility, no effect (P2-D19). They take no capacity.
   */
  reached: number[];
}

function ascendingIds(ids: readonly number[]): boolean {
  return ids.every((id, k) => isWhole(id, 1) && (k === 0 || id > (ids[k - 1] ?? 0)));
}

/**
 * Invariants of an allocation (P2-04 tests and the debug snapshot): totals add up, nothing over 100%,
 * coverage and gap agree with what was served, ids ascending, a stopped facility has no capacity.
 */
export function allocationIssue(a: ServiceAllocation): string | null {
  let demand = 0;
  let served = 0;
  for (const c of a.consumers) {
    if (!isWhole(c.demand, 1) || !isWhole(c.served, 0, c.demand)) return `consumer ${c.id}: served outside 0..demand`;
    if (c.coverage !== c.served / c.demand) return `consumer ${c.id}: coverage is not served / demand`;
    if (!COVERAGE_GAPS.includes(c.gap) || (c.gap === 'none') !== (c.served === c.demand)) return `consumer ${c.id}: gap ${c.gap} with ${c.served} of ${c.demand}`;
    demand += c.demand;
    served += c.served;
  }
  let given = 0;
  for (const f of a.facilities) {
    if (!isWhole(f.nominal) || !isWhole(f.places) || !isWhole(f.effective) || !isWhole(f.served, 0, f.effective)) return `facility ${f.id}: served outside 0..effective`;
    if (!Number.isFinite(f.users) || f.users < f.served - 1e-9) return `facility ${f.id}: fewer users than served`;
    if (f.status !== 'working' && (f.effective !== 0 || f.places !== 0 || f.users !== 0)) return `facility ${f.id}: ${f.status} but has places or users`;
    given += f.served;
  }
  if (!ascendingIds(a.consumers.map((c) => c.id)) || !ascendingIds(a.facilities.map((f) => f.id)) || !ascendingIds(a.reached)) {
    return 'ids are not ascending';
  }
  const consumerIds = new Set(a.consumers.map((c) => c.id));
  if (a.reached.some((id) => consumerIds.has(id))) return 'a reached building is also a consumer';
  if (demand !== a.demand || served !== a.served) return 'totals do not match the consumers';
  return given === served ? null : `facilities served ${given}, consumers got ${served}`;
}

// ---------------------------------------------------------------- waste (P2-05, proto-3 P3-09)

/**
 * Mass report of one month close (GAME_DESIGN proto-3 §13), whole units. `stored*` is every backlog, street
 * pile and landfill tile (`totalStoredMass`); moving waste between them is not in the balance, and neither is
 * recycling: it lowers what is generated (`recycled`, a line of its own).
 */
export interface WasteMassReport {
  storedStart: number;
  /** Made this month after the ordinances and recycling. */
  generated: number;
  /** Not mass: the units recycling kept from being made this month (GAME_DESIGN §13). */
  recycled: number;
  burned: number;
  decomposed: number;
  storedEnd: number;
  /** Of `storedEnd`: on the street (backlogs and piles) and in landfills. */
  street: number;
  landfill: number;
  /** Moved from the street into landfills this month (transport: not in the balance). */
  landfilled: number;
  /** Collected this month — burnt or taken by landfills: what the collection fee is paid for (P3-09). */
  collected: number;
  /** Free landfill room after the month (every landfill tile) and the month's limits that were available. */
  landfillFree: number;
  intakeCapacity: number;
  /** Units the working waste-to-energy plants could burn this month. */
  incinerationCapacity: number;
  /**
   * Of `street`: waste of sources with road access that no capacity took this month (P2-05, P2-D20) —
   * the city lacks burning or landfill room.
   */
  unprocessed: number;
  /** Of `street`: waste of sources without road access to the highway network — nobody can collect it. */
  unreachable: number;
}

/**
 * `storedEnd = storedStart + generated − burned − decomposed` (recycling is not in it), the parts add up
 * (`street + landfill = storedEnd`, `unprocessed + unreachable = street`, `collected = burned + landfilled`),
 * burning at most the plants' capacity, landfills taking at most their intake limit.
 */
export function massReportIssue(r: WasteMassReport): string | null {
  const fields = Object.entries(r) as [keyof WasteMassReport, number][];
  const bad = fields.find(([, v]) => !isWhole(v));
  if (bad) return `${bad[0]}: expected a whole number ≥ 0`;
  const expected = r.storedStart + r.generated - r.burned - r.decomposed;
  if (r.storedEnd !== expected) return `storedEnd ${r.storedEnd}, the balance says ${expected}`;
  if (r.street + r.landfill !== r.storedEnd) return 'street + landfill differs from storedEnd';
  if (r.unprocessed + r.unreachable !== r.street) return 'unprocessed + unreachable differs from street';
  if (r.collected !== r.burned + r.landfilled) return 'collected differs from burned + landfilled';
  if (r.burned > r.incinerationCapacity) return `burned ${r.burned} over the capacity ${r.incinerationCapacity}`;
  return r.landfilled <= r.intakeCapacity ? null : `landfilled ${r.landfilled} over the intake ${r.intakeCapacity}`;
}

// ---------------------------------------------------------------- incidents (P2-06, proto-3 P3-06)

/** A local fire (GAME_DESIGN proto-3 §11, `core/sim/fires.ts`): one active R/C/I building; up to `fire.maxPerMonth` a month. */
export interface LocalFireReport {
  buildingId: number;
  /** Anchor tile, for the camera. */
  tile: TileIndex;
  /** `damaged`: the building burnt out and is now abandoned with cause `fire`. */
  outcome: 'extinguished' | 'damaged';
  /** What lit it: its hotspot's draw, its own random chance or a power line's spark (P4-05). */
  cause: 'hotspot' | 'random' | 'spark';
  /** The chance that was drawn against: the hotspot's or the building's own, a month. */
  chance: number;
  /** The building's flammability 0–255 at the close. */
  flammability: number;
  /** Fire strength on its footprint and the chance, drawn against, that the fire went out without damage. */
  strength: number;
  extinguishChance: number;
}

// ---------------------------------------------------------------- diagnostics (P2-11)

/**
 * Causes the city summary ranks (GAME_DESIGN §7, P2-D26): one entry per cause, never one per building.
 * City-wide entries (money) come first; the rest are ranked by the residents and jobs
 * they touch. Each cause has its own fix: a service short of places wants capacity or funding, one out
 * of reach wants a building closer, a stopped facility wants what it lacks, a full landfill more room.
 */
export type CityProblemCode =
  /** Funds below zero: nothing can be built (`detail.funds`). */
  | 'funds_negative'
  /** The conditional forecast goes below zero (`detail.month`: 1..12, `detail.funds`). */
  | 'forecast_deficit'
  /**
   * The forecast goes below zero because of the loan payments (P3-14): without what the loans take until that
   * month it would not (`detail.month`, `detail.funds`, `detail.loans`: loans, `detail.payment`: the payments of the
   * open month, `detail.payments`: what they take until the first month below zero). Replaces `forecast_deficit`.
   */
  | 'loan_unaffordable'
  /**
   * A department of `service` on strike (P3-02, P3-14): its buildings work at 20 %. `count`: its finished
   * buildings; `affected`: residents and jobs it serves — police and fire: in its field without the strike,
   * schools and health: the residents of the homes that need it; `detail.months` left at most,
   * `detail.funding` the mean funding of its buildings, `detail.grade` (schools and health) the places grade × 10.
   */
  | 'department_strike'
  /**
   * Fire hotspots (P3-06) with buildings no fire station reaches (fire strength 0: a fire there burns the
   * building out, P3-14). `count`, `affected`: those buildings and their residents and jobs; `amount`: such
   * hotspots; `detail.hotspots` all hotspots, `detail.chance` the largest monthly chance among them (percent),
   * `detail.tiles` its hot tiles. Only with local fires on.
   */
  | 'fire_hotspot'
  /** Consumers in reach of a working facility of `service` that has no places left (`amount`: unserved units). */
  | 'service_over_capacity'
  /**
   * Consumers with no facility of `service` within its radius while the city has some (`amount`: unserved
   * units); police (P3-05): R/C/I the police field does not reach (`amount`: their residents and jobs); police
   * and fire (P3-14): `detail.homes` homes among them, `detail.residents` their residents.
   */
  | 'service_out_of_range'
  /** Consumers of `service` while the city has no facility of it at all, built or being built (`amount`: unserved units; police: people). */
  | 'service_missing'
  /** Civic buildings stopped for `reason` (`count`: facilities; `affected`: people they left unserved). */
  | 'facility_not_working'
  /** Active R/C/I without a road to the highway: no service reaches them, their waste is not collected. */
  | 'no_road_access'
  /**
   * R/C/I in the network left without power for their stage (`detail.without`; every stage needs it since
   * proto-3 P3-08), 1×1 buildings that would grow now but for power (`detail.waiting`), buildings on low lots
   * whose next stage needs power and then denser zoning (`detail.denser`, P2-D51), zoned lots with road access
   * whose first building waits for power alone (`detail.lots`, P3-08); `detail.supply`, `detail.demand`;
   * `detail.blackout` 1 while working plants supply less than the demand (a rolling blackout, P3-10, P3-14).
   */
  | 'power_shortage'
  /** The same for water: R/C/I of a stage that needs water without it, ones waiting for it, ones on low lots (P3-08, P5-02). */
  | 'water_shortage'
  /**
   * Proto-4 (P4-07): R/C/I without the power or water of their stage for a cause in the networks
   * (`network-diagnosis.ts`), one entry per cause, taken out of `power_shortage` / `water_shortage`: no powered grid
   * within 4 tiles (a power line connects it: `detail.distance` the line tiles of the shortest gap, the example the
   * gap); no pipe within 6 tiles (`detail.distance`
   * the nearest pipe), a shrunk water radius (`detail.share` percent of use the pumps cover), pumps stopped by
   * polluted water (the example a pump), a broken pipe cutting them off (the example the broken tile).
   */
  | 'no_power_reach'
  | 'no_pipe_reach'
  | 'water_radius_shrunk'
  | 'pump_polluted'
  | 'pipe_broken'
  /**
   * Power plants and water pumps that do not work for `reason`: `no_road` (not on the network), `no_power`
   * (a pump left without power). `count`: utilities (`detail.plants`, `detail.pumps`); `affected`: the
   * people of the shortage entry of their resource.
   */
  | 'utility_not_working'
  /** Street waste over the free threshold because waste funding is 0 (no landfill intake, no plant works). */
  | 'waste_unfunded'
  /** Street waste with no landfill and no working recycling center or incinerator. */
  | 'waste_no_handling'
  /** Street waste while every landfill tile is full (`detail.tiles`). */
  | 'waste_landfill_full'
  /**
   * Street waste: the month's capacity is short of the flow (`detail.capacity`, `detail.generation` a month);
   * `detail.noRoad` landfill tiles without a road take nothing, `detail.noRoadIntake` what they would take.
   */
  | 'waste_capacity'
  /** No street waste yet, but the landfills fill up within `detail.months` months. */
  | 'landfill_filling'
  /**
   * 1×1 R/C/I on the road network at the top stage of their density while their zone has demand and their
   * next stage has power and water (`detail.low`, `detail.medium`); without those they are counted under
   * `power_shortage` / `water_shortage` as `detail.denser` (P2-D51).
   */
  | 'density_limit';

export const CITY_PROBLEM_CODES: readonly CityProblemCode[] = [
  'funds_negative',
  'forecast_deficit',
  'loan_unaffordable',
  'department_strike',
  'fire_hotspot',
  'service_over_capacity',
  'service_out_of_range',
  'service_missing',
  'facility_not_working',
  'no_road_access',
  'power_shortage',
  'water_shortage',
  'no_power_reach',
  'no_pipe_reach',
  'water_radius_shrunk',
  'pump_polluted',
  'pipe_broken',
  'utility_not_working',
  'waste_unfunded',
  'waste_no_handling',
  'waste_landfill_full',
  'waste_capacity',
  'landfill_filling',
  'density_limit',
];

export type ProblemSeverity = 'critical' | 'warning' | 'info';

/** Something to build or zone: a placeable kind, landfill zoning, a road or the density brush. */
export type BuildTarget = PlaceableKind | 'landfill' | 'road' | 'density' | 'power_line' | 'pipe';

/** What the player can do about a problem: build something, fund a department, look at the budget. */
export type ProblemAction =
  | { kind: 'build'; target: BuildTarget }
  | { kind: 'funding'; department: Department }
  | { kind: 'budget'; tab: 'overview' | 'forecast' | 'loan' };

/** Why a built facility does not work (its `FacilityStatus` other than working and construction). */
export type StoppedReason = Exclude<FacilityStatus, 'working' | 'construction'>;

export interface CityProblem {
  code: CityProblemCode;
  severity: ProblemSeverity;
  /** About the whole city (money): listed first, not ranked by people. */
  cityWide: boolean;
  /** The service of `service_*` problems. */
  service: ServiceKind | null;
  /** The facility status of `facility_not_working` and `utility_not_working`. */
  reason: StoppedReason | null;
  /** Residents and jobs in the buildings concerned: the ranking key. */
  affected: number;
  /** Buildings concerned (facilities for `facility_not_working`, utilities for `utility_not_working`, landfill tiles for `landfill_filling`). */
  count: number;
  /** The cause's own quantity: unserved demand units, street waste units, … (see the codes). */
  amount: number;
  /** Where to look first: the anchor tile of the worst case; `null` for city-wide problems. */
  exampleTile: TileIndex | null;
  /** What fixes it, the most direct first. */
  actions: ProblemAction[];
  /** Further numbers by code (see the codes), whole or 0..1 shares. */
  detail: Readonly<Record<string, number>>;
}
