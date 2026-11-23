// Starting numbers of the proto-2 systems (GAME_DESIGN proto-2 §1–§6), spread into BALANCE (balance.ts)
// before the proto-3 numbers (balance-proto3.ts). Proto-3 removed from here what it replaced: the civic
// catalog (now the SC4 catalog), the park bonuses, the desirability effects of the indicators (P3-08) and the
// v1 transition (P3-D02).
// Fixed by P2-00 so that every contract has concrete values; P2-12 tunes them against PLAN §6 and
// records the final table. Changing a number is tuning; changing what a number means is a rule
// change and needs a DECISIONS entry. Nothing here is read by the simulation before its owner task
// wires it (the owner is named per section).

export const PROTO2_BALANCE = {
  /** Zone density (GAME_DESIGN §1). Owner: P2-01. */
  density: {
    /** Highest stage a building may reach on its density. A 2×2 merge needs `high` on all four tiles. */
    maxStage: { low: 1, medium: 2, high: 3 },
    /** Density of new R/C/I zoning when the command names none. */
    zoneDefault: 'low',
  },

  // Department funding: `funding` in balance-proto3.ts (P3-02: 0–120 %, expense ∝ funding).

  // The loan: `loans` in balance-proto3.ts (P3-03: up to 10 SC4 annuity loans).

  /** Budget history (closed months kept) and forecast length (GAME_DESIGN §4.2). Owner: P2-03. */
  finance: { historyMonths: 120, forecastMonths: 12 },

  // Park effect on R/C desirability: `parks` in balance-proto3.ts (P3-08: SC4 Res / Com effects, caps 24 / 20).

  // Service demand: pupils and patients per resident are `places.demand` in balance-proto3.ts (P3-07); police
  // and fire have none since P3-05, P3-06 (coverage fields, no places: `coverage`, `crime` and `fire` there).

  /** Social indicators (GAME_DESIGN §3.3). Owners: P2-04 (values), P2-06 (effects). */
  social: {
    /**
     * Education and health of R buildings are whole points 0..max (one byte a building in saves).
     * Monthly step: round((target − value) · rate), at least 1 towards the target while they differ.
     */
    max: 100,
    /** Start of new housing and of every non-R record. */
    neutral: { education: 40, health: 50 },
    /** Share of the gap to the target closed each month: value += (target − value) · rate. */
    rate: { education: 0.08, health: 0.25 },
    /**
     * The floor of a home's health target (P2-04). The targets at coverage 0 and 1 are `places.target` in
     * balance-proto3.ts (P3-07, AP-15); what pollution takes off them is `air.healthPer` there (P3-08, AP-12).
     */
    target: {
      health: { min: 10 },
    },
    // Crime 0..100 of R/C/I: `crime` in balance-proto3.ts (P3-05: bred by homes, suppressed by the police field).
    // Fire risk 0..100 of R/C/I: from flammability and the fire field (`fire` in balance-proto3.ts, P3-06).
    // Desirability terms of health, education and crime: `desirability` in balance-proto3.ts (P3-08: SC4 ranges,
    // the district and the shortage ramp moved there; fire risk is no desirability term in SC4).
  },

  // Local fires: `fire` in balance-proto3.ts (P3-06: flammability, hotspots, putting out by the fire field).

  /** Waste (GAME_DESIGN §5). Owner: P2-05. One unit ≈ one tonne; mass is whole units plus a fixed-point remainder. */
  waste: {
    /** Milli-units in one unit: generation and decomposition keep `< fixedPoint` remainders. */
    fixedPoint: 1000,
    /** Generation a month, milli-units per unit of capacity (resident or job) of an active building. */
    generationMilli: { R: 40, C: 60, I: 120 },
    /**
     * Street backlog of a building up to `freePerBuilding` units is harmless; every unit above costs health and
     * adds fire risk. Its desirability term is `desirability.curves.garbage` in balance-proto3.ts (P3-08).
     */
    street: { freePerBuilding: 4, healthPer: -1, healthMax: -20, fireRiskPer: 1, fireRiskMax: 20 },
    landfill: {
      // Zoning price and upkeep per tile: `money.landfill` (balance-proto3.ts, P3-01).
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
  },
} as const;
