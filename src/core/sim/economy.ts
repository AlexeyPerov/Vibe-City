// Economy (GAME_DESIGN §9, proto-2 §4, proto-3 §5, §6): city stats, R/C/I demand with the tax term and the
// demand ordinances as shares of the balance term (sim/taxes.ts, AP-03, AP-09) and the month close of the budget. Runs once a month, after utilities
// and fields (they write power/water stats and desirability). Every number comes from BALANCE; the money formulas are in finance.ts; the functions
// are pure except `economyMonthly`.

import { BALANCE } from '../config/balance.ts';
import { openLedger } from '../contracts.ts';
import type { MonthReport, CityStats, ExpenseItem, GameState, PerZone } from '../state.ts';
import { emptyStageCounts, perZone } from '../state.ts';
import { isZoneKey, RoadType, ZONE_KEYS, type ZoneKey } from '../types.ts';
import { capacityOf, stageIncomeFactor } from './stages.ts';
import type { World } from '../world/world.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { monthIndexOf } from './clock.ts';
import { avgDesirability } from './fields.ts';
import { cashflowOf, loanAfterPayment, loansAfterPayment, loansPaymentDue, operatingExpenses, sumExpenses, taxIncome, type CloseFacts } from './finance.ts';
import { ordinanceFactor, ordinanceIncome, type OrdinanceEffect } from './ordinances.ts';
import { demandTaxRates, taxDemandFactor, taxMemoryUntil } from './taxes.ts';
import type { MonthClose, SimSystem } from './tick.ts';

const { demand: D } = BALANCE;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Residents (R) or jobs (C, I) of a finished building: its stage and lot (`stages.ts`, P5-02, AP-47). */
export { capacityOf };

/**
 * P, Jc, Ji, W, employment and buildings by stage from the `active` R/C/I buildings (construction
 * and abandoned ones house and employ nobody; utilities and civic buildings have no residents or
 * jobs). Power and water figures are kept from `state.stats`: the utilities system owns them.
 */
export function computeStats(state: GameState): CityStats {
  const count = perZone(() => 0);
  const buildingsByStage = perZone(emptyStageCounts);
  const taxUnits = perZone(() => 0);
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const units = capacityOf(b);
    count[b.kind] += units;
    taxUnits[b.kind] += units * stageIncomeFactor(b);
    const k = b.stage - 1;
    buildingsByStage[b.kind][k] = (buildingsByStage[b.kind][k] ?? 0) + 1;
  }
  const population = count.R;
  const jobs = count.C + count.I;
  const workforce = Math.round(D.workforceShare * population);
  const employed = Math.min(workforce, jobs);
  const { powerSupply, powerDemand, waterSupply, waterDemand, powerGrids, waterGrids } = state.stats;
  return {
    population,
    jobsC: count.C,
    jobsI: count.I,
    workforce,
    employed,
    unemployment: (workforce - employed) / Math.max(workforce, 1),
    jobFill: employed / Math.max(jobs, 1),
    buildingsByStage,
    taxUnits,
    powerSupply,
    powerDemand,
    waterSupply,
    waterDemand,
    powerGrids,
    waterGrids,
  };
}

export interface RoadSummary {
  /** Ordinary road tiles (each costs upkeep; the highway is free). */
  roadTiles: number;
  /** At least one ordinary road is connected to the highway: the city reaches the external market. */
  connected: boolean;
}

export function summarizeRoads(world: World): RoadSummary {
  let roadTiles = 0;
  let connected = false;
  for (let i = 0; i < world.road.length; i++) {
    if (world.road[i] !== RoadType.Road) continue;
    roadTiles += 1;
    if (world.roadNet[i] === HIGHWAY_NET) connected = true;
  }
  return { roadTiles, connected };
}

/**
 * Cap of the housing demand target while the city has no working power plant (D-43): +100 up to
 * `noPowerCap.from` residents, falling linearly to −100 at `noPowerCap.to`. Without electricity a town
 * levels off at ~1 000–1 100 residents however much it zones (GAME_DESIGN §9.2, §10).
 */
