// Data of the budget and services windows (P2-10, GAME_DESIGN proto-2 §3–§5): plain numbers copied out
// of the session through the functions the simulation itself runs — the month close (`computeBudget`,
// `loanPaymentDue`), the forecast, the funding preview (`departmentEffect`), the service allocation,
// the waste capacities and the park field. The HUD only formats them; it never computes a game number.
// The bridge builds a window's part only while the window is open (`__city.getSnapshot()` always
// builds both), so the closed windows cost the simulation nothing.

import { BALANCE } from '../core/config/balance.ts';
import type { ExpenseLine } from '../core/config/civic.ts';
import { COVERAGE_GAPS, type CoverageGap, type FacilityStatus, type Forecast, type LoanState, type WasteMassReport } from '../core/contracts.ts';
import type { IssueCode } from '../core/rules/commands.ts';
import { validateCommand } from '../core/rules/validate.ts';
import { dateOf, monthIndexOf, type GameDate } from '../core/sim/clock.ts';
import { buildingFundingEffect, departmentEffect, type BuildingFundingEffect, type DepartmentEffect } from '../core/sim/departments.ts';
import { computeBudget, computeStats } from '../core/sim/economy.ts';
import {
  largestLoan,
  loanPaymentDue,
  loansPaymentDue,
  loanSchedule,
  loansSchedule,
  newLoan,
  sumExpenses,
  totalDebt,
  type LoanPayment,
  type LoanSchedule,
  type LoanScheduleRow,
} from '../core/sim/finance.ts';
import { forecast } from '../core/sim/forecast.ts';
import { departmentLevel, hasOwnFunding } from '../core/sim/funding.ts';
import { ordinancePreview, type OrdinancePreview } from '../core/sim/ordinances.ts';
import { isParkBuilding, parkCap, parkFields, parkTermOf, parksNeglected } from '../core/sim/parks.ts';
import { coverageSources } from '../core/sim/coverage-field.ts';
import { allocationGrade } from '../core/sim/service-allocation.ts';
import { allocateServices, cityCoverage, facilityStatus, fireCoverage, fireShare, policeCoverage, policeShare, type CityServices } from '../core/sim/services.ts';
import { catalogSpec } from '../core/config/civic.ts';
import { cityGenerationMilli, generationFactors, streetWaste, wasteCapacities, wastePlants, type WasteCapacities } from '../core/sim/waste.ts';
import type { GameState, PerZone, StrikeState } from '../core/state.ts';
import {
  DEPARTMENTS,
  isFieldService,
  ORDINANCE_IDS,
  SERVICE_KINDS,
  ZoneType,
  type Department,
  type FieldService,
  type PlaceableKind,
  type ServiceKind,
} from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';

const DAYS = BALANCE.time.daysPerMonth;

/** Facility statuses in the order of `facilityStatus` (the first reason wins), working last. */
export const FACILITY_STATUSES: readonly FacilityStatus[] = ['construction', 'no_road', 'no_power', 'no_water', 'unfunded', 'working'];

// ---------------------------------------------------------------- budget window

/** One department at its current funding, with the figures at 100% for comparison. */
export interface DepartmentView extends DepartmentEffect {
  upkeepAtFull: number;
  capacityAtFull: number | null;
  /**
   * The department's own level (`economy.funding`): what sparks, bursts, repairs and utility strikes read (P4-05). It
   * differs from `level` (the mean of its buildings) where plants are funded one by one — trimmed to need (P4-08).
   */
  own: number;
}

/**
 * The open month (GAME_DESIGN §4.2): what its ledger booked so far — loan draws and one-off capital
 * spending — and what its close would book with the city as it is now: taxes, operating expenses by
 * line (interest included), the loan principal and the closing funds. The same numbers as the first
 * month of the forecast.
 */
