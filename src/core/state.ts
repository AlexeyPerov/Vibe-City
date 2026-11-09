// GameState: everything the simulation owns. Created here, advanced only by stepTick (sim/tick.ts).

import { BALANCE } from './config/balance.ts';
import { fork, seedRng, type RngState } from './rng.ts';
import { recomputeRoadNetwork } from './rules/roads.ts';
import { recomputeFields } from './sim/fields.ts';
import type { MapSize, StageKey, ZoneKey } from './types.ts';
import type { Building } from './world/buildings.ts';
import { generateMap, MAPGEN_SALT } from './world/mapgen.ts';
import { createWorld, type World } from './world/world.ts';

export type PerZone<T> = Record<ZoneKey, T>;

/** Budget lines of the monthly expenses (GAME_DESIGN §9.4). */
export type ExpenseItem = 'roads' | 'power' | 'water';

/** One closed month of the budget (GAME_DESIGN §9.4). Written by the economy system (sim/economy.ts). */
export interface MonthReport {
  /** Tick of the first day of the month this report covers. */
  monthStartTick: number;
  /** Funds after the month was closed. */
  funds: number;
  /** Whole dollars per zone. */
  income: PerZone<number>;
  /** Whole dollars per budget line. */
  expenses: Record<ExpenseItem, number>;
  population: number;
  /** Demand after this month's update. */
  demand: PerZone<number>;
}

export interface EconomyState {
  funds: number;
  /** Rates set by the player, integer percent (income uses these). */
  taxRates: PerZone<number>;
  /** Rates that catch up with `taxRates` monthly (demand uses these, D-05). */
  effectiveTaxRates: PerZone<number>;
  /** −100..100. */
  demand: PerZone<number>;
  /** The last closed month; `null` until the first month ends. Same record as the last `history` entry. */
  lastMonth: MonthReport | null;
  /** Up to `BALANCE.economy.historyMonths` reports, oldest first. */
  history: MonthReport[];
  /** Consecutive closed months with income < expenses; reset by a month that is not in deficit. */
  deficitStreak: number;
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

export interface GameState {
  version: 1;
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
}

export interface NewGameOptions {
  seed: number;
  size?: SimMapSize;
  name?: string;
  createdAt?: string;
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
    version: 1,
    meta: { name: options.name ?? BALANCE.city.defaultName, seed, createdAt: options.createdAt ?? '' },
    tick: 0,
    rng: seedRng(seed),
    world,
    buildings: [],
    buildingIndex: new Map(),
    nextBuildingId: 1,
    economy: {
      funds: BALANCE.economy.startingFunds,
      taxRates: perZone(() => tax),
      effectiveTaxRates: perZone(() => tax),
      demand: perZone(() => 0),
      lastMonth: null,
      history: [],
      deficitStreak: 0,
    },
    growth: emptyGrowthState(),
    stats: emptyStats(),
    flags: {},
    cooldowns: {},
  };
  recomputeFields(state);
  return state;
}
