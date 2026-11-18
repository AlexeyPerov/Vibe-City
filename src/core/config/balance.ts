// Every tunable number of the game (GAME_DESIGN.md is the narrative; this file is the source of truth).
// Systems never hard-code balance values: they read them from BALANCE.
// Stage tables use keys 1/2/3 for 1×1 buildings and `big` for merged 2×2 buildings.
// The proto-2 systems keep their starting numbers in balance-proto2.ts and proto-3 its SC4 numbers in
// balance-proto3.ts, spread in at the end in that order (a proto-3 key overrides a proto-2 one).

import { PROTO2_BALANCE } from './balance-proto2.ts';
import { PROTO3_BALANCE } from './balance-proto3.ts';

export const BALANCE = {
  map: {
    defaultSize: 64,
    sizes: [32, 64, 128],
    treeDensity: 0.15,
    treeVariants: 4,
    /**
     * Shape of the tree clusters: two octaves of value noise (periods in tiles) plus per-tile jitter;
     * the top `treeDensity` share of tiles gets trees. Species follow patches of `speciesPatch` tiles,
     * `speciesMix` of the trees in a patch are of another species.
     */
    treeNoise: { period: 7, detailPeriod: 3, detailWeight: 0.35, jitter: 0.12, speciesPatch: 9, speciesMix: 0.3 },
    /** Highway offset from the map edge is chosen in [min, max] × size. */
    highwayOffset: { min: 1 / 3, max: 2 / 3 },
    highwayTreeClearRadius: 1,
  },

  time: {
    daysPerMonth: 30,
    monthsPerYear: 12,
    startYear: 2000,
    /** Ticks (days) per real second for speeds 0 (pause), 1, 2, 3. */
    ticksPerSecond: [0, 4, 10, 30],
  },

  city: {
    nameMaxLength: 40,
    defaultName: 'New City',
  },

  roads: {
    /** Manhattan radius in which a road connected to the highway gives a tile access. */
    accessRadius: 3,
  },

  costs: {
    road: 10,
    /** Zoning is priced by the target density per changed tile: `density.zoneCost` (proto-2 §1). */
    dezone: 1,
    bulldozeRoad: 5,
    bulldozeTree: 5,
    /** Zone building demolition: this × level × tiles (2×2 level 3 = 120). */
    bulldozeBuildingPerLevelTile: 10,
    bulldozeAbandonedPerTile: 5,
    // Utilities and civic buildings: `demolishCost` of the proto-3 catalog (balance-proto3.ts).
  },

  buildings: {
    /** Residents (R) or jobs (C, I) per building. */
    capacity: {
      R: { 1: 8, 2: 20, 3: 45, big: 220 },
      C: { 1: 4, 2: 10, 3: 22, big: 110 },
      I: { 1: 6, 2: 14, 3: 26, big: 120 },
    },
    /** Consumption only applies from the stage that requires the resource (power: 2+, water: 3+). */
    power: {
      R: { 1: 0, 2: 2, 3: 4, big: 18 },
      C: { 1: 0, 2: 3, 3: 5, big: 22 },
      I: { 1: 0, 2: 4, 3: 7, big: 30 },
    },
    water: {
      R: { 1: 0, 2: 0, 3: 3, big: 14 },
      C: { 1: 0, 2: 0, 3: 3, big: 14 },
      I: { 1: 0, 2: 0, 3: 4, big: 18 },
    },
    constructionDays: 20,
    mergeConstructionDays: 60,
    /**
     * R/C/I appearance variants: `variant` is drawn from [0, variants) on spawn, upgrade and merge, so
     * the renderer's mesh cache (kind, level, size, variant, state) stays small (D-36).
     */
    variants: 16,
  },

  /** Growth of zone buildings (GAME_DESIGN §6.3–6.4); every tile is evaluated once a month. */
  growth: {
    /**
     * Empty lot: needs demand > spawnMinDemand;
     * p = (spawnBase · max(0, demand)/100 + speculativeChance) · (spawnDesirabilityBias + desirability/100).
     * Developers also build ahead of demand (`speculativeChance`) until it is clearly negative, so an
     * overzoned zone gets overbuilt and its demand goes below zero (D-43).
     */
    spawnBase: 0.25,
    speculativeChance: 0.04,
    spawnMinDemand: -40,
    spawnDesirabilityBias: 0.5,
    /** p = upgradeBase · demand/100 once every upgrade condition holds (demand ≥ upgradeMinDemand). */
    upgradeBase: 0.12,
    upgradeMinDemand: 5,
    /** First stage that needs the resource (a merged 2×2 needs both); consumption follows `buildings.power`/`water`. */
    requiresFromStage: { power: 2, water: 3 },
    /** Age since the building appeared (`bornAt`), in months, to reach a stage. */
    minAgeMonths: { 2: 6, 3: 12 },
    /** Minimum desirability to reach a stage. */
    levelThreshold: {
      R: { 2: 40, 3: 55, big: 60 },
      C: { 2: 40, 3: 55, big: 62 },
      I: { 2: 30, 3: 45, big: 55 },
    },
    /** Months in a row without the requirements of the stage before it drops (a 2×2 or stage 1 is abandoned). */
    troubleMonthsLimit: 3,
    /** demand < demandBelow: p = base · (demandBelow − demand)/span of being abandoned. */
    abandon: { demandBelow: -25, base: 0.08, span: 75 },
    /** An abandoned building is cleared with this chance a month while demand > demandAbove. */
    abandonedSelfClear: { demandAbove: 10, chance: 0.15 },
    merge: { base: 0.12, minDemand: 10 },
  },

  /**
   * Pollution (GAME_DESIGN §8): every source adds strength · max(0, 1 − dist/radius), dist being the
   * Euclidean distance between tile centres and the footprint centre; the sum is capped at `max`.
   * Sources are `active` buildings only (D-35): industry by stage, and power plants and the burning waste
   * plant with their SC4 air through the proto-3 bridge (`bridge.pollutionStrength`, until P3-08).
   */
  pollution: {
    max: 100,
    industrial: { strength: { 1: 12, 2: 22, 3: 32, big: 110 }, radius: { 1: 6, 2: 6, 3: 6, big: 7 } },
  },

  /**
   * Desirability (GAME_DESIGN §8), 0..max, by the weights of the tile's zone (no zone: R). Radii are
   * Chebyshev (square windows of side 2r + 1); a building is in range when any tile of its footprint
   * is (D-35). `*Per` is per item, `*Max` caps the factor (a floor for the negative ones).
   */
  desirability: {
    base: 50,
    max: 100,
    radius: { trees: 2, shops: 5, customers: 6, logistics: 4, abandoned: 2 },
    /** Residents of active R buildings per customer point (`customerPer`) of a tile. */
    residentsPerCustomerPoint: 20,
    weights: {
      R: {
        roadAdjacent: 5, treePer: 2, treeMax: 10, pollutionPer: -0.7, shopPer: 2, shopMax: 8,
        customerPer: 0, customerMax: 0, highwayNoise: -10, logistics: 0, abandonedPer: -5, abandonedMax: -15,
      },
      C: {
        roadAdjacent: 8, treePer: 1, treeMax: 10, pollutionPer: -0.35, shopPer: 0, shopMax: 0,
        customerPer: 1, customerMax: 10, highwayNoise: 0, logistics: 0, abandonedPer: -5, abandonedMax: -15,
      },
      I: {
        roadAdjacent: 5, treePer: 0, treeMax: 0, pollutionPer: 0, shopPer: 0, shopMax: 0,
        customerPer: 0, customerMax: 0, highwayNoise: 0, logistics: 10, abandonedPer: -3, abandonedMax: -15,
      },
    },
  },

  demand: {
    min: -100,
    max: 100,
    /**
     * W = workforceShare · P. Job targets add up to (servicePerCapita + industryPerCapita) · P = 0.52·P,
     * so a balanced city has ~1.37 jobs per worker: housing demand stays near +30 while jobs keep up,
     * and the city keeps growing until land, taxes, desirability, power or water stop it (D-43).
     */
    workforceShare: 0.38,
    baseMigration: 30,
    servicePerCapita: 0.2,
    serviceBase: 12,
    industryPerCapita: 0.32,
    externalMarket: 50,
    /** Denominator floors of raw demand: max(current, floor). */
    rawFloor: { R: 40, C: 20, I: 20 },
    rawWeight: 0.8,
    /** Weight of last month's demand: demand = smoothing · previous + (1 − smoothing) · target. */
    smoothing: 0.5,
    /** taxMod(t) = linear · (neutralRate − t) − quadratic · max(0, t − highFrom)²: 0% → +21, 7% → 0, 20% → −167. */
    tax: { neutralRate: 7, linear: 3, highFrom: 12, quadratic: 2 },
    /** R only: desirabilityFactor · (average desirability of R tiles − desirability.base). */
    desirabilityFactor: 0.2,
    /** Added to every zone while power or water demand exceeds supply. */
    shortagePenalty: -10,
    /**
     * R only, while the city has no working power plant (power supply 0): the target is capped at
     * max → min as P goes from `from` to `to` residents (+100 at 400, 0 at 900, −100 at 1 400), so a
     * town without electricity levels off at ~1 000–1 100 residents however much is zoned (D-43).
     */
    noPowerCap: { from: 400, to: 1400 },
  },

  economy: {
    /**
     * Proto-3: the SC4 start on Hard, 100 000 (SC4-BALANCE §2 P; GAME_DESIGN proto-3 §1), set with the SC4
     * prices of the catalog (DECISIONS proto-3 P3-D09) — the proto-2 start of 20 000 cannot pay a 10 000 coal plant.
     */
    startingFunds: 100000,
    /** Percent. Each month the effective rate moves `catchUp` of the way to the set rate. */
    tax: { min: 0, max: 20, default: 7, catchUp: 0.35 },
    /** Monthly income per resident / filled job at 100% tax. */
    incomePerUnit: { R: 8, C: 10, I: 8 },
    roadUpkeep: 2,
    // History length moved to `finance.historyMonths` (proto-2, P2-03).
  },

  notifications: {
    /** A notification slot fires at most once per this many months. */
    cooldownMonths: 6,
    populationMilestones: [100, 500, 1000, 2500, 5000, 10000, 25000],
    fundsLow: 2000,
    deficitStreakMonths: 3,
    readyForUtilityCount: 5,
    noAccessTiles: 10,
    highUnemployment: 0.15,
    workerShortageJobFill: 0.7,
    /** Labour warnings wait for a real labour market: high_unemployment needs W ≥ this, worker_shortage J ≥ this. */
    laborMinCount: 50,
    highTaxRate: 12,
    abandonedPerMonth: 3,
  },

  ...PROTO2_BALANCE,
  ...PROTO3_BALANCE,
} as const;

export type Balance = typeof BALANCE;
