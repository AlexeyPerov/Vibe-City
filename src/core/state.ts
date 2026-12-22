// GameState: everything the simulation owns. Created here, advanced only by stepTick (sim/tick.ts).

import { BALANCE } from './config/balance.ts';
import type { ExpenseLine } from './config/civic.ts';
import { openLedger, type CashLedger, type LoanState, type MonthReportProto2 } from './contracts.ts';
import { fork, seedRng, type RngState } from './rng.ts';
import { recomputeRoadNetwork } from './rules/roads.ts';
import { computeDemand } from './sim/economy.ts';
import { recomputeFields } from './sim/fields.ts';
import {
  DEPARTMENTS,
  isMapPreset,
  MAP_PRESETS,
  perType,
  STRIKE_DEPARTMENTS,
  type Department,
  type MapPreset,
  type MapSize,
  type OrdinanceId,
  type PerType,
  type StrikeDepartment,
  type ZoneKey,
} from './types.ts';
import type { Building } from './world/buildings.ts';
import { generateMap, MAPGEN_SALT } from './world/mapgen.ts';
import { emptyWasteStore, type WasteStore } from './world/waste-store.ts';
import { createWorld, type World } from './world/world.ts';

export type PerZone<T> = Record<ZoneKey, T>;

/** Budget lines of the monthly expenses: roads, power, water, six departments, loan interest (proto-2 §4.2). */
export type ExpenseItem = ExpenseLine;

/**
 * One closed month of the budget (GAME_DESIGN §9.4, proto-2 §4.2). Written by the economy system
 * (sim/economy.ts). The proto-2 part (P2-03): taxed and final population, the operating result and the
 * cash flow of the month from its ledger.
 */
export interface MonthReport extends MonthReportProto2 {
  /** Tick of the first day of the month this report covers. */
  monthStartTick: number;
  /** Funds after the month was closed. */
  funds: number;
  /** Tax income, whole dollars per zone. */
  income: PerZone<number>;
  /** Operating expenses, whole dollars per line (`EXPENSE_LINES`; interest included, principal not). */
  expenses: Record<ExpenseItem, number>;
  /** Population after the close (`populationEnd`); kept for the first-prototype readers. */
  population: number;
  /** Demand after this month's update: the HUD bars of R, C and I (the sums of their types, ±100). */
  demand: PerZone<number>;
  /** Proto-5 (P5-03): residents (R types) and occupied jobs (C, I types) of each developer type after the close. */
  populationByType: PerType<number>;
}

/**
 * Funding of each department, integer percent `funding.min..fundingMax(d)` in steps of `funding.step`
 * (GAME_DESIGN proto-3 §3), 100 by default: the level `setFunding` last gave the department and all its
 * buildings. Parks, recycling and landfills follow it; a building with funding of its own
 * (`Building.funding`, P3-02) keeps its own until the next `setFunding`, and a new one starts at this level.
 */
export type FundingLevels = Record<Department, number>;

export function defaultFunding(): FundingLevels {
  return Object.fromEntries(DEPARTMENTS.map((d) => [d, BALANCE.funding.default])) as FundingLevels;
}

/** Highest funding of `department` (GAME_DESIGN proto-3 §3): 120 %, parks 100 % (BALANCE §5). */
export function fundingMax(department?: Department): number {
  const { max, maxOf } = BALANCE.funding;
  return department === 'parks' ? maxOf.parks : max;
}

/**
 * A level `setFunding` accepts and a save may hold: a whole percent in `funding.min..fundingMax(department)`,
 * a multiple of the step (without a department: the widest range, 0–120).
 */
export function isFundingLevel(value: unknown, department?: Department): value is number {
  const { min, step } = BALANCE.funding;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= fundingMax(department) && value % step === 0;
}

/**
 * A strike of a department (GAME_DESIGN proto-3 §3, `sim/strikes.ts`): it lasts until `untilTick` at most
 * (the month close that reaches it ends it) and earlier when funding or the places grade recover. `null`
 * while the department works normally.
 */
export interface StrikeState {
  untilTick: number;
}

/**
 * Strikes by department: the four services (police, fire, education, health; owner P3-02) and since proto-4
 * the utility departments power, water and waste (`STRIKE_DEPARTMENTS`; storage P4-00, rules P4-05).
 */
export type StrikeLevels = Record<StrikeDepartment, StrikeState | null>;

export function noStrikes(): StrikeLevels {
  return Object.fromEntries(STRIKE_DEPARTMENTS.map((s) => [s, null])) as StrikeLevels;
}