export function noPowerCap(population: number): number {
  const { from, to } = D.noPowerCap;
  return D.max - (D.max - D.min) * clamp((population - from) / (to - from), 0, 1);
}

/** Every term of the demand formula (GAME_DESIGN §9.2), kept apart so the UI and tests can explain it. */
export interface DemandBreakdown {
  /**
   * What the raw demand of a zone asks for: R the jobs Jc + Ji + baseMigration, C servicePerCapita · P +
   * serviceBase shop jobs, I industryPerCapita · P + the external market (a road joined to the highway).
   */
  wanted: PerZone<number>;
  /** What the zone has against it: R the workforce W, C the jobs Jc, I the jobs Ji. */
  have: PerZone<number>;
  /** The city reaches the external market: an ordinary road is joined to the highway. */
  connected: boolean;
  /** 100 · (wanted − have) / max(have, floor), clamped to −100..100. */
  raw: PerZone<number>;
  /** rawWeight · raw: the share of the raw demand in the target. */
  balance: PerZone<number>;
  /**
   * `taxDemandFactor(rate) · |balance|` at the rate demand reads (the remembered peak while it holds,
   * GAME_DESIGN proto-3 §5): 0 at the neutral rate, up to +35 % of the balance at 0 %, down to −350 % at 20 %.
   */
  tax: PerZone<number>;
  /**
   * `(demandOrdinanceFactor − 1) · |balance|` (GAME_DESIGN proto-3 §6, AP-09, P3-11): the demand ordinances in
   * force take their share of the balance at every close — C Paper Reduction (×0.9967), I Clean Air (×0.9967),
   * Power and Water Conservation (×0.995 each); 0 for R and without them.
   */
  ordinances: PerZone<number>;
  /** R only: desirabilityFactor · (avg desirability of R tiles − base). */
  desirability: PerZone<number>;
  /** `shortagePenalty` for every zone while power or water demand exceeds supply. */
  shortage: PerZone<number>;
  /** balance + tax + ordinances + desirability + shortage, before any limit. */
  sum: PerZone<number>;
  /** The sum clamped to −100..100. */
  clamped: PerZone<number>;
  /** Upper bound of the target: `demand.max`, for R `noPowerCap(P)` while the city has no power supply. */
  cap: PerZone<number>;
  /** min(cap, clamped). */
  target: PerZone<number>;
  /** Smoothed: smoothing · current demand + (1 − smoothing) · target. */
  demand: PerZone<number>;
}

/** The ordinance effect on each zone's demand (GAME_DESIGN proto-3 §6): our one C and one I (DECISIONS P3-D16). */
const DEMAND_EFFECT: Readonly<Record<ZoneKey, OrdinanceEffect | null>> = { R: null, C: 'demandC', I: 'demandI' };

/**
 * The demand ordinances in force on `zone`, a factor ≤ 1 (1 for R and without them): the files' monthly
 * multipliers (AP-09) multiply the demand of every month close — read here as a share of the balance term, the
 * way taxes multiply demand (AP-03), so the term always holds the zone back and stops the close after a repeal.
 */
export function demandOrdinanceFactor(state: GameState, zone: ZoneKey): number {
  const effect = DEMAND_EFFECT[zone];
  return effect === null ? 1 : ordinanceFactor(state, effect);
}

/**
 * Demand from the stats, the tax rates demand reads and the road network. `rates` defaults to what demand
 * reads now (`demandTaxRates` at the state's tick: the monthly step runs on the month's last day); an
 * explanation of the next close passes the rates of that close's day. `avgDesirabilityR` is the average
 * desirability of R-zoned tiles (`avgDesirability(state, 'R')`, which the monthly step passes); the
 * default, the neutral `desirability.base`, keeps the modifier at 0.
 */