export interface OpenMonthView {
  monthStartTick: number;
  openingFunds: number;
  loanDraws: number;
  capitalOutflows: number;
  taxes: PerZone<number>;
  taxesTotal: number;
  /** Income of the gambling ordinance (P3-04). */
  gambling: number;
  expenses: Record<ExpenseLine, number>;
  expensesTotal: number;
  /** taxes + gambling − operating expenses. */
  operatingNet: number;
  principal: number;
  closingFunds: number;
  /** closingFunds − openingFunds: the month's full change of funds (its cash flow). */
  fundsChange: number;
}

export interface LoanScheduleRowView extends LoanScheduleRow {
  /** First day of the month whose close makes this payment. */
  monthStartTick: number;
  /** interest + principal: what the close takes from the funds. */
  payment: number;
}

/** Payments month by month from this month's close on (`loansSchedule`), with their totals. */
export interface ScheduleView {
  rows: LoanScheduleRowView[];
  totalInterest: number;
  totalPrincipal: number;
  totalPaid: number;
}

/** A new loan's terms and its schedule of payments from this month's close on. */
export interface LoanPlanView extends ScheduleView {
  principal: number;
  termMonths: number;
  /** Interest a year in basis points (the schedule charges a twelfth of it a month). */
  annualRateBp: number;
  /** The annuity payment of every month but the last. */
  payment: number;
}

export interface ActiveLoanView extends LoanState {
  monthsLeft: number;
  /** What this month's close takes for this loan. */
  next: LoanPayment;
}

export interface LoanView {
  /** Loans being repaid, in the order taken (up to `loans.maxCount`). */
  loans: ActiveLoanView[];
  /** Outstanding principal of every loan together. */
  debt: number;
  /** What this month's close takes for every loan together. */
  next: LoanPayment;
  /** Every loan's payments together, this month's close first — the same schedule the forecast reads. */
  schedule: ScheduleView;
  /** A new loan of `LOAN_OFFER` (or the largest allowed, if less) with its schedule (GAME_DESIGN §4.3: shown before the command). */
  offer: LoanPlanView;
  /** The largest amount a new loan may have now; 0 when none may be taken. */
  largest: number;
  /** First day of the open month (`loanOfferView` of another amount starts its schedule here). */
  monthStartTick: number;
  /** A new loan of `offer.principal` is accepted now; otherwise `reason` is the validation issue (`loan_limit`, `debt_limit`). */
  available: boolean;
  reason: IssueCode | null;
}

/**
 * The ordinances tab (P3-13, GAME_DESIGN proto-3 §6): every ordinance with what the core would do on
 * `enactOrdinance` / `repealOrdinance` now (`ordinancePreview`: availability and why not, one-off prices,
 * its monthly price and the change of the rounded `ordinances` line).
 */
export interface OrdinancesView {
  /** Every ordinance, in `ORDINANCE_IDS` order (the window groups them). */
  items: OrdinancePreview[];
  /** How many are in force. */
  inForce: number;
  /** The `ordinances` line this month would book now (= `openMonth.expenses.ordinances`). */
  monthly: number;
  /** What the in-force ones bring a month (gambling), the `gambling` income line. */
  income: number;
}

export interface BudgetView {
  /** Departments in `DEPARTMENTS` order. */
  departments: DepartmentView[];
  openMonth: OpenMonthView;
  ordinances: OrdinancesView;
  loan: LoanView;
  /** The conditional 12 months (`forecast`), the open month first. */
  forecast: Forecast;
}

/** The amount the loan tab offers first: 10 000, the example of the SC4 guide's payment table (BALANCE §6). */
export const LOAN_OFFER = 10_000;

function scheduleOf(schedule: LoanSchedule, firstMonthStart: number): ScheduleView {
  return {
    rows: schedule.rows.map((row) => ({ ...row, monthStartTick: firstMonthStart + (row.month - 1) * DAYS, payment: row.interest + row.principal })),
    totalInterest: schedule.totalInterest,
    totalPrincipal: schedule.totalPrincipal,
    totalPaid: schedule.totalPaid,
  };
}