/**
 * The tax memory of a developer type (GAME_DESIGN proto-3 §5, proto-5 §5): demand reads the highest rate of the last
 * 90 days, `rate` (tenths of a percent, P5-D13), until `untilTick`; after it the current rate. Owner: P3-03, by type P5-03.
 */
export interface TaxPeak {
  rate: number;
  untilTick: number;
}

/** Every type at `rate` tenths of a percent (default 90 = 9 %). */
export function defaultTaxRates(rate: number = BALANCE.wealthTaxes.defaultTenths): PerType<number> {
  return perType(() => rate);
}

export function defaultTaxPeaks(rate: number = BALANCE.wealthTaxes.defaultTenths): PerType<TaxPeak> {
  return perType(() => ({ rate, untilTick: 0 }));
}

export interface EconomyState {
  funds: number;
  /** Proto-2 department funding (P2-00 storage, P2-03 command and expenses). */
  funding: FundingLevels;
  /**
   * Rates set by the player for each developer type, whole tenths of a percent 0–200 (P5-03, P5-D13: 90 = 9 %); income
   * uses these, demand the higher `taxPeak` while it holds.
   */
  taxRates: PerType<number>;
  /** The HUD bars, −100..100: the smoothed demand of the types of each zone summed (`typeDemand`, P5-03). */
  demand: PerZone<number>;
  /** Smoothed demand of each developer type, −1 000..1 000 (P5-03, GAME_DESIGN proto-5 §5). */
  typeDemand: PerType<number>;
  /** The last closed month; `null` until the first month ends. Same record as the last `history` entry. */
  lastMonth: MonthReport | null;
  /** Up to `BALANCE.finance.historyMonths` reports, oldest first; the open month is in `ledger`. */
  history: MonthReport[];
  /** Consecutive closed months whose operating result (taxes − operating expenses) is negative. */
  deficitStreak: number;
  /**
   * Outstanding loans in the order they were taken, at most `loans.maxCount` (proto-3: was the one
   * `loan` of P2-03); a loan leaves the list with its last payment. Owner: P3-03.
   */
  loans: LoanState[];
  /** P2-03: every movement of funds in the open month; `ledgerClosing(ledger) === funds` at all times. */
  ledger: CashLedger;
  /** Strikes by department (P3-02). */
  strikes: StrikeLevels;
  /** Tax memory by developer type (P3-03, by type P5-03; sim/taxes.ts): what demand reads for 90 days after a change. */
  taxPeak: PerType<TaxPeak>;
  /** Enacted ordinances, sorted and without repeats (`ORDINANCE_IDS` order). Owner: P3-04. */
  ordinances: OrdinanceId[];
}

/** Growth bookkeeping that spans the days of a month (sim/growth.ts). */
export interface GrowthState {
  /** Buildings abandoned since the month started: the monthly `buildings_abandoned` summary (GAME_DESIGN §11). */
  abandonedThisMonth: number;
  /** Lots and buildings evaluated this month whose next step waits for power alone (`power_needed`, P3-08: lots too). */
  waitingForPower: number;
  /** Lots and buildings evaluated this month whose next step waits for water alone (`water_needed`). */
  waitingForWater: number;
}

export function emptyGrowthState(): GrowthState {
  return { abandonedThisMonth: 0, waitingForPower: 0, waitingForWater: 0 };
}

/** Count of buildings per row of the stage tables. */
/** Counts by stage of one zone, index 0 = stage 1 (8 entries; I uses 1–3). */
export type StageCounts = number[];

/**
 * City totals (GAME_DESIGN §9.1). Population and jobs count only `active` buildings and are refreshed
 * by the economy system once a month; power and water are written by the utilities system (T06).
 */