export function computeDemand(
  state: GameState,
  stats: CityStats,
  avgDesirabilityR: number = BALANCE.desirability.base,
  rates: PerZone<number> = demandTaxRates(state.economy, state.tick),
): DemandBreakdown {
  const P = stats.population;
  const Jc = stats.jobsC;
  const Ji = stats.jobsI;
  const W = stats.workforce;
  const connected = summarizeRoads(state.world).connected;
  const external = connected ? D.externalMarket : 0;

  const wanted: PerZone<number> = {
    R: Jc + Ji + D.baseMigration,
    C: D.servicePerCapita * P + D.serviceBase,
    I: D.industryPerCapita * P + external,
  };
  const have: PerZone<number> = { R: W, C: Jc, I: Ji };
  const shortage =
    stats.powerDemand > stats.powerSupply || stats.waterDemand > stats.waterSupply ? D.shortagePenalty : 0;

  const out: DemandBreakdown = {
    wanted,
    have,
    connected,
    raw: perZone(() => 0),
    balance: perZone(() => 0),
    tax: perZone(() => 0),
    ordinances: perZone(() => 0),
    desirability: perZone(() => 0),
    shortage: perZone(() => shortage),
    sum: perZone(() => 0),
    clamped: perZone(() => 0),
    cap: perZone(() => D.max),
    target: perZone(() => 0),
    demand: perZone(() => 0),
  };
  out.desirability.R = D.desirabilityFactor * (avgDesirabilityR - BALANCE.desirability.base);
  if (stats.powerSupply === 0) out.cap.R = noPowerCap(P);
  for (const z of ZONE_KEYS) {
    const raw = (100 * (wanted[z] - have[z])) / Math.max(have[z], D.rawFloor[z]);
    out.raw[z] = clamp(raw, D.min, D.max);
    out.balance[z] = D.rawWeight * out.raw[z];
    out.tax[z] = taxDemandFactor(rates[z]) * Math.abs(out.balance[z]) + 0; // + 0: no −0 without a balance
    out.ordinances[z] = (demandOrdinanceFactor(state, z) - 1) * Math.abs(out.balance[z]) + 0;
    out.sum[z] = out.balance[z] + out.tax[z] + out.ordinances[z] + out.desirability[z] + out.shortage[z];
    out.clamped[z] = clamp(out.sum[z], D.min, D.max);
    out.target[z] = Math.min(out.cap[z], out.clamped[z]);
    out.demand[z] = D.smoothing * state.economy.demand[z] + (1 - D.smoothing) * out.target[z];
  }
  return out;
}

// ---------------------------------------------------------------- why demand is what it is

/**
 * A signed part of a zone's demand target, in the order the formula adds them (`computeDemand`):
 * `balance` — rawWeight · raw (R jobs against workers, C shop jobs against residents, I industry against
 * residents and the highway trade); `tax`; `ordinances` (C, I: the demand ordinances in force); `desirability` (R); `shortage` (power or water); `limit` —
 * what the clamp to −100..100 takes off; `no_power` — what the R cap of a city without a working power
 * plant takes off.
 */
export type DemandTermKey = 'balance' | 'tax' | 'ordinances' | 'desirability' | 'shortage' | 'limit' | 'no_power';

export interface DemandTerm {
  key: DemandTermKey;
  /** Points this term adds to the target (negative: takes off). */
  value: number;
}

/** What the player can do about a driver of demand (the HUD turns it into a fix button). */
export type DemandFix = 'zone_R' | 'zone_C' | 'zone_I' | 'road' | 'power' | 'water' | 'taxes' | 'desirability';

/** The term that moves a zone's target most, and what to do about it. */
export interface DemandDriver {
  term: DemandTermKey;
  /** 1: it pushes demand up; −1: it holds demand back. */
  sign: 1 | -1;
  /** `null`: nothing to do but wait (taxes already lowered, demand still remembers the higher rate). */
  fix: DemandFix | null;
}