/** A new loan of `amount` taken at `tick`: its terms and whole schedule (the loan tab's amount field). */
export function loanOfferView(amount: number, tick: number): LoanPlanView {
  const loan = newLoan(tick, amount);
  return {
    principal: loan.principal,
    termMonths: loan.termMonths,
    annualRateBp: loan.annualRateBp,
    payment: loan.payment,
    ...scheduleOf(loanSchedule(loan), monthIndexOf(tick) * DAYS),
  };
}

export function loanView(state: GameState): LoanView {
  const monthStart = monthIndexOf(state.tick) * DAYS;
  const { loans } = state.economy;
  const largest = largestLoan(loans);
  const amount = largest > 0 ? Math.min(LOAN_OFFER, largest) : LOAN_OFFER;
  const check = validateCommand(state, { type: 'takeLoan', amount });
  return {
    loans: loans.map((loan) => ({ ...loan, monthsLeft: loan.termMonths - loan.monthsPaid, next: { ...loanPaymentDue(loan) } })),
    debt: totalDebt(loans),
    next: { ...loansPaymentDue(loans) },
    schedule: scheduleOf(loansSchedule(loans), monthStart),
    offer: loanOfferView(amount, state.tick),
    largest,
    monthStartTick: monthStart,
    available: check.ok,
    reason: check.ok ? null : (check.issues[0]?.code ?? null),
  };
}

export function openMonthView(state: GameState): OpenMonthView {
  const { economy } = state;
  const { ledger } = economy;
  const { income, gambling, expenses } = computeBudget(state, computeStats(state));
  const taxesTotal = income.R + income.C + income.I;
  const expensesTotal = sumExpenses(expenses);
  const principal = loansPaymentDue(economy.loans).principal;
  const closingFunds = economy.funds + taxesTotal + gambling - expensesTotal - principal;
  return {
    monthStartTick: monthIndexOf(state.tick) * DAYS,
    openingFunds: ledger.openingFunds,
    loanDraws: ledger.loanDraws,
    capitalOutflows: ledger.capitalOutflows,
    taxes: income,
    taxesTotal,
    gambling,
    expenses,
    expensesTotal,
    operatingNet: taxesTotal + gambling - expensesTotal,
    principal,
    closingFunds,
    fundsChange: closingFunds - ledger.openingFunds,
  };
}

/**
 * The operating result the open month would close with as the city stands now — `openMonthView`'s
 * `operatingNet`, the statement's "This month" figure: it already counts what was built this month (its
 * upkeep is booked in full at the close). The base a build tool's tooltip adds the new upkeep to.
 */
export function openMonthNet(state: GameState): number {
  const { income, gambling, expenses } = computeBudget(state, computeStats(state));
  return income.R + income.C + income.I + gambling - sumExpenses(expenses);
}

export function departmentViews(state: GameState): DepartmentView[] {
  return DEPARTMENTS.map((d) => {
    const now = departmentEffect(state, d);
    const full = now.level === 100 ? now : departmentEffect(state, d, 100);
    return { ...now, upkeepAtFull: full.upkeep, capacityAtFull: full.capacity, own: state.economy.funding[d] };
  });
}

export function ordinancesView(state: GameState, open: OpenMonthView = openMonthView(state)): OrdinancesView {
  const items = ORDINANCE_IDS.map((id) => {
    const preview = ordinancePreview(state, id);
    return { ...preview, missing: [...preview.missing] };
  });
  return { items, inForce: state.economy.ordinances.length, monthly: open.expenses.ordinances, income: open.gambling };
}

export function budgetView(state: GameState): BudgetView {
  const openMonth = openMonthView(state);
  return {
    departments: departmentViews(state),
    openMonth,
    ordinances: ordinancesView(state, openMonth),
    loan: loanView(state),
    forecast: forecast(state),
  };
}