export interface CityStats {
  /** P: residents of active R buildings. */
  population: number;
  /** Jc, Ji: jobs of active C and I buildings. */
  jobsC: number;
  jobsI: number;
  /** W = round(workforce share · P): half the residents (AP-40, P5-03; proto-3 had 0.38). */
  workforce: number;
  /** min(W, Jc + Ji). */
  employed: number;
  /** (W − employed) / max(W, 1), 0..1. */
  unemployment: number;
  /**
   * employed / max(Jc + Ji, 1), 0..1: the share of the occupied jobs that find a worker — only the worker-shortage
   * notification reads it since P5-03 (income and the jobs themselves follow occupancy, AP-55).
   */
  jobFill: number;
  /** Active R/C/I buildings by stage (index 0 = stage 1), for the UI. */
  buildingsByStage: PerZone<StageCounts>;
  /**
   * Residents (R types) and jobs (C, I types) of the active buildings of each developer type, each weighted by the
   * income factor of its stage (`stageIncomeFactor`, AP-02) and by what a building that declined is worth (−25 % a
   * level, BALANCE §9 P): what the tax of a type counts (P5-02, by type P5-03).
   */
  taxUnits: PerType<number>;
  /**
   * Proto-5 (P5-03): residents (R types) and occupied jobs (C, I types) of each developer type — capacity × occupancy of
   * its active buildings (AP-55). The population a type's stage thresholds read (GAME_DESIGN proto-5 §4).
   */
  typePopulation: PerType<number>;
  /**
   * Residents of each R type by EQ band 1–4 (education of the home, AP-39): `[R1 EQ1…4, R2 EQ1…4, R3 EQ1…4]`, what the
   * business demand matrix reads (P5-03).
   */
  residentsByBand: number[];
  /** Active buildings of each developer type by stage (index 0 = stage 1): the shares of stages (P5-03, AP-48). */
  typeStages: PerType<StageCounts>;
  /** Residents the workers of working civic buildings and utilities need, by wealth R1 / R2 / R3 (AP-50, P5-03). */
  civicResidents: [number, number, number];
  /** Power: sums over the power grids (P4-01). */
  powerSupply: number;
  powerDemand: number;
  waterSupply: number;
  waterDemand: number;
  /**
   * Proto-4 (P4-01): supply and demand of each power grid as of the last recompute, by grid number − 1 (grids are
   * numbered by their first tile, row by row: `power-grid.ts`), demand with this month's reservations. Saved, like
   * the totals, so a loaded city grows exactly as the one that was saved.
   */
  powerGrids: PowerGridStats[];
  /** Proto-4 (P4-02): supply and demand of each water network (m³ a month), by number − 1 (`water-grid.ts`), as `powerGrids`. */
  waterGrids: PowerGridStats[];
}

/** One power grid in `CityStats.powerGrids`: MWh a month. */
export interface PowerGridStats {
  supply: number;
  demand: number;
}

/** City options chosen in the New City dialog (proto-2). */
export interface CityOptions {
  /** Local fires of R/C/I buildings (GAME_DESIGN §3.4), on by default. Owner: P2-06. */
  localFires: boolean;
}

export function defaultCityOptions(): CityOptions {
  return { localFires: true };
}

/** Salt of the incident RNG stream (`fork(seed, INCIDENT_SALT)`): "fire". */
export const INCIDENT_SALT = 0x66697265;

/** Incidents (P2-06) draw from their own saved stream, so a fire never shifts the growth RNG. */
export interface IncidentState {
  rng: RngState;
}

/**
 * Version of the state and of the save format that holds it: 5 since proto-5 (P5-00: the `elevation` layer, the map's
 * terrain preset and water level, the developer, stage and facing of buildings). The loader reads only this version
 * (DECISIONS P3-D02, P5-D04): older files are `outdated_format`, there are no migrations.
 */
export const STATE_VERSION = 5;

/**
 * The terrain of the map (proto-5, GAME_DESIGN §1): the preset it was generated from and its one water level in
 * metres — tiles whose `elevation` is below it are water (DECISIONS P5-D06). Flat maps have level 0: no water.
 */
export interface MapTerrain {
  preset: MapPreset;
  waterLevel: number;
}

export interface GameState {
  version: typeof STATE_VERSION;
  /** `createdAt` is set outside the core (no clock here) and is excluded from the state hash. */
  meta: { name: string; seed: number; createdAt: string };
  /** Days since Jan 1, 2000. */
  tick: number;
  /** Simulation RNG; procedural generators use `fork` and never advance it. */
  rng: RngState;
  world: World;
  /** Proto-5 (P5-00): terrain preset and water level; heights are the `elevation` layer of `world`. */
  map: MapTerrain;
  /** Ordered by id. */
  buildings: Building[];
  /** Derived id → building map: not saved, rebuilt with `rebuildBuildingIndex` on load. */
  buildingIndex: Map<number, Building>;
  nextBuildingId: number;
  economy: EconomyState;
  growth: GrowthState;
  stats: CityStats;
  /** One-off milestones: notification slots that fire once (sim/notifications.ts). */
  flags: Record<string, boolean>;
  /** Notification slot → month index (`monthIndexOf`) it last fired in, for cooldowns (sim/notifications.ts). */
  cooldowns: Record<string, number>;
  // Proto-2 (P2-00 storage; table in specs/proto-2/ARCHITECTURE.md §2).
  options: CityOptions;
  incidents: IncidentState;
  /** Street waste of demolished sources and landfill contents (P2-05); building backlogs are on the records. */
  waste: WasteStore;
}

