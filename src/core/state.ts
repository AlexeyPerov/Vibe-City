// GameState: everything the simulation owns. Created here, advanced only by stepTick (sim/tick.ts).

import { BALANCE } from './config/balance.ts';
import { fork, seedRng, type RngState } from './rng.ts';
import { recomputeRoadNetwork } from './rules/roads.ts';
import type { MapSize, ZoneKey } from './types.ts';
import type { Building } from './world/buildings.ts';
import { generateMap, MAPGEN_SALT } from './world/mapgen.ts';
import { createWorld, type World } from './world/world.ts';

export type PerZone<T> = Record<ZoneKey, T>;

/** One closed month of the budget (GAME_DESIGN §9.4). Filled by the economy system (T05). */
export interface MonthReport {
  /** Tick of the first day of the month this report covers. */
  monthStartTick: number;
  funds: number;
  income: PerZone<number>;
  expenses: { roads: number; power: number; water: number };
  population: number;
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
  lastMonth: MonthReport | null;
  /** Up to `BALANCE.economy.historyMonths` reports, oldest first. */
  history: MonthReport[];
}

export interface CityStats {
  population: number;
  jobsC: number;
  jobsI: number;
  workforce: number;
  employed: number;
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
  stats: CityStats;
  /** One-off milestones and notification bookkeeping. */
  flags: Record<string, boolean>;
}

export interface NewGameOptions {
  seed: number;
  size?: MapSize;
  name?: string;
  createdAt?: string;
}

function perZone<T>(value: T): PerZone<T> {
  return { R: value, C: value, I: value };
}

export function isMapSize(value: number): value is MapSize {
  return (BALANCE.map.sizes as readonly number[]).includes(value);
}

/**
 * A new game: grass, trees and the highway generated from the seed (GAME_DESIGN §2), derived road
 * layers ready. The map generator runs on its own forked RNG, so the simulation RNG starts at
 * `seedRng(seed)` whatever the map looks like (D-30).
 */
export function createNewGame(options: NewGameOptions): GameState {
  const size = options.size ?? BALANCE.map.defaultSize;
  if (!isMapSize(size)) {
    throw new RangeError(`Map size must be one of ${BALANCE.map.sizes.join(', ')}, got ${size}`);
  }
  const seed = options.seed >>> 0;
  const tax = BALANCE.economy.tax.default;
  const world = createWorld(size, size);
  generateMap(world, fork(seed, MAPGEN_SALT));
  recomputeRoadNetwork(world);
  return {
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
      taxRates: perZone(tax),
      effectiveTaxRates: perZone(tax),
      demand: perZone(0),
      lastMonth: null,
      history: [],
    },
    stats: {
      population: 0,
      jobsC: 0,
      jobsI: 0,
      workforce: 0,
      employed: 0,
      powerSupply: 0,
      powerDemand: 0,
      waterSupply: 0,
      waterDemand: 0,
    },
    flags: {},
  };
}
