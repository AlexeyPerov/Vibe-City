// Every tunable number of the game (GAME_DESIGN.md is the narrative; this file is the source of truth).
// Systems never hard-code balance values: they read them from BALANCE.
// Stage tables use keys 1/2/3 for 1×1 buildings and `big` for merged 2×2 buildings.
// The proto-2 systems keep their starting numbers in balance-proto2.ts and proto-3 its SC4 numbers in
// balance-proto3.ts and proto-4 its network numbers in balance-proto4.ts, spread in at the end in that order
// (a later stage's key overrides an earlier one).
// The numbers here (map, calendar, stage capacities, notification thresholds) are the first prototype's
// (specs/first-proto GAME_DESIGN, tuned by its T16 balance run), not SimCity 4 numbers: SC4 has no stages or
// fixed calendar, and the proto-3 review (P3-15, K18) kept them as they are. Stage capacities: first-proto GAME_DESIGN §6.

import { PROTO2_BALANCE } from './balance-proto2.ts';
import { PROTO3_BALANCE } from './balance-proto3.ts';
import { PROTO4_BALANCE } from './balance-proto4.ts';
import { PROTO5_BALANCE } from './balance-proto5.ts';

export const BALANCE = {
  // Map generation of the first prototype (GAME_DESIGN first-proto §2): sizes, tree cover, the one highway.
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

  // The first prototype's calendar: a tick is a day, 30-day months, speeds of its HUD.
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

  // Prices of zoning, roads, landfill and demolition: `money` (balance-proto3.ts, P3-01).

  buildings: {
    /** Residents (R) or jobs (C, I) per building. */
    capacity: {
      R: { 1: 8, 2: 20, 3: 45, big: 220 },
      C: { 1: 4, 2: 10, 3: 22, big: 110 },
      I: { 1: 6, 2: 14, 3: 26, big: 120 },
    },
    // Power (MWh) and water (m³) a building draws a month by zone and stage: `consumption` (balance-proto3.ts, P3-10, AP-08).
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
    // The first stage that needs power or water, the months a building lasts without them or a road, and the
    // desirability a lot needs: `zoneGrowth` (balance-proto3.ts, P3-08).
    /** Age since the building appeared (`bornAt`), in months, to reach a stage. */
    minAgeMonths: { 2: 6, 3: 12 },
    /** Minimum desirability to reach a stage. */
    levelThreshold: {
      R: { 2: 40, 3: 55, big: 60 },
      C: { 2: 40, 3: 55, big: 62 },
      I: { 2: 30, 3: 45, big: 55 },
    },
    /** demand < demandBelow: p = base · (demandBelow − demand)/span of being abandoned. */
    abandon: { demandBelow: -25, base: 0.08, span: 75 },
    /** An abandoned building is cleared with this chance a month while demand > demandAbove. */
    abandonedSelfClear: { demandAbove: 10, chance: 0.15 },
    merge: { base: 0.12, minDemand: 10 },
  },

  // Air pollution (`air`) and desirability (`desirability`): balance-proto3.ts, P3-08 (SC4 scale and terms).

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
    // The tax term: `taxes.demand` (balance-proto3.ts, P3-03: a share of the balance term).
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
    // Tax rates, their memory and income per resident or job: `taxes` (balance-proto3.ts, P3-03).
    // Road upkeep moved to `money.road` (balance-proto3.ts, P3-01).
    // History length moved to `finance.historyMonths` (proto-2, P2-03).
  },

  // Thresholds of the first prototype's notifications (its GAME_DESIGN §11); `highTaxRate` 12 sits 3 points above the
  // SC4 neutral 9 % (AP-03: −26 % of a zone's balance), where the tax term starts to hurt.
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
  ...PROTO4_BALANCE,
  ...PROTO5_BALANCE,
} as const;

export type Balance = typeof BALANCE;
