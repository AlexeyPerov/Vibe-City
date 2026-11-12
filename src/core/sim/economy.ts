// Economy (GAME_DESIGN §9): city stats, effective taxes, R/C/I demand and the monthly budget.
// Runs once a month, after utilities and fields (they write power/water stats and desirability).
// Every number comes from BALANCE; the functions are pure except `economyMonthly`.

import { BALANCE } from '../config/balance.ts';
import type { MonthReport, CityStats, EconomyState, ExpenseItem, GameState, PerZone } from '../state.ts';
import { emptyStageCounts, perZone } from '../state.ts';
import { isZoneKey, RoadType, ZONE_KEYS, type StageKey, type UtilityKind, type ZoneKey } from '../types.ts';
import { stageKeyOf } from '../world/buildings.ts';
import type { World } from '../world/world.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { monthIndexOf } from './clock.ts';
import { avgDesirability } from './fields.ts';
import type { SimSystem } from './tick.ts';

const { demand: D, economy: E } = BALANCE;

/** Budget line that pays the upkeep of each utility kind. */
const UPKEEP_LINE: Record<UtilityKind, ExpenseItem> = { power_plant: 'power', water_pump: 'water' };

function isUtility(kind: string): kind is UtilityKind {
  return Object.hasOwn(UPKEEP_LINE, kind);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Residents (R) or jobs (C, I) of a finished building of this zone and stage. */
export function capacityOf(zone: ZoneKey, stage: StageKey): number {
  return BALANCE.buildings.capacity[zone][stage];
}

/**
 * P, Jc, Ji, W, employment and buildings by stage from the `active` R/C/I buildings (construction
 * and abandoned ones house and employ nobody; utilities and civic buildings have no residents or
 * jobs). Power and water figures are kept from `state.stats`: the utilities system owns them.
 */
export function computeStats(state: GameState): CityStats {
  const count = perZone(() => 0);
  const buildingsByLevel = perZone(emptyStageCounts);
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const stage = stageKeyOf(b);
    count[b.kind] += capacityOf(b.kind, stage);
    buildingsByLevel[b.kind][stage] += 1;
  }
  const population = count.R;
  const jobs = count.C + count.I;
  const workforce = Math.round(D.workforceShare * population);
  const employed = Math.min(workforce, jobs);
  const { powerSupply, powerDemand, waterSupply, waterDemand } = state.stats;
  return {
    population,
    jobsC: count.C,
    jobsI: count.I,
    workforce,
    employed,
    unemployment: (workforce - employed) / Math.max(workforce, 1),
    jobFill: employed / Math.max(jobs, 1),
    buildingsByLevel,
    powerSupply,
    powerDemand,
    waterSupply,
    waterDemand,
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

/** Demand modifier of an effective tax rate `t` (percent): 0% → +21, 7% → 0, 12% → −15, 15% → −42, 20% → −167. */
export function taxMod(t: number): number {
  const { neutralRate, linear, highFrom, quadratic } = D.tax;
  return linear * (neutralRate - t) - quadratic * Math.max(0, t - highFrom) ** 2;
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

/** The effective rates one month later: each moves `catchUp` of the way to the set rate (D-05). */
export function nextEffectiveRates(economy: Pick<EconomyState, 'taxRates' | 'effectiveTaxRates'>): PerZone<number> {
  const { catchUp } = E.tax;
  const next = perZone(() => 0);
  for (const z of ZONE_KEYS) {
    const eff = economy.effectiveTaxRates[z];
    next[z] = eff + (economy.taxRates[z] - eff) * catchUp;
  }
  return next;
}

/** Every term of the demand formula (GAME_DESIGN §9.2), kept apart so the UI and tests can explain it. */
export interface DemandBreakdown {
  /** 100 · (target − current) / max(current, floor), clamped to −100..100. */
  raw: PerZone<number>;
  /** `taxMod` of the effective rate. */
  tax: PerZone<number>;
  /** R only: desirabilityFactor · (avg desirability of R tiles − base). */
  desirability: PerZone<number>;
  /** `shortagePenalty` for every zone while power or water demand exceeds supply. */
  shortage: PerZone<number>;
  /** Upper bound of the target: `demand.max`, for R `noPowerCap(P)` while the city has no power supply. */
  cap: PerZone<number>;
  /** min(cap, clamp(rawWeight · raw + tax + desirability + shortage, −100, 100)). */
  target: PerZone<number>;
  /** Smoothed: smoothing · current demand + (1 − smoothing) · target. */
  demand: PerZone<number>;
}

/**
 * Demand from the stats, the effective tax rates already updated for this month and the road network.
 * `avgDesirabilityR` is the average desirability of R-zoned tiles (`avgDesirability(state, 'R')`,
 * which the monthly step passes); the default, the neutral `desirability.base`, keeps the modifier at 0.
 */
export function computeDemand(
  state: GameState,
  stats: CityStats,
  avgDesirabilityR: number = BALANCE.desirability.base,
): DemandBreakdown {
  const P = stats.population;
  const Jc = stats.jobsC;
  const Ji = stats.jobsI;
  const W = stats.workforce;
  const external = summarizeRoads(state.world).connected ? D.externalMarket : 0;

  const targets: PerZone<number> = {
    R: Jc + Ji + D.baseMigration,
    C: D.servicePerCapita * P + D.serviceBase,
    I: D.industryPerCapita * P + external,
  };
  const current: PerZone<number> = { R: W, C: Jc, I: Ji };
  const shortage =
    stats.powerDemand > stats.powerSupply || stats.waterDemand > stats.waterSupply ? D.shortagePenalty : 0;

  const out: DemandBreakdown = {
    raw: perZone(() => 0),
    tax: perZone(() => 0),
    desirability: perZone(() => 0),
    shortage: perZone(() => shortage),
    cap: perZone(() => D.max),
    target: perZone(() => 0),
    demand: perZone(() => 0),
  };
  out.desirability.R = D.desirabilityFactor * (avgDesirabilityR - BALANCE.desirability.base);
  if (stats.powerSupply === 0) out.cap.R = noPowerCap(P);
  for (const z of ZONE_KEYS) {
    const raw = (100 * (targets[z] - current[z])) / Math.max(current[z], D.rawFloor[z]);
    out.raw[z] = clamp(raw, D.min, D.max);
    out.tax[z] = taxMod(state.economy.effectiveTaxRates[z]);
    const target = D.rawWeight * out.raw[z] + out.tax[z] + out.desirability[z] + out.shortage[z];
    out.target[z] = Math.min(out.cap[z], clamp(target, D.min, D.max));
    out.demand[z] = D.smoothing * state.economy.demand[z] + (1 - D.smoothing) * out.target[z];
  }
  return out;
}

export interface MonthBudget {
  income: PerZone<number>;
  expenses: Record<ExpenseItem, number>;
}

/**
 * Income at the set (not effective) tax rates, expenses for ordinary roads and utility upkeep by
 * kind. Every line is rounded to whole dollars, so funds stay integer.
 */
export function computeBudget(state: GameState, stats: CityStats): MonthBudget {
  const { taxRates } = state.economy;
  const { incomePerUnit } = E;
  const income: PerZone<number> = {
    R: Math.round((stats.population * incomePerUnit.R * taxRates.R) / 100),
    C: Math.round((stats.jobsC * stats.jobFill * incomePerUnit.C * taxRates.C) / 100),
    I: Math.round((stats.jobsI * stats.jobFill * incomePerUnit.I * taxRates.I) / 100),
  };
  const expenses: Record<ExpenseItem, number> = {
    roads: summarizeRoads(state.world).roadTiles * E.roadUpkeep,
    power: 0,
    water: 0,
  };
  // Utilities are paid for while they stand, whether or not they currently supply anything.
  for (const b of state.buildings) {
    if (isUtility(b.kind)) expenses[UPKEEP_LINE[b.kind]] += BALANCE.utilities[b.kind].upkeep;
  }
  return { income, expenses };
}

export function totalIncome(report: Pick<MonthReport, 'income'>): number {
  return report.income.R + report.income.C + report.income.I;
}

export function totalExpenses(report: Pick<MonthReport, 'expenses'>): number {
  return report.expenses.roads + report.expenses.power + report.expenses.water;
}

/** Income minus expenses of a month: the change of funds the month made. */
export function monthNet(report: Pick<MonthReport, 'income' | 'expenses'>): number {
  return totalIncome(report) - totalExpenses(report);
}

function copyReport(report: MonthReport): MonthReport {
  return { ...report, income: { ...report.income }, expenses: { ...report.expenses }, demand: { ...report.demand } };
}

/**
 * The monthly step (ARCHITECTURE §5, 3.3), on the last day of a month:
 * stats → effective taxes → demand (smoothed) → income and expenses → funds, history, deficit streak.
 */
export function economyMonthly(state: GameState, ctx: ApplyContext): void {
  const { economy } = state;
  const stats = computeStats(state);
  state.stats = stats;
  economy.effectiveTaxRates = nextEffectiveRates(economy);
  economy.demand = computeDemand(state, stats, avgDesirability(state, 'R')).demand;

  const { income, expenses } = computeBudget(state, stats);
  const net = monthNet({ income, expenses });
  economy.funds += net;
  economy.deficitStreak = net < 0 ? economy.deficitStreak + 1 : 0;

  const report: MonthReport = {
    monthStartTick: monthIndexOf(state.tick) * BALANCE.time.daysPerMonth,
    funds: economy.funds,
    income,
    expenses,
    population: stats.population,
    demand: { ...economy.demand },
  };
  economy.lastMonth = report;
  economy.history.push(report);
  if (economy.history.length > E.historyMonths) economy.history.splice(0, economy.history.length - E.historyMonths);
  ctx.events.push({ kind: 'monthlyBudget', report: copyReport(report) });
}

export const economySystem: SimSystem = { name: 'economy', monthly: economyMonthly };
