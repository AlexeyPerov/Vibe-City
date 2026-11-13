// GameState: everything the simulation owns. Created here, advanced only by stepTick (sim/tick.ts).

import { BALANCE } from './config/balance.ts';
import type { ExpenseLine } from './config/civic.ts';
import { openLedger, type CashLedger, type LoanState, type MonthReportProto2 } from './contracts.ts';
import { fork, seedRng, type RngState } from './rng.ts';
import { recomputeRoadNetwork } from './rules/roads.ts';
import { recomputeFields } from './sim/fields.ts';
import { DEPARTMENTS, type Department, type MapSize, type StageKey, type ZoneKey } from './types.ts';
import type { Building } from './world/buildings.ts';
import { generateMap, MAPGEN_SALT } from './world/mapgen.ts';
import { emptyWasteStore, type WasteStore } from './world/waste-store.ts';
import { createWorld, type World } from './world/world.ts';

export type PerZone<T> = Record<ZoneKey, T>;

/** Budget lines of the monthly expenses: roads, power, water, six departments, loan interest (proto-2 §4.2). */
export type ExpenseItem = ExpenseLine;

/** The lines a first-prototype report had (v1 rows and the v1 projection keep only these). */
export const V1_EXPENSE_LINES = ['roads', 'power', 'water'] as const satisfies readonly ExpenseLine[];

/**
 * One closed month of the budget (GAME_DESIGN §9.4, proto-2 §4.2). Written by the economy system
 * (sim/economy.ts). The proto-2 part (P2-03): taxed and final population, the operating result and the
 * cash flow of the month from its ledger; rows of older saves are `legacy` without an invented cash flow.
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
  /** Demand after this month's update. */
  demand: PerZone<number>;
}

/**
 * Funding of each department, integer percent `funding.min..max` in steps of `funding.step`
 * (GAME_DESIGN proto-2 §4.1), 100 by default. Read by parks (P2-02), services (P2-04) and waste
 * (P2-05); set by `setFunding` (P2-03). With no civic building it changes nothing.
 */
export type FundingLevels = Record<Department, number>;

export function defaultFunding(): FundingLevels {
  return Object.fromEntries(DEPARTMENTS.map((d) => [d, BALANCE.funding.default])) as FundingLevels;
}

/** A level `setFunding` accepts and a save may hold: a whole percent in range, a multiple of the step. */
export function isFundingLevel(value: unknown): value is number {
  const { min, max, step } = BALANCE.funding;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max && value % step === 0;
}

export interface EconomyState {
  funds: number;
  /** Proto-2 department funding (P2-00 storage, P2-03 command and expenses). */
  funding: FundingLevels;
  /** Rates set by the player, integer percent (income uses these). */
  taxRates: PerZone<number>;
  /** Rates that catch up with `taxRates` monthly (demand uses these, D-05). */
  effectiveTaxRates: PerZone<number>;
  /** −100..100. */
  demand: PerZone<number>;
  /** The last closed month; `null` until the first month ends. Same record as the last `history` entry. */
  lastMonth: MonthReport | null;
  /** Up to `BALANCE.finance.historyMonths` reports, oldest first; the open month is in `ledger`. */
  history: MonthReport[];
  /** Consecutive closed months whose operating result (taxes − operating expenses) is negative. */
  deficitStreak: number;
  /** P2-03: the one loan while it is outstanding (`takeLoan`), `null` otherwise. */
  loan: LoanState | null;
  /** P2-03: every movement of funds in the open month; `ledgerClosing(ledger) === funds` at all times. */
  ledger: CashLedger;
}

/** Growth bookkeeping that spans the days of a month (sim/growth.ts). */
export interface GrowthState {
  /** Buildings abandoned since the month started: the monthly `buildings_abandoned` summary (GAME_DESIGN §11). */
  abandonedThisMonth: number;
  /** Stage-1 buildings evaluated this month that met every upgrade condition but power (`power_needed`). */
  waitingForPower: number;
  /** Stage-2 buildings evaluated this month that met every upgrade condition but water (`water_needed`). */
  waitingForWater: number;
}

export function emptyGrowthState(): GrowthState {
  return { abandonedThisMonth: 0, waitingForPower: 0, waitingForWater: 0 };
}

/** Count of buildings per row of the stage tables. */
export type StageCounts = Record<StageKey, number>;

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
  /** W = round(workforceShare · P). */
  workforce: number;
  /** min(W, Jc + Ji). */
  employed: number;
  /** (W − employed) / max(W, 1), 0..1. */
  unemployment: number;
  /** employed / max(Jc + Ji, 1), 0..1. */
  jobFill: number;
  /** Active R/C/I buildings by stage (`big` — merged 2×2), for the UI. */
  buildingsByLevel: PerZone<StageCounts>;
  powerSupply: number;
  powerDemand: number;
  waterSupply: number;
  waterDemand: number;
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
 * The transition of a city loaded from a v1 save (GAME_DESIGN §6): new penalties and waste
 * generation ramp from 0 at `startTick` to full at `endTick` (24 months later), no fires before it.
 * Set once by the v1 → v2 migration (P2-07, `persistence/v1-to-v2.ts`), saved, never restarted;
 * cities started under proto-2 rules have `null`. Hooks: P2-06 (`sim/adaptation.ts`).
 */