// ---------------------------------------------------------------- building window (P3-13)

/**
 * A building with funding of its own as the building window shows it (GAME_DESIGN proto-3 §3, §16): police,
 * fire, schools, health, power plants and the waste-to-energy plant. Its staff funding and, for schools and
 * health, its bus or ambulance funding, with what they give now — `buildingFundingEffect` of its current
 * values, the same function the window's sliders preview another value with.
 */
export interface BuildingFundingView extends BuildingFundingEffect {
  kind: PlaceableKind;
  /** Its department (`null` for a power plant: it belongs to the power line, not a department). */
  department: Department | null;
  /** The level its department's slider shows (`departmentLevel`): the slider there resets this building. */
  departmentLevel: number | null;
  /**
   * Power, water and waste: the department's own level (`economy.funding`), which sparks, bursts and utility strikes
   * read (AP-36) and a plant's own funding does not move; `null` for the other departments (P4-09 playtest: a plant
   * at 20 % read "the Power slider (now 20%)" while the risks stayed at 100 %).
   */
  departmentOwn: number | null;
  /** Upkeep at 100 % (the catalog). */
  upkeepFull: number;
  /** The department's strike now (police, fire, schools, health), `null` without one (`strike` is its factor). */
  strikeState: StrikeState | null;
}

/** The funding part of the building window for building `id`; `null` for a kind without funding of its own. */
export function buildingFundingView(state: GameState, id: number): BuildingFundingView | null {
  const b = state.buildingIndex.get(id);
  if (!b || !hasOwnFunding(b.kind)) return null;
  const effect = buildingFundingEffect(state, { type: 'setBuildingFunding', id, funding: b.funding });
  if (!('id' in effect)) return null;
  const spec = catalogSpec(b.kind)!;
  const service = spec.service;
  return {
    ...effect,
    kind: spec.kind,
    department: spec.department,
    departmentLevel: spec.department ? departmentLevel(state, spec.department) : null,
    departmentOwn: spec.department === 'power' || spec.department === 'water' || spec.department === 'waste' ? state.economy.funding[spec.department] : null,
    upkeepFull: spec.upkeep,
    strikeState: service && state.economy.strikes[service] ? { ...state.economy.strikes[service] } : null,
  };
}

// ---------------------------------------------------------------- services window

export type UnservedReason = Exclude<CoverageGap, 'none'>;
const UNSERVED_REASONS = COVERAGE_GAPS.filter((g): g is UnservedReason => g !== 'none');

function statusCounts(): Record<FacilityStatus, number> {
  return Object.fromEntries(FACILITY_STATUSES.map((s) => [s, 0])) as Record<FacilityStatus, number>;
}

/**
 * One city service now (GAME_DESIGN §3.2): facilities, capacity, demand, what was served and why not.
 * Police (P3-05, a coverage field without places): `nominal` and `capacity` are the strength of its
 * buildings at their centres (at 100 % and now), `demand` the residents of the city, `served` those with
 * full police (strength ≥ 100), `unserved.out_of_range` those the field does not reach and
 * `unserved.over_capacity` those it reaches too weakly; `load` is `null`. Fire (P3-06) likewise, counted in
 * active R/C/I buildings: `demand` all of them, `served` those in fire cover (strength ≥ 50),
 * `unserved.out_of_range` those the field does not reach, `unserved.over_capacity` those under 50.
 */
export interface ServiceView {
  service: ServiceKind;
  funding: number;
  facilities: number;
  /** Facilities by status (`working` and the reasons they do not work). */
  statuses: Record<FacilityStatus, number>;
  /** Capacity of every facility at 100% funding, and of the working ones at the current funding. */
  nominal: number;
  capacity: number;
  demand: number;
  served: number;
  /** served / demand (1 without demand): `cityCoverage`. */
  coverage: number;
  /** served / capacity; `null` without capacity. */
  load: number | null;
  /**
   * Schools and health (P3-07): the department's places grade 0–5 — places of the working buildings at their
   * funding (without the strike) for their users (`allocationGrade`), what a strike reads; `null` for police
   * and fire and without a working building.
   */
  grade: number | null;
  /** Demand left unserved, by the consumer's reason. */
  unserved: Record<UnservedReason, number>;
}