export interface ZoneDemandWhy {
  /** Demand now (the HUD's bars): set at the last month close. */
  now: number;
  /** The target if the month ended today: the sum of `terms` (to float rounding). */
  target: number;
  /** Demand after the next month close if the city stayed as it is: smoothing · now + (1 − smoothing) · target. */
  next: number;
  /**
   * balance and tax always, desirability for R, the rest only where they apply: ordinances while a demand
   * ordinance is in force (C, I), shortage while power or
   * water is short, limit when the sum is past ±100, no_power for R while the city has no power supply
   * (0 until the cap reaches the sum: it warns before it binds).
   */
  terms: DemandTerm[];
  /** The two sides of `balance` (`DemandBreakdown.wanted` / `have`). */
  wanted: number;
  have: number;
  /** Raw demand is past ±100: `balance` is at its largest. */
  balanceAtLimit: boolean;
  /** The rate the player set, percent (income uses it). */
  taxRate: number;
  /** The rate the next close's demand reads: the set one, or a higher one remembered for 90 days. */
  demandRate: number;
  /** While a higher remembered rate holds demand back: the tick it stops, else `null`. */
  memoryUntil: number | null;
  /** `taxDemandFactor(demandRate)`: the tax term as a share of |balance| (+0.35 … −3.5). */
  taxFactor: number;
  /** `demandOrdinanceFactor`: the ordinances term is `(factor − 1) · |balance|` (1: none in force on this zone). */
  ordinanceFactor: number;
  /** `null`: nothing moves the target by `DRIVER_MIN` points or more. */
  driver: DemandDriver | null;
}

/** Why R, C and I demand are what they are (GAME_DESIGN §9.2): the HUD's demand panel. */
export interface DemandWhy {
  zones: PerZone<ZoneDemandWhy>;
  population: number;
  jobsC: number;
  jobsI: number;
  workforce: number;
  /** A road joins the highway: industry sells outside (`externalMarket`). */
  connected: boolean;
  /** Average desirability of R-zoned tiles (`desirability.base` without any). */
  desirabilityR: number;
  powerShort: boolean;
  waterShort: boolean;
  /** The R cap while the city has no working power plant (`noPowerCap`), else `null`. */
  noPowerCap: number | null;
}

/** A term below this many points does not drive a zone: the panel says nothing pushes it much. */
export const DRIVER_MIN = 2;

/** The term worth acting on: a binding no-power cap first, else the largest of the causes (the clamp is none). */
function driverOf(zone: ZoneKey, terms: readonly DemandTerm[], b: DemandBreakdown, stats: CityStats, taxRate: number): DemandDriver | null {
  const noPower = terms.find((t) => t.key === 'no_power');
  if (noPower && noPower.value <= -DRIVER_MIN) return { term: 'no_power', sign: -1, fix: 'power' };
  let best: DemandTerm | null = null;
  for (const t of terms) {
    // The ordinances take at most ~1.3 % of the balance (AP-09): never the zone's driver.
    if (t.key === 'limit' || t.key === 'no_power' || t.key === 'ordinances') continue;
    if (best === null || Math.abs(t.value) > Math.abs(best.value)) best = t;
  }
  if (best === null || Math.abs(best.value) < DRIVER_MIN) return null;
  const sign = best.value > 0 ? 1 : -1;
  const more: DemandFix = `zone_${zone}`;
  switch (best.key) {
    case 'balance':
      if (sign > 0) return { term: 'balance', sign, fix: more };
      // Homes want jobs (the zone that wants them more); shops and factories want residents, factories
      // without a road to the highway its trade first.
      if (zone === 'R') return { term: 'balance', sign, fix: b.target.C >= b.target.I ? 'zone_C' : 'zone_I' };
      return { term: 'balance', sign, fix: zone === 'I' && !b.connected ? 'road' : 'zone_R' };
    case 'tax':
      // A rate at or below the neutral one costs nothing once the memory of a higher one runs out.
      return { term: 'tax', sign, fix: sign > 0 ? more : taxRate > BALANCE.taxes.neutral ? 'taxes' : null };
    case 'desirability':
      return { term: 'desirability', sign, fix: sign > 0 ? more : 'desirability' };
    default:
      return { term: 'shortage', sign: -1, fix: stats.powerDemand > stats.powerSupply ? 'power' : 'water' };
  }
}