export interface AdaptationState {
  startTick: number;
  endTick: number;
}

/**
 * Parts of the state proto-2 added, by path, with their neutral values: what a v1 save lacks and the
 * v1 → v2 migration fills in (P2-07, `persistence/v1-to-v2.ts`), and what the v1 projection removes.
 * Neutral values create no service, waste or expense by themselves. A field added after v2 needs a
 * v2 → v3 migration instead.
 */
export const PROTO2_STATE_PATHS = [
  ['economy', 'funding'],
  ['economy', 'loan'],
  ['economy', 'ledger'],
  ['options'],
  ['incidents'],
  ['adaptation'],
  ['waste'],
] as const;
export type Proto2StatePath = (typeof PROTO2_STATE_PATHS)[number];

/**
 * The neutral value of `path` for a city with `seed` and `funds` (fresh objects). A ledger opens with
 * the funds of the moment it starts (for an older save: the funds at loading, GAME_DESIGN §6).
 */
export function proto2StateDefault(path: Proto2StatePath, seed: number, funds = 0): unknown {
  switch (path[0]) {
    case 'economy':
      if (path[1] === 'loan') return null;
      if (path[1] === 'ledger') return openLedger(funds);
      return defaultFunding();
    case 'options':
      return defaultCityOptions();
    case 'incidents':
      return { rng: fork(seed, INCIDENT_SALT) } satisfies IncidentState;
    case 'adaptation':
      return null;
    case 'waste':
      return emptyWasteStore();
  }
}

/** Version of the state (and of the save format that holds it): 2 since proto-2 (P2-07). */
export const STATE_VERSION = 2;

export interface GameState {
  version: typeof STATE_VERSION;
  /** `createdAt` is set outside the core (no clock here) and is excluded from the state hash. */
  meta: { name: string; seed: number; createdAt: string };
  /** Days since Jan 1, 2000. */
  tick: number;
  /** Simulation RNG; procedural generators use `fork` and never advance it. */
  rng: RngState;
  world: World;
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
  // Proto-2 (P2-00 storage, neutral until the owner tasks; table in specs/proto-2/ARCHITECTURE.md §2).
  options: CityOptions;
  incidents: IncidentState;
  /** `null` unless the city came from a v1 save (the v1 → v2 migration, P2-07). */
  adaptation: AdaptationState | null;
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
}

export function perZone<T>(make: () => T): PerZone<T> {
  return { R: make(), C: make(), I: make() };
}

export function emptyStageCounts(): StageCounts {
  return { 1: 0, 2: 0, 3: 0, big: 0 };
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
    buildingsByLevel: perZone(emptyStageCounts),
    powerSupply: 0,
    powerDemand: 0,
    waterSupply: 0,
    waterDemand: 0,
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
 * layers and the fields ready (desirability is not all zeros before the first month ends, D-35).
 * The map generator runs on its own forked RNG, so the simulation RNG starts at `seedRng(seed)`
 * whatever the map looks like (D-30).
 */
export function createNewGame(options: NewGameOptions): GameState {
  const size = options.size ?? BALANCE.map.defaultSize;
  if (!isSimMapSize(size)) {
    throw new RangeError(`Map size must be one of ${SIM_MAP_SIZES.join(', ')}, got ${size}`);
  }
  const seed = options.seed >>> 0;
  const tax = BALANCE.economy.tax.default;
  const world = createWorld(size, size);
  generateMap(world, fork(seed, MAPGEN_SALT));
  recomputeRoadNetwork(world);
  const state: GameState = {
    version: STATE_VERSION,
    meta: { name: options.name ?? BALANCE.city.defaultName, seed, createdAt: options.createdAt ?? '' },
    tick: 0,
    rng: seedRng(seed),
    world,
    buildings: [],
    buildingIndex: new Map(),
    nextBuildingId: 1,
    economy: {
      funds: BALANCE.economy.startingFunds,
      funding: defaultFunding(),
      taxRates: perZone(() => tax),
      effectiveTaxRates: perZone(() => tax),
      demand: perZone(() => 0),
      lastMonth: null,
      history: [],
      deficitStreak: 0,
      loan: null,
      ledger: openLedger(BALANCE.economy.startingFunds),
    },
    growth: emptyGrowthState(),
    stats: emptyStats(),
    flags: {},
    cooldowns: {},
    options: { ...defaultCityOptions(), ...(options.localFires === undefined ? {} : { localFires: options.localFires }) },
    incidents: { rng: fork(seed, INCIDENT_SALT) },
    adaptation: null,
    waste: emptyWasteStore(),
  };
  recomputeFields(state);
  return state;
}