/** A group of civic buildings (waste plants, parks) by status. */
export interface FacilityCount {
  buildings: number;
  statuses: Record<FacilityStatus, number>;
}

/** Waste now (GAME_DESIGN proto-3 §13): what the city makes, what it can take a month, what is stored where. */
export interface WasteView {
  funding: number;
  recycling: FacilityCount;
  wasteToEnergy: FacilityCount;
  /** Recycling now, monthly limits and landfill room (`wasteCapacities`). */
  capacities: WasteCapacities;
  /** landfillStored / landfillCapacity, 0 without landfill tiles. */
  landfillFill: number;
  /** Units a month the active buildings make now, after the ordinances and recycling (fractional: remainders carry over). */
  generation: number;
  /** Units a month recycling keeps from being made now (P3-09: it lowers generation, it takes nothing). */
  recycledNow: number;
  /** Power the waste-to-energy plants give this month, MWh (from last month's burning, AP-16). */
  power: number;
  /** On the street now (backlogs and piles) and the part without road access. */
  street: number;
  unreachable: number;
  /** The mass report of the last month close this session saw; `null` until one. */
  lastMonth: WasteMassReport | null;
}

/** Parks and plazas (GAME_DESIGN §2) and their lift of R/C desirability now. */
export interface ParksView extends FacilityCount {
  funding: number;
  parks: number;
  plazas: number;
  /** Parks funding below `parks.neglectedBelow`: the parks look run down (P3-12 draws it). */
  neglected: boolean;
  /** R and C tiles the working parks lift, and the mean and largest lift there (desirability points). */
  tiles: number;
  mean: number;
  max: number;
  /** All parks together add at most this to an R and a C lot (before funding). */
  cap: { R: number; C: number };
}

export interface ServicesView {
  services: ServiceView[];
  waste: WasteView;
  parks: ParksView;
}

function countOf(state: GameState, buildings: readonly Building[]): FacilityCount {
  const statuses = statusCounts();
  for (const b of buildings) statuses[facilityStatus(state, b)] += 1;
  return { buildings: buildings.length, statuses };
}

/** Police or fire as the services window shows it (see `ServiceView`): strength instead of places. */
function fieldView(state: GameState, service: FieldService): ServiceView {
  const statuses = statusCounts();
  let facilities = 0;
  let nominal = 0;
  for (const b of state.buildings) {
    const spec = catalogSpec(b.kind);
    if (spec?.service !== service) continue;
    facilities += 1;
    nominal += spec.strength;
    statuses[facilityStatus(state, b)] += 1;
  }
  const capacity = Math.round(coverageSources(state, service).reduce((sum, s) => sum + s.strength, 0));
  const unserved = Object.fromEntries(UNSERVED_REASONS.map((r) => [r, 0])) as Record<UnservedReason, number>;
  let demand: number;
  let served: number;
  let coverage: number;
  if (service === 'police') {
    const c = policeCoverage(state);
    unserved.out_of_range = c.residents - c.reached;
    unserved.over_capacity = c.reached - c.protected;
    [demand, served, coverage] = [c.residents, c.protected, policeShare(c)];
  } else {
    const c = fireCoverage(state);
    unserved.out_of_range = c.buildings - c.reached;
    unserved.over_capacity = c.reached - c.covered;
    [demand, served, coverage] = [c.buildings, c.covered, fireShare(c)];
  }
  return { service, funding: state.economy.funding[service], facilities, statuses, nominal, capacity, demand, served, coverage, load: null, grade: null, unserved };
}

