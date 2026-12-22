// Economy (GAME_DESIGN §9, proto-2 §4, proto-3 §5, §6, proto-5 §5, §6): city stats by developer type, the demand of the
// twelve types (P5-03: the SC4 matrices of jobs and residents, on the scale of ±1 000, AP-49) with the tax term of each
// type's own rate and the demand ordinances of each type as shares of the balance term (sim/taxes.ts, AP-03, AP-09;
// P5-04: by type, Tourism Promotion), bounded by the demand caps (P5-04, sim/demand-caps.ts), the HUD bars of R/C/I as
// the sums of their types, and the month close of the budget. Runs once a month, after utilities and fields
// (they write power/water stats and desirability). Every number comes from BALANCE; the money formulas are in
// finance.ts; the functions are pure except `economyMonthly`.

import { BALANCE } from '../config/balance.ts';
import { openLedger } from '../contracts.ts';
import type { MonthReport, CityStats, ExpenseItem, GameState, PerZone } from '../state.ts';
import { emptyStageCounts, perZone } from '../state.ts';
import { isPlaceableKind, isZoneKey, perType, RoadType, ZONE_KEYS, type DeveloperType, type PerType, type ZoneKey } from '../types.ts';
import { capacityOf, stageIncomeFactor } from './stages.ts';
import type { World } from '../world/world.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { ApplyContext } from '../rules/registry.ts';
import { monthIndexOf } from './clock.ts';
import { buildingDesirability, occupancyShare, occupantsOf, zoneOfType } from './developers.ts';
import { cashflowOf, loanAfterPayment, loansAfterPayment, loansPaymentDue, operatingExpenses, sumExpenses, taxIncome, type CloseFacts } from './finance.ts';
import { demandCaps, type DemandCaps, type SimNationConnections, type TypeCap } from './demand-caps.ts';
import { ordinanceDemandFactors, ordinanceIncome } from './ordinances.ts';
import { demandTaxRates, percentOf, taxDemandFactor, taxMemoryUntil, zoneTypes } from './taxes.ts';
import type { MonthClose, SimSystem } from './tick.ts';

const { demand: D } = BALANCE;
const TD = BALANCE.typeDemand;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Residents (R) or jobs (C, I) of a finished, full building: its stage and lot (`stages.ts`, P5-02, AP-47). */
export { capacityOf };

/** The wealth index 0–2 of an R type (R1, R2, R3). */
const WEALTH: Partial<Record<DeveloperType, number>> = { R1: 0, R2: 1, R3: 2 };

/** EQ band 0–3 of a home by its education 0–100 (AP-39: below 25, 50, 75, else the fourth). */
export function eqBand(education: number): number {
  let band = 0;
  for (const bound of TD.eqBands) if (education >= bound) band += 1;
  return band;
}

/** Residents the workers of a working civic building or utility need, by wealth (AP-50): 2 a worker. */
export function civicResidentsOf(kind: string): readonly [number, number, number] {
  if (!isPlaceableKind(kind)) return [0, 0, 0];
  const analogue = (TD.civicAnalogue as Partial<Record<string, keyof typeof TD.civicJobs>>)[kind];
  if (!analogue) return [0, 0, 0];
  const w = TD.civicJobs[analogue];
  return [w[0] * TD.residentsPerJob, w[1] * TD.residentsPerJob, w[2] * TD.residentsPerJob];
}

/**
 * P, Jc, Ji, W, employment and buildings by stage from the `active` R/C/I buildings, by developer type too (P5-03):
 * each houses or employs its capacity × its occupancy (`occupancyShare` of the desirability of its lot for its type,
 * AP-55); construction sites and abandoned buildings house and employ nobody. Working civic buildings and utilities add
 * the residents their workers need (AP-50). Power and water figures are kept from `state.stats`: the utilities system
 * owns them.
 */