/**
 * Why each zone's demand is what it is: the target the next month close would compute if the month
 * ended today — the city as it stands (`computeStats`), the tax rates demand reads on the close's day
 * (`demandTaxRates`: a remembered peak may run out before it), the desirability of R tiles and the power and water figures as the state has
 * them — split into its terms, and where the smoothing takes the demand from its value now. The same
 * `computeDemand` the monthly step runs: `next` is what `economyMonthly` would set on this state.
 */
export function explainDemand(state: GameState, stats: CityStats = computeStats(state)): DemandWhy {
  const closeTick = (monthIndexOf(state.tick) + 1) * BALANCE.time.daysPerMonth - 1;
  const rates = demandTaxRates(state.economy, closeTick);
  const desirabilityR = avgDesirability(state, 'R');
  const b = computeDemand(state, stats, desirabilityR, rates);
  const zone = (z: ZoneKey): ZoneDemandWhy => {
    const terms: DemandTerm[] = [
      { key: 'balance', value: b.balance[z] },
      { key: 'tax', value: b.tax[z] },
    ];
    if (b.ordinances[z] !== 0) terms.push({ key: 'ordinances', value: b.ordinances[z] });
    if (z === 'R') terms.push({ key: 'desirability', value: b.desirability[z] });
    if (b.shortage[z] !== 0) terms.push({ key: 'shortage', value: b.shortage[z] });
    if (b.clamped[z] !== b.sum[z]) terms.push({ key: 'limit', value: b.clamped[z] - b.sum[z] });
    if (z === 'R' && stats.powerSupply === 0) terms.push({ key: 'no_power', value: b.target[z] - b.clamped[z] });
    const taxRate = state.economy.taxRates[z];
    return {
      now: state.economy.demand[z],
      target: b.target[z],
      next: b.demand[z],
      terms,
      wanted: b.wanted[z],
      have: b.have[z],
      balanceAtLimit: b.raw[z] >= D.max || b.raw[z] <= D.min,
      taxRate,
      demandRate: rates[z],
      memoryUntil: taxMemoryUntil(state.economy, z, closeTick),
      taxFactor: taxDemandFactor(rates[z]),
      ordinanceFactor: demandOrdinanceFactor(state, z),
      driver: driverOf(z, terms, b, stats, taxRate),
    };
  };
  return {
    zones: { R: zone('R'), C: zone('C'), I: zone('I') },
    population: stats.population,
    jobsC: stats.jobsC,
    jobsI: stats.jobsI,
    workforce: stats.workforce,
    connected: b.connected,
    desirabilityR,
    powerShort: stats.powerDemand > stats.powerSupply,
    waterShort: stats.waterDemand > stats.waterSupply,
    noPowerCap: stats.powerSupply === 0 ? noPowerCap(stats.population) : null,
  };
}

export interface MonthBudget {
  /** Taxes by zone. */
  income: PerZone<number>;
  /** Gambling ordinance income (P3-04). */
  gambling: number;
  expenses: Record<ExpenseItem, number>;
}

/**
 * Tax income at the rates set now (not the remembered peak) and operating expenses of the month by line: the
 * upkeep of roads, utilities and civic buildings at the current funding and the interest the loan
 * charges at this close (finance.ts). Every line is whole dollars, so funds stay integer. `taxStats`
 * is the city the month taxes: the snapshot of the close's first step (ARCHITECTURE §4), before a fire.
 * `close`: what the close's earlier steps know — the units the waste step collected (the collection fee,
 * P3-09); without it (the budget window's open month) the fee is the coming close's estimate.
 */
export function computeBudget(state: GameState, taxStats: CityStats, close?: CloseFacts): MonthBudget {
  const income = taxIncome(taxStats, state.economy.taxRates);
  const expenses = operatingExpenses(state, loansPaymentDue(state.economy.loans).interest, close);
  return { income, gambling: ordinanceIncome(state), expenses };
}

/** Taxes of a month, every zone. */
export function totalIncome(report: Pick<MonthReport, 'income'>): number {
  return report.income.R + report.income.C + report.income.I;
}