/** `services`: the allocation of this moment when the caller already has one (the snapshot shares it, P2-13). */
export function serviceViews(state: GameState, services?: CityServices): ServiceView[] {
  const all = services ?? allocateServices(state);
  return SERVICE_KINDS.map((service) => {
    if (isFieldService(service)) return fieldView(state, service);
    const a = all[service];
    const statuses = statusCounts();
    let nominal = 0;
    let capacity = 0;
    for (const f of a.facilities) {
      statuses[f.status] += 1;
      nominal += f.nominal;
      capacity += f.effective;
    }
    const unserved = Object.fromEntries(UNSERVED_REASONS.map((r) => [r, 0])) as Record<UnservedReason, number>;
    for (const c of a.consumers) if (c.gap !== 'none') unserved[c.gap] += c.demand - c.served;
    const grade = statuses.working > 0 ? allocationGrade(a).grade : null;
    return {
      service,
      funding: state.economy.funding[service],
      facilities: a.facilities.length,
      statuses,
      nominal,
      capacity,
      demand: a.demand,
      served: a.served,
      coverage: cityCoverage(a),
      load: capacity > 0 ? a.served / capacity : null,
      grade,
      unserved,
    };
  });
}

export function wasteView(state: GameState, lastMonth: WasteMassReport | null = null): WasteView {
  const plants = wastePlants(state).map((p) => p.b);
  const street = streetWaste(state);
  const capacities = wasteCapacities(state);
  const factors = generationFactors(state);
  const generation = cityGenerationMilli(state, factors.factor) / BALANCE.waste.fixedPoint;
  return {
    funding: state.economy.funding.waste,
    recycling: countOf(state, plants.filter((b) => b.kind === 'recycling_center')),
    wasteToEnergy: countOf(state, plants.filter((b) => b.kind === 'waste_to_energy')),
    capacities,
    landfillFill: capacities.landfillCapacity > 0 ? capacities.landfillStored / capacities.landfillCapacity : 0,
    generation,
    recycledNow: Math.max(0, cityGenerationMilli(state, factors.ordinances) / BALANCE.waste.fixedPoint - generation),
    power: plants.reduce((sum, b) => sum + b.output, 0),
    street: street.total,
    unreachable: street.unreachable,
    lastMonth: lastMonth ? { ...lastMonth } : null,
  };
}

/** Desirability the parks add on R and C tiles: the `parks` term of `fields.ts` (Res on R, Com on C). */
export function parksView(state: GameState): ParksView {
  const parkBuildings = state.buildings.filter(isParkBuilding);
  const fields = parkFields(state);
  const { zone } = state.world;
  let tiles = 0;
  let sum = 0;
  let max = 0;
  if (fields) {
    for (let i = 0; i < zone.length; i++) {
      const code = zone[i];
      const lift = code === ZoneType.R ? parkTermOf(fields, 'R', i) : code === ZoneType.C ? parkTermOf(fields, 'C', i) : 0;
      if (lift <= 0) continue;
      tiles += 1;
      sum += lift;
      if (lift > max) max = lift;
    }
  }
  return {
    ...countOf(state, parkBuildings),
    funding: state.economy.funding.parks,
    neglected: parksNeglected(state),
    // Until P3-13 shows every park kind: the small ones (1×1, the park tool) and the larger ones (the plaza tool).
    parks: parkBuildings.filter((b) => b.w * b.h === 1).length,
    plazas: parkBuildings.filter((b) => b.w * b.h > 1).length,
    tiles,
    mean: tiles > 0 ? sum / tiles : 0,
    max,
    cap: { R: parkCap('R'), C: parkCap('C') },
  };
}

export function servicesView(state: GameState, lastWasteReport: WasteMassReport | null = null, services?: CityServices): ServicesView {
  return { services: serviceViews(state, services), waste: wasteView(state, lastWasteReport), parks: parksView(state) };
}