export function computeStats(state: GameState): CityStats {
  const count = perZone(() => 0);
  const buildingsByStage = perZone(emptyStageCounts);
  const taxUnits = perType(() => 0);
  const typePopulation = perType(() => 0);
  const typeStages = perType(emptyStageCounts);
  const residentsByBand = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const civicResidents: [number, number, number] = [0, 0, 0];
  const decline = BALANCE.wealthTaxes.wealthDecline;
  for (const b of state.buildings) {
    if (b.state !== 'active') continue;
    if (!isZoneKey(b.kind) || b.developer === 'none') {
      const need = civicResidentsOf(b.kind);
      for (let w = 0; w < 3; w++) civicResidents[w]! += need[w]!;
      continue;
    }
    const t = b.developer;
    const n = occupantsOf(b, occupancyShare(buildingDesirability(state, b)));
    count[b.kind] += n;
    typePopulation[t] += n;
    taxUnits[t] += n * stageIncomeFactor(b) * decline ** b.declined;
    const k = b.stage - 1;
    buildingsByStage[b.kind][k] = (buildingsByStage[b.kind][k] ?? 0) + 1;
    typeStages[t][k] = (typeStages[t][k] ?? 0) + 1;
    const wealth = WEALTH[t];
    if (wealth !== undefined) residentsByBand[wealth * 4 + eqBand(b.education)]! += n;
  }
  const population = count.R;
  const jobs = count.C + count.I;
  const workforce = Math.round(population / TD.residentsPerJob);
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
    typePopulation,
    residentsByBand,
    typeStages,
    civicResidents,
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
  /** At least one ordinary road is connected to the highway. */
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
 * Cap of the housing demand target while the city has no working power plant (D-43), on the bar scale: +100 up to
 * `noPowerCap.from` residents, falling linearly to −100 at `noPowerCap.to`. Without electricity a town levels off at
 * ~1 000–1 100 residents however much it zones (GAME_DESIGN §9.2, §10). Each R type reads it × 10 (P5-03).
 */
export function noPowerCap(population: number): number {
  const { from, to } = D.noPowerCap;
  return D.max - (D.max - D.min) * clamp((population - from) / (to - from), 0, 1);
}

/** Points of a type's demand (±1 000) per point of a zone bar (±100). */
const PER_BAR = TD.zoneBarDivisor;

/**
 * What the jobs and residents of the city need of developer type `t`, before `overbuild` and `base` (GAME_DESIGN
 * proto-5 §5): R types — 2 residents a job of each C and I type in its workforce shares (BALANCE §11 P, AP-40) plus
 * what civic workers need (AP-50); C and I types — 0.5 jobs a resident in the matrix share of the resident's wealth and
 * EQ band (C01 p. 66, AP-39); farms by the matrix's IA column, outside the 100 % (AP-49).
 */
export function typeNeed(stats: Pick<CityStats, 'typePopulation' | 'residentsByBand' | 'civicResidents'>, t: DeveloperType): number {
  const wealth = WEALTH[t];
  if (wealth !== undefined) {
    let need = stats.civicResidents[wealth] ?? 0;
    for (const [job, shares] of Object.entries(TD.workforce) as [DeveloperType, readonly number[]][]) {
      need += (stats.typePopulation[job] * TD.residentsPerJob * (shares[wealth] ?? 0)) / 100;
    }
    return need;
  }
  const row = (TD.business as Partial<Record<DeveloperType, readonly number[]>>)[t];
  if (!row) return 0;
  let need = 0;
  for (let k = 0; k < row.length; k++) need += ((stats.residentsByBand[k] ?? 0) * TD.jobsPerResident * (row[k] ?? 0)) / 100;
  return need;
}

/** Every term of the demand of one developer type (GAME_DESIGN proto-5 §5, AP-49), on the scale of ±1 000. */
export interface TypeDemandTerms {
  /** overbuild · what the city needs of the type (`typeNeed`) + its base. */
  wanted: number;
  /** Its residents or occupied jobs now (`stats.typePopulation`). */
  have: number;
  /** scale · (wanted − have) / max(have, floor), clamped to ±scale. */
  raw: number;
  /** rawWeight · raw. */
  balance: number;
  /** `taxDemandFactor(rate) · |balance|` at the rate demand reads for the type (its peak while it holds). */
  tax: number;
  /**
   * The demand ordinances of the type (`ordinanceDemandFactors`, P5-04): `(down − 1) · |balance|` (Clean Air, the
   * conservations, Paper Reduction) plus `(up − 1) · |balance|` (Tourism Promotion) while the rest of the sum is positive.
   */
  ordinances: number;
  /** `shortagePenalty` × 10 while power or water demand exceeds supply. */
  shortage: number;
  /** balance + tax + ordinances + shortage. */
  sum: number;
  /** The sum clamped to ±scale. */
  clamped: number;
  /** For R types `noPowerCap(P)` × 10 while the city has no power supply, else scale. */
  noPower: number;
  /** The most the type's demand cap lets it reach (`TypeCap.max`, P5-04); scale for shops. */
  capMax: number;
  /** Upper bound of the target: min(noPower, capMax). */
  cap: number;
  /** min(cap, clamped). */
  target: number;
  /** Smoothed: smoothing · current demand + (1 − smoothing) · target. */
  demand: number;
}

/** Demand of the twelve types and the bars of R, C and I. */
export interface DemandBreakdown {
  types: PerType<TypeDemandTerms>;
  /** The caps the targets were bounded by (P5-04). */
  caps: DemandCaps;
  /** The bars after the close: the smoothed demand of the zone's types summed / `zoneBarDivisor`, clamped to ±100. */
  demand: PerZone<number>;
  /** The bars of the targets alike. */
  target: PerZone<number>;
}

/** The bar of a zone (±100) from the values of its types (±1 000). */
export function zoneBar(values: PerType<number>, zone: ZoneKey): number {
  let sum = 0;
  for (const t of zoneTypes(zone)) sum += values[t];
  return clamp(sum / PER_BAR, D.min, D.max);
}

/**
 * The ordinances term of a type (AP-09, P5-04): the files' monthly multipliers read as shares of |balance|, the way
 * taxes multiply demand (AP-03) — those below 1 always hold the type back, those above 1 lift it only while the rest
 * of its sum (`before`) is positive (Tourism Promotion: «if demand > 0», X11). 0 after a repeal from the next close.
 */
export function ordinancesTerm(state: GameState, t: DeveloperType, balance: number, before: number): number {
  const { down, up } = ordinanceDemandFactors(state, t);
  const held = (down - 1) * Math.abs(balance);
  const lifted = before + held > 0 ? (up - 1) * Math.abs(balance) : 0;
  return held + lifted + 0; // + 0: no −0 without a balance
}

/**
 * Demand of every developer type from the stats and the tax rates demand reads (GAME_DESIGN proto-5 §5, §6, AP-49):
 * `scale · (overbuild · need + base − have) / max(have, floor)`, clamped, its balance share, the tax at its own rate,
 * its ordinances and the shortage, bounded by the no-power cap of homes and by the type's demand cap (P5-04:
 * `scale · (1 − used / cap)`), smoothed with the type's demand now. `rates` defaults to what demand reads now
 * (`demandTaxRates` at the state's tick: the monthly step runs on the month's last day); an explanation of the next
 * close passes the rates of that close's day.
 */
export function computeDemand(state: GameState, stats: CityStats, rates: PerType<number> = demandTaxRates(state.economy, state.tick)): DemandBreakdown {
  const scale = TD.scale;
  const shortage = stats.powerDemand > stats.powerSupply || stats.waterDemand > stats.waterSupply ? D.shortagePenalty * PER_BAR : 0;
  const homeCap = stats.powerSupply === 0 ? noPowerCap(stats.population) * PER_BAR : scale;
  const caps = demandCaps(state, stats);
  const types = perType((t): TypeDemandTerms => {
    const zone = zoneOfType(t);
    const wanted = TD.overbuild * typeNeed(stats, t) + TD.base[t];
    const have = stats.typePopulation[t];
    const raw = clamp((scale * (wanted - have)) / Math.max(have, TD.floor[zone]), -scale, scale);
    const balance = D.rawWeight * raw;
    const tax = taxDemandFactor(rates[t]) * Math.abs(balance) + 0; // + 0: no −0 without a balance
    const ordinances = ordinancesTerm(state, t, balance, balance + tax + shortage);
    const sum = balance + tax + ordinances + shortage;
    const clamped = clamp(sum, -scale, scale);
    const noPower = zone === 'R' ? homeCap : scale;
    const capMax = caps.types[t]?.max ?? scale;
    const cap = Math.min(noPower, capMax);
    const target = Math.min(cap, clamped);
    const demand = D.smoothing * state.economy.typeDemand[t] + (1 - D.smoothing) * target;
    return { wanted, have, raw, balance, tax, ordinances, shortage, sum, clamped, noPower, capMax, cap, target, demand };
  });
  const smoothed = perType((t) => types[t].demand);
  const targets = perType((t) => types[t].target);
  return {
    types,
    caps,
    demand: { R: zoneBar(smoothed, 'R'), C: zoneBar(smoothed, 'C'), I: zoneBar(smoothed, 'I') },
    target: { R: zoneBar(targets, 'R'), C: zoneBar(targets, 'C'), I: zoneBar(targets, 'I') },
  };
}

// ---------------------------------------------------------------- why demand is what it is

/**
 * A signed part of a zone's bar target, in the order the formula adds them (`computeDemand`), each the sum of its
 * zone's types / 10: `balance` — rawWeight · raw (homes: the workers the jobs need against residents; shops, offices and
 * industry: the jobs the residents need against jobs); `tax`; `ordinances` (the demand ordinances in force on the types);
 * `shortage` (power or water); `no_power` — what the R cap of a city without a working power plant takes off; `limit` —
 * what the clamps of the types and of the bar take off; `cap` — what the demand caps of the types take off (P5-04).
 */
export type DemandTermKey = 'balance' | 'tax' | 'ordinances' | 'shortage' | 'limit' | 'no_power' | 'cap';

export interface DemandTerm {
  key: DemandTermKey;
  /** Points this term adds to the target (negative: takes off). */
  value: number;
}

/**
 * What the player can do about a driver of demand (the HUD turns it into a fix button). P5-04: `park` lifts the caps of
 * homes, `edge_road` (a road to the map edge) those of offices.
 */
export type DemandFix = 'zone_R' | 'zone_C' | 'zone_I' | 'road' | 'power' | 'water' | 'taxes' | 'desirability' | 'park' | 'edge_road';

/** The term that moves a zone's target most, and what to do about it. */
export interface DemandDriver {
  term: DemandTermKey;
  /** 1: it pushes demand up; −1: it holds demand back. */
  sign: 1 | -1;
  /** `null`: nothing to do but wait (taxes already lowered, demand still remembers the higher rate). */
  fix: DemandFix | null;
}

/** One developer type in the demand panel (P5-03: the twelve listed; the full window — P5-08). */
export interface TypeDemandWhy {
  type: DeveloperType;
  /** Demand now, ±1 000. */
  now: number;
  /** The target if the month ended today. */
  target: number;
  /** After the next close. */
  next: number;
  wanted: number;
  have: number;
  /** The rate set for the type, percent. */
  taxRate: number;
  /** The rate its demand reads at the next close, percent. */
  demandRate: number;
  /** Its demand cap and what relieves it (P5-04); `null`: shops have none. */
  cap: TypeCap | null;
  /** The cap holds the type's target down now (its target is the cap's max, below what the sum would give). */
  capped: boolean;
}

export interface ZoneDemandWhy {
  /** Demand now (the HUD's bars): set at the last month close. */
  now: number;
  /** The target if the month ended today: the sum of `terms` (to float rounding). */
  target: number;
  /** Demand after the next month close if the city stayed as it is. */
  next: number;
  /**
   * balance and tax always, the rest only where they apply: ordinances while a demand ordinance is in force on its types,
   * shortage while power or water is short, no_power for R while the city has no power supply (0 until the cap reaches
   * the sum: it warns before it binds), cap while the demand caps hold a type down (P5-04), limit when the clamps take
   * something off.
   */
  terms: DemandTerm[];
  /** The two sides of `balance`, summed over the zone's types (`TypeDemandTerms.wanted` / `have`). */
  wanted: number;
  have: number;
  /** Raw demand of every type of the zone that wants anything is at its limit: `balance` is at its largest. */
  balanceAtLimit: boolean;
  /** The rate the zone's slider set, percent (income uses it). */
  taxRate: number;
  /** The rate the next close's demand reads: the set one, or a higher one remembered for 90 days, percent. */
  demandRate: number;
  /** While a higher remembered rate holds demand back: the tick it stops, else `null`. */
  memoryUntil: number | null;
  /** `taxDemandFactor(demandRate)`: the tax term as a share of |balance| (+0.35 … −3.5). */
  taxFactor: number;
  /**
   * The ordinances term as a factor of the zone's Σ|balance| (1 + term / Σ|balance|): below 1 they hold the zone back,
   * above 1 Tourism Promotion lifts its shops (1: none in force or no balance).
   */
  ordinanceFactor: number;
  /** `null`: nothing moves the target by `DRIVER_MIN` points or more. */
  driver: DemandDriver | null;
  /** The zone's developer types, canonical order. */
  types: TypeDemandWhy[];
}

/** Why R, C and I demand are what they are (GAME_DESIGN §9.2): the HUD's demand panel. */
export interface DemandWhy {
  zones: PerZone<ZoneDemandWhy>;
  population: number;
  jobsC: number;
  jobsI: number;
  workforce: number;
  powerShort: boolean;
  waterShort: boolean;
  /** The R cap while the city has no working power plant (`noPowerCap`), else `null`. */
  noPowerCap: number | null;
  /** Connections to SimNation now (P5-04): what relieves the caps of offices. */
  connections: SimNationConnections;
  /** Freight trips a month that reach a connection (AP-51): what relieves the caps of industry. */
  freightTrips: number;
}

/** A term below this many points does not drive a zone: the panel says nothing pushes it much. */
export const DRIVER_MIN = 2;

/** What lifts the caps of a zone's types: parks for homes, a road to the edge for offices; industry's need traffic. */
const CAP_FIX: Readonly<Record<ZoneKey, DemandFix | null>> = { R: 'park', C: 'edge_road', I: null };

/**
 * The term worth acting on: a binding no-power cap first, then binding demand caps (P5-04: no other cause moves a capped
 * type), else the largest of the causes (the clamp is none).
 */
function driverOf(zone: ZoneKey, terms: readonly DemandTerm[], targets: PerZone<number>, stats: CityStats, taxRate: number): DemandDriver | null {
  const noPower = terms.find((t) => t.key === 'no_power');
  if (noPower && noPower.value <= -DRIVER_MIN) return { term: 'no_power', sign: -1, fix: 'power' };
  const cap = terms.find((t) => t.key === 'cap');
  if (cap && cap.value <= -DRIVER_MIN) return { term: 'cap', sign: -1, fix: CAP_FIX[zone] };
  let best: DemandTerm | null = null;
  for (const t of terms) {
    // The ordinances take at most ~1.3 % of the balance (AP-09): never the zone's driver.
    if (t.key === 'limit' || t.key === 'no_power' || t.key === 'cap' || t.key === 'ordinances') continue;
    if (best === null || Math.abs(t.value) > Math.abs(best.value)) best = t;
  }
  if (best === null || Math.abs(best.value) < DRIVER_MIN) return null;
  const sign = best.value > 0 ? 1 : -1;
  const more: DemandFix = `zone_${zone}`;
  switch (best.key) {
    case 'balance':
      if (sign > 0) return { term: 'balance', sign, fix: more };
      // Homes want jobs (the zone that wants them more); shops, offices and factories want residents.
      if (zone === 'R') return { term: 'balance', sign, fix: targets.C >= targets.I ? 'zone_C' : 'zone_I' };
      return { term: 'balance', sign, fix: 'zone_R' };
    case 'tax':
      // A rate at or below the neutral one costs nothing once the memory of a higher one runs out.
      return { term: 'tax', sign, fix: sign > 0 ? more : taxRate > BALANCE.taxes.neutral ? 'taxes' : null };
    default:
      return { term: 'shortage', sign: -1, fix: stats.powerDemand > stats.powerSupply ? 'power' : 'water' };
  }
}

/**
 * Why each zone's demand is what it is: the targets the next month close would compute if the month ended today — the
 * city as it stands (`computeStats`), the tax rates demand reads on the close's day (`demandTaxRates`: a remembered peak
 * may run out before it) and the power and water figures as the state has them — summed over the zone's types into the
 * terms of its bar, and where the smoothing takes the bar from its value now. The same `computeDemand` the monthly step
 * runs: `next` is what `economyMonthly` would set on this state.
 */
export function explainDemand(state: GameState, stats: CityStats = computeStats(state)): DemandWhy {
  const closeTick = (monthIndexOf(state.tick) + 1) * BALANCE.time.daysPerMonth - 1;
  const rates = demandTaxRates(state.economy, closeTick);
  const b = computeDemand(state, stats, rates);
  const zone = (z: ZoneKey): ZoneDemandWhy => {
    const types = zoneTypes(z);
    const sum = (key: keyof TypeDemandTerms): number => types.reduce((a, t) => a + b.types[t][key], 0);
    const terms: DemandTerm[] = [
      { key: 'balance', value: sum('balance') / PER_BAR },
      { key: 'tax', value: sum('tax') / PER_BAR },
    ];
    const ordinances = sum('ordinances') / PER_BAR;
    if (ordinances !== 0) terms.push({ key: 'ordinances', value: ordinances });
    const shortage = sum('shortage') / PER_BAR;
    if (shortage !== 0) terms.push({ key: 'shortage', value: shortage });
    // What each bound takes off the clamped sum: the no-power cap of homes first, then the demand caps.
    const unpowered = types.reduce((a, t) => a + Math.min(b.types[t].noPower, b.types[t].clamped), 0);
    if (z === 'R' && stats.powerSupply === 0) terms.push({ key: 'no_power', value: (unpowered - sum('clamped')) / PER_BAR });
    const capped = (sum('target') - unpowered) / PER_BAR;
    if (capped < -1e-9) terms.push({ key: 'cap', value: capped });
    const listed = terms.reduce((a, t) => a + t.value, 0);
    const limit = b.target[z] - listed;
    if (Math.abs(limit) > 1e-9) terms.push({ key: 'limit', value: limit });
    const first = types[0]!;
    const taxRate = percentOf(state.economy.taxRates[first]);
    const swing = types.reduce((a, t) => a + Math.abs(b.types[t].balance), 0);
    const wanting = types.filter((t) => b.types[t].wanted > 0 || b.types[t].have > 0);
    return {
      now: state.economy.demand[z],
      target: b.target[z],
      next: b.demand[z],
      terms,
      wanted: sum('wanted'),
      have: sum('have'),
      balanceAtLimit: wanting.length > 0 && wanting.every((t) => Math.abs(b.types[t].raw) >= TD.scale),
      taxRate,
      demandRate: percentOf(rates[first]),
      memoryUntil: taxMemoryUntil(state.economy, first, closeTick),
      taxFactor: taxDemandFactor(rates[first]),
      ordinanceFactor: swing > 0 ? 1 + sum('ordinances') / swing : 1,
      driver: driverOf(z, terms, b.target, stats, taxRate),
      types: types.map((t) => ({
        type: t,
        now: state.economy.typeDemand[t],
        target: b.types[t].target,
        next: b.types[t].demand,
        wanted: b.types[t].wanted,
        have: b.types[t].have,
        taxRate: percentOf(state.economy.taxRates[t]),
        demandRate: percentOf(rates[t]),
        cap: b.caps.types[t],
        capped: b.types[t].capMax < Math.min(b.types[t].noPower, b.types[t].clamped),
      })),
    };
  };
  return {
    zones: { R: zone('R'), C: zone('C'), I: zone('I') },
    population: stats.population,
    jobsC: stats.jobsC,
    jobsI: stats.jobsI,
    workforce: stats.workforce,
    powerShort: stats.powerDemand > stats.powerSupply,
    waterShort: stats.waterDemand > stats.waterSupply,
    noPowerCap: stats.powerSupply === 0 ? noPowerCap(stats.population) : null,
    connections: b.caps.connections,
    freightTrips: b.caps.freightTrips,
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
    populationByType: { ...report.populationByType },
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
    populationByType: { ...stats.typePopulation },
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
 * stats after the close → demand of the twelve types and the bars (smoothed, taxes at the rates demand reads today) → the budget close (taxes of the
 * month's snapshot, upkeep of the current objects and funding, loan, ledger, history). Without a
 * `month` (a direct call) the month taxes the city as it is now.
 */
export function economyMonthly(state: GameState, ctx: ApplyContext, month?: MonthClose): void {
  const { economy } = state;
  // The fields step counted them after the fires (nothing changes the buildings between the two steps).
  const stats = month?.stats ?? computeStats(state);
  state.stats = stats;
  const demand = computeDemand(state, stats);
  economy.typeDemand = perType((t) => demand.types[t].demand);
  economy.demand = demand.demand;
  // The loans this payment pays off, as they stand before it, for the notification of step 9 (P3-11).
  if (month) month.repaidLoans = economy.loans.filter((l) => loanAfterPayment(l) === null);
  // The collection fee of what the waste step of this close collected (P3-09); a direct call estimates it.
  closeBudget(state, stats, month?.snapshot ?? stats, ctx, month?.waste ? { collected: month.waste.collected } : undefined);
}

export const economySystem: SimSystem = { name: 'economy', monthly: economyMonthly };