export interface NewGameOptions {
  seed: number;
  size?: SimMapSize;
  name?: string;
  createdAt?: string;
  /** Local fires (GAME_DESIGN §3.4); default on. */
  localFires?: boolean;
  /** Terrain preset (proto-5 §1, answer В3 «а»); default `flat`. */
  preset?: MapPreset;
}

export function perZone<T>(make: () => T): PerZone<T> {
  return { R: make(), C: make(), I: make() };
}

export function emptyStageCounts(): StageCounts {
  return [0, 0, 0, 0, 0, 0, 0, 0];
}

export function emptyStats(): CityStats {
  return {
    population: 0,
    jobsC: 0,
    jobsI: 0,
    workforce: 0,
    employed: 0,
    unemployment: 0,
    jobFill: 0,
    buildingsByStage: perZone(emptyStageCounts),
    taxUnits: perType(() => 0),
    typePopulation: perType(() => 0),
    residentsByBand: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    typeStages: perType(emptyStageCounts),
    civicResidents: [0, 0, 0],
    powerSupply: 0,
    powerDemand: 0,
    waterSupply: 0,
    waterDemand: 0,
    powerGrids: [],
    waterGrids: [],
  };
}

export function isMapSize(value: number): value is MapSize {
  return (BALANCE.map.sizes as readonly number[]).includes(value);
}

/**
 * Map sides a new game may have: the sizes the game offers plus 256 for runs without a renderer —
 * the benchmark and the console run (T19, PLAN §6 "tick 256×256"). The game never asks for 256.
 */
export const SIM_MAP_SIZES = [...BALANCE.map.sizes, 256] as const;
export type SimMapSize = (typeof SIM_MAP_SIZES)[number];

export function isSimMapSize(value: number): value is SimMapSize {
  return (SIM_MAP_SIZES as readonly number[]).includes(value);
}

/**
 * A new game: grass, trees and the highway generated from the seed (GAME_DESIGN §2), derived road
 * layers and the fields ready (desirability is not all zeros before the first month ends, D-35), and the demand of an
 * empty city (P5-03).
 * The map generator runs on its own forked RNG, so the simulation RNG starts at `seedRng(seed)`
 * whatever the map looks like (D-30).
 */
export function createNewGame(options: NewGameOptions): GameState {
  const size = options.size ?? BALANCE.map.defaultSize;
  if (!isSimMapSize(size)) {
    throw new RangeError(`Map size must be one of ${SIM_MAP_SIZES.join(', ')}, got ${size}`);
  }
  const seed = options.seed >>> 0;
  const world = createWorld(size, size);
  const preset = options.preset ?? 'flat';
  if (!isMapPreset(preset)) throw new RangeError(`Map preset must be one of ${MAP_PRESETS.join(', ')}, got ${String(preset)}`);
  generateMap(world, fork(seed, MAPGEN_SALT), preset);
  recomputeRoadNetwork(world);
  const state: GameState = {
    version: STATE_VERSION,
    meta: { name: options.name ?? BALANCE.city.defaultName, seed, createdAt: options.createdAt ?? '' },
    tick: 0,
    rng: seedRng(seed),
    world,
    map: { preset, waterLevel: BALANCE.terrain.waterLevel[preset] },
    buildings: [],
    buildingIndex: new Map(),
    nextBuildingId: 1,
    economy: {
      funds: BALANCE.economy.startingFunds,
      funding: defaultFunding(),
      taxRates: defaultTaxRates(),
      demand: perZone(() => 0),
      typeDemand: perType(() => 0),
      lastMonth: null,
      history: [],
      deficitStreak: 0,
      loans: [],
      ledger: openLedger(BALANCE.economy.startingFunds),
      strikes: noStrikes(),
      taxPeak: defaultTaxPeaks(),
      ordinances: [],
    },
    growth: emptyGrowthState(),
    stats: emptyStats(),
    flags: {},
    cooldowns: {},
    options: { ...defaultCityOptions(), ...(options.localFires === undefined ? {} : { localFires: options.localFires }) },
    incidents: { rng: fork(seed, INCIDENT_SALT) },
    waste: emptyWasteStore(),
  };
  recomputeFields(state);
  // P5-03: a new city starts with the demand of an empty city (the targets its bases give, GAME_DESIGN proto-5 §5), so
  // builders come from the first day — not only after the first month close.
  const empty = computeDemand(state, state.stats);
  state.economy.typeDemand = perType((t) => empty.types[t].target);
  state.economy.demand = { ...empty.target };
  return state;
}