/** Operating expenses of a month: every line, interest included (principal is not an expense). */
export function totalExpenses(report: Pick<MonthReport, 'expenses'>): number {
  return sumExpenses(report.expenses);
}

/**
 * The operating result of a month: tax income plus gambling income minus operating expenses (GAME_DESIGN
 * proto-2 §4.2, proto-3 §3). Loan draws, principal and one-off construction are not in it; the full change of
 * funds is the report's cash flow.
 */
export function monthNet(report: Pick<MonthReport, 'income' | 'gambling' | 'expenses'>): number {
  return totalIncome(report) + report.gambling - totalExpenses(report);
}

function copyReport(report: MonthReport): MonthReport {
  return {
    ...report,
    income: { ...report.income },
    expenses: { ...report.expenses },
    demand: { ...report.demand },
    cashflow: { ...report.cashflow },
  };
}

/**
 * Closes the budget of the month (ARCHITECTURE proto-2 §4, step 8): taxes, operating expenses and the
 * loan payment are posted to the open ledger and move funds — a payment goes through even when funds
 * are negative — then the report takes the month's cash flow from the ledger, joins the history and a
 * new ledger opens with the closing funds.
 */
function closeBudget(state: GameState, stats: CityStats, taxStats: CityStats, ctx: ApplyContext, close?: CloseFacts): void {
  const { economy } = state;
  const { ledger } = economy;
  const payment = loansPaymentDue(economy.loans);
  const { income, gambling, expenses } = computeBudget(state, taxStats, close);
  for (const z of ZONE_KEYS) ledger.taxes[z] += income[z];
  ledger.gambling += gambling;
  for (const line of Object.keys(expenses) as ExpenseItem[]) ledger.operating[line] += expenses[line];
  ledger.principalPaid += payment.principal;
  const operatingNet = monthNet({ income, gambling, expenses });
  economy.funds += operatingNet - payment.principal;
  economy.loans = loansAfterPayment(economy.loans);
  economy.deficitStreak = operatingNet < 0 ? economy.deficitStreak + 1 : 0;

  const report: MonthReport = {
    monthStartTick: monthIndexOf(state.tick) * BALANCE.time.daysPerMonth,
    funds: economy.funds,
    income,
    expenses,
    gambling,
    population: stats.population,
    demand: { ...economy.demand },
    // A local fire at the end of the month (P2-06) lowers the end figure, not the taxed one.
    populationForTaxes: taxStats.population,
    populationEnd: stats.population,
    operatingNet,
    cashflow: cashflowOf(ledger),
  };
  economy.lastMonth = report;
  economy.history.push(report);
  const keep = BALANCE.finance.historyMonths;
  if (economy.history.length > keep) economy.history.splice(0, economy.history.length - keep);
  economy.ledger = openLedger(economy.funds);
  ctx.events.push({ kind: 'monthlyBudget', report: copyReport(report) });
}

/**
 * The monthly step (ARCHITECTURE proto-2 §4, step 8), on the last day of a month:
 * stats after the close → demand (smoothed, taxes at the rates demand reads today) → the budget close (taxes of the
 * month's snapshot, upkeep of the current objects and funding, loan, ledger, history). Without a
 * `month` (a direct call) the month taxes the city as it is now.
 */
export function economyMonthly(state: GameState, ctx: ApplyContext, month?: MonthClose): void {
  const { economy } = state;
  // The fields step counted them after the fires (nothing changes the buildings between the two steps).
  const stats = month?.stats ?? computeStats(state);
  state.stats = stats;
  economy.demand = computeDemand(state, stats, avgDesirability(state, 'R')).demand;
  // The loans this payment pays off, as they stand before it, for the notification of step 9 (P3-11).
  if (month) month.repaidLoans = economy.loans.filter((l) => loanAfterPayment(l) === null);
  // The collection fee of what the waste step of this close collected (P3-09); a direct call estimates it.
  closeBudget(state, stats, month?.snapshot ?? stats, ctx, month?.waste ? { collected: month.waste.collected } : undefined);
}

export const economySystem: SimSystem = { name: 'economy', monthly: economyMonthly };
