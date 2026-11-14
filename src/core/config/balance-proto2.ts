// Starting numbers of the proto-2 systems (GAME_DESIGN proto-2 §1–§6), spread into BALANCE (balance.ts).
// Fixed by P2-00 so that every contract has concrete values; P2-12 tunes them against PLAN §6 and
// records the final table. Changing a number is tuning; changing what a number means is a rule
// change and needs a DECISIONS entry. Nothing here is read by the simulation before its owner task
// wires it (the owner is named per section).

export const PROTO2_BALANCE = {
  /** Zone density (GAME_DESIGN §1). Owner: P2-01. */
  density: {
    /**
     * Price per tile that actually changes zone or density, by the target density (no refunds, a
     * repeat is free): `zone` and `setZoneDensity`, preview and apply alike (`zoneChangeCost`).
     */
    zoneCost: { low: 5, medium: 10, high: 20 },
    /** Highest stage a building may reach on its density. A 2×2 merge needs `high` on all four tiles. */
    maxStage: { low: 1, medium: 2, high: 3 },
    /** Density of new R/C/I zoning when the command names none. */
    zoneDefault: 'low',
    /** Density every R/C/I tile of a v1 save gets (GAME_DESIGN §6): old stages and merges stay legal. */
    legacy: 'high',
  },

  /**
   * Player-placed public buildings (GAME_DESIGN §2, §3, §5). `upkeep` is the full monthly upkeep at
   * 100% funding (P2-03 applies `funding.baseShare`); `buildDays` 0 would mean built at once.
   * `capacity` units by kind: police — residents, fire — risk-weighted capacity (`services.demand.fire`),
   * school — pupils, hospital — residents, recycling / incinerator — waste units a month; parks have none.
   * `radius` — Chebyshev tiles from the nearest footprint tile (0: the whole road network).
   * Owners: parks P2-02, services P2-04, waste processing P2-05.
   */
  civic: {
    park: { w: 1, h: 1, cost: 300, upkeep: 15, department: 'parks', buildDays: 10, powerUse: 0, waterUse: 0, needsPower: false, needsWater: false, capacity: 0, radius: 4 },
    plaza: { w: 2, h: 2, cost: 1600, upkeep: 60, department: 'parks', buildDays: 20, powerUse: 0, waterUse: 0, needsPower: false, needsWater: false, capacity: 0, radius: 6 },
    police_station: { w: 2, h: 2, cost: 2500, upkeep: 200, department: 'police', buildDays: 45, powerUse: 10, waterUse: 6, needsPower: true, needsWater: true, capacity: 2500, radius: 12 },
    fire_station: { w: 2, h: 2, cost: 2500, upkeep: 200, department: 'fire', buildDays: 45, powerUse: 10, waterUse: 10, needsPower: true, needsWater: true, capacity: 5000, radius: 12 },
    school: { w: 2, h: 2, cost: 3000, upkeep: 270, department: 'education', buildDays: 60, powerUse: 12, waterUse: 8, needsPower: true, needsWater: true, capacity: 500, radius: 14 },
    hospital: { w: 2, h: 2, cost: 4500, upkeep: 380, department: 'health', buildDays: 60, powerUse: 18, waterUse: 14, needsPower: true, needsWater: true, capacity: 4000, radius: 16 },
    recycling_center: { w: 2, h: 2, cost: 5000, upkeep: 320, department: 'waste', buildDays: 45, powerUse: 16, waterUse: 8, needsPower: true, needsWater: true, capacity: 250, radius: 0 },
    incinerator: { w: 2, h: 2, cost: 6500, upkeep: 380, department: 'waste', buildDays: 45, powerUse: 20, waterUse: 6, needsPower: true, needsWater: true, capacity: 500, radius: 0 },
  },
  /** Demolition of a civic building as a share of its build cost (like `costs.utilityDemolishShare`). */
  civicDemolishShare: 0.2,

  /** Department funding (GAME_DESIGN §4.1). Owner: P2-03. */
  funding: {
    /** Integer percent, multiples of `step`. */
    min: 0,
    max: 100,
    step: 5,
    default: 100,
    /** expense = round(fullUpkeep · (baseShare + (1 − baseShare) · funding / 100)). */
    baseShare: 0.2,
  },

  /** The one simple loan (GAME_DESIGN §4.3). Owner: P2-03. */
  loan: {
    principal: 10000,
    termMonths: 60,
    /** Interest a month on the outstanding principal, in basis points (50 = 0.5%). */
    monthlyRateBp: 50,
  },

  /** Budget history (closed months kept) and forecast length (GAME_DESIGN §4.2). Owner: P2-03. */
  finance: { historyMonths: 120, forecastMonths: 12 },

  /** Park effect on R/C desirability (GAME_DESIGN §2). Radii are in `civic`. Owner: P2-02. */
  parks: {
    /** Desirability points next to the footprint, falling linearly to 0 just past the radius. */
    bonus: { park: 8, plaza: 12 },
    /** All park terms of one tile together. */
    cap: 15,
    /** Share of the bonus by zone of the tile; industry gets none. */
    zoneShare: { R: 1, C: 0.75, I: 0 },
  },

  /** Service demand (GAME_DESIGN §3.2). Owner: P2-04. */
  services: {
    /** Demand units of an active R/C/I building per unit of its capacity, rounded to a whole unit. */
    demand: {
      police: { R: 1, C: 0, I: 0 },
      fire: { R: 1, C: 1.5, I: 2 },
      education: { R: 0.18, C: 0, I: 0 },
      health: { R: 1, C: 0, I: 0 },
    },
  },

  /** Social indicators (GAME_DESIGN §3.3). Owners: P2-04 (values), P2-06 (effects). */
  social: {
    /**
     * Education and health of R buildings are whole points 0..max (one byte a building in saves).
     * Monthly step: round((target − value) · rate), at least 1 towards the target while they differ.
     */
    max: 100,
    /** Start of new housing, of migrated v1 housing and of every non-R record. */
    neutral: { education: 40, health: 50 },
    /** Share of the gap to the target closed each month: value += (target − value) · rate. */
    rate: { education: 0.08, health: 0.25 },
    target: {
      education: { unserved: 25, served: 85 },
      health: { unserved: 45, served: 85, pollutionPer: -0.25, min: 10 },
    },
    /** Crime 0..100 of R/C/I: base by zone, + per percent of unemployment, − share removed at full police coverage. */
    crime: { base: { R: 25, C: 30, I: 35 }, unemploymentPer: 0.6, policeReduction: 0.75 },
    /** Fire risk 0..100 of R/C/I: base by zone and stage, − share removed at full fire coverage. */
    fireRisk: { base: { R: 15, C: 20, I: 35 }, stageExtra: { 1: 0, 2: 5, 3: 10, big: 15 }, fireReduction: 0.5 },
    /**
     * Desirability terms at the extremes of each indicator (P2-06), capped together. Education and
     * health give the bonus at 100 and the penalty at 0 (linear on each side of `neutral`); crime and
     * fire risk give `value / 100` of the penalty. The tile reads the neighbourhood: the mean of the
     * active buildings with a footprint tile within Chebyshev `radius` (P2-D21). Industry gets none.
     */
    effects: {
      radius: 3,
      health: { R: 6, C: 0 },
      education: { R: 5, C: 4 },
      crime: { R: -10, C: -6 },
      fireRisk: { R: -6, C: -4 },
      /** Positive terms together; penalties (services after the ramp, plus street waste) together. */
      maxBonus: 12,
      maxPenalty: -20,
      /** Shortage penalties scale from 0 at `from` residents to full at `to`; bonuses always apply. */
      penaltyRamp: { from: 1000, to: 5000 },
    },
  },

  /** Local fires (GAME_DESIGN §3.4). Owner: P2-06. */
  incidents: {
    maxPerMonth: 1,
    /** City chance a month = min(monthlyCap, chancePerRiskPoint · Σ fire risk of active R/C/I). */
    chancePerRiskPoint: 0.00005,
    monthlyCap: 0.2,
    /** Chance that a fire damages the building, reduced by fire coverage of that building. */
    damage: { base: 0.7, coveredReduction: 0.8 },
  },

  /** Waste (GAME_DESIGN §5). Owner: P2-05. One unit ≈ one tonne; mass is whole units plus a fixed-point remainder. */
  waste: {
    /** Milli-units in one unit: generation and decomposition keep `< fixedPoint` remainders. */
    fixedPoint: 1000,
    /** Generation a month, milli-units per unit of capacity (resident or job) of an active building. */
    generationMilli: { R: 40, C: 60, I: 120 },
    /** Street backlog of a building up to `freePerBuilding` units is harmless; every unit above costs. */
    street: { freePerBuilding: 4, desirabilityPer: -1, desirabilityMax: -15, healthPer: -1, healthMax: -20, fireRiskPer: 1, fireRiskMax: 20 },
    landfill: {
      /** Zoning a tile as landfill (paid like zoning) and its full monthly upkeep (waste department). */
      zoneCost: 40,
      upkeepPerTile: 4,
      /** Units one tile holds and accepts a month (× waste funding). */
      capacityPerTile: 2500,
      intakePerTile: 50,
      /** Share of the stored mass that decomposes a month, per mille (15 = 1.5%)... */
      decayPermille: 15,
      /**
       * ...but at least this many units of a tile a month (P2-12, P2-D30): the share alone leaves a long
       * tail (a full tile would take ~46 years to empty); with the floor it empties in ~8 years.
       */
      decayMinPerTile: 25,
      /** Pollution source of a tile at full load, scaling with its fill; nuisance to nearby R/C. */
      pollution: { strengthFull: 30, radius: 4 },
      desirability: { radius: 3, penalty: -8 },
    },
    /** Recycling takes at most this share of the month's new waste (and its capacity × funding). */
    recycling: { maxShare: 0.4 },
    /** An incinerator is a pollution source while it burns (no power output in proto-2). */
    incinerator: { pollution: { strength: 70, radius: 7 } },
  },

  /** Transition of v1 cities (GAME_DESIGN §6). Owners: P2-06 (hooks), P2-07 (migration). */
  adaptation: {
    months: 24,
    /** One warning this many months before the end. */
    warnMonthsBefore: 1,
  },
} as const;
