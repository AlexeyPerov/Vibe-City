// Numbers of proto-3 (specs/proto-3): SimCity 4 Deluxe mechanics and numbers, own content. Spread into
// BALANCE after PROTO2_BALANCE (balance.ts), so a key here overrides the proto-2 one of the same name;
// keys proto-2 had and proto-3 drops are deleted from balance-proto2.ts, not left dead.
//
// Source rule (DECISIONS proto-3 P3-D06): every number carries a comment with its source —
//   `BALANCE §N L` — specs/reference-sc-4/SC4-BALANCE.md section N with its label (P official guide,
//                   E game files, E? editor default, F fan source, D derived), `X…` for a contradiction
//                   resolved in DECISIONS P3-D07, `research NN` for a row only in the research files;
//   `AP-NN`       — an approximation of the DECISIONS registry (SC4 gives no number, or one we cannot use);
//   `bridge`      — a proto-2 rule value kept until the task named next to it rewrites that system
//                   (DECISIONS P3-D09; the section `bridge` below, nothing else may be one).
// A number without one of these is a review defect. The SC4 name of a building lives only in the comment,
// as the key to its numbers (P3-D05); ids and UI texts are our own.
//
// Sections by owner task: P3-00 — the catalog of placeable kinds, the bounds of the v3 state and the
// bridge. Later tasks add their own sections here (P3-01 money, P3-02 funding and strikes, P3-03 loans and
// taxes, P3-04 ordinances, P3-05–P3-10 their systems: P3-09 `sanitation`, P3-10 `consumption` and `blackout`) and delete the bridge entries they replace.

/** SC4 air pollution of a building: strength on its footprint and radius in tiles (BALANCE §17). */
export interface AirSource {
  readonly strength: number;
  readonly radius: number;
}

/** SC4 park effect on R (`Park Effect`) or C (`Landmark Effect`): strength and radius in tiles (BALANCE §24). */
export interface ParkEffect {
  readonly strength: number;
  readonly radius: number;
}

/**
 * One kind of the proto-3 catalog (GAME_DESIGN §2) in SC4 units: footprint `w × h` (SC4 1 : 1, the long
 * side along X), price and full monthly upkeep at 100 %, demolition price, the part of upkeep that pays
 * buses or ambulances, flammability 0–255, power (MWh) and water (m³) a month it consumes.
 */
export interface KindNumbers {
  readonly w: number;
  readonly h: number;
  readonly cost: number;
  readonly upkeep: number;
  readonly demolish: number;
  readonly flammability: number;
  readonly power: number;
  readonly water: number;
}

/** Police and fire: coverage strength at the centre and at the edge of the radius (tiles). */
export interface CoverageNumbers extends KindNumbers {
  readonly strength: number;
  readonly strengthEdge: number;
  readonly radius: number;
}

/** Schools and health: places (pupils, patients), radius (tiles) and the upkeep of buses or ambulances. */
export interface PlacesNumbers extends KindNumbers {
  readonly places: number;
  readonly radius: number;
  readonly fleetUpkeep: number;
}

export interface ParkNumbers extends KindNumbers {
  readonly res: ParkEffect;
  readonly com: ParkEffect;
  readonly air: AirSource;
}

/** A station: output a month at 100 % (MWh or m³) and its air pollution. */
export interface StationNumbers extends KindNumbers {
  readonly output: number;
  readonly air: AirSource;
}

const NO_AIR: AirSource = { strength: 0, radius: 0 };
const NO_PARK: ParkEffect = { strength: 0, radius: 0 };

export const PROTO3_BALANCE = {
  // ------------------------------------------------------------------ P3-00: catalog (GAME_DESIGN §2)

  /**
   * Placeable kinds by role. Demolition prices are SC4 `Bulldoze Cost`; power and water use are the
   * SC4 `Electricity / Water` of the building (research 04–06, E01 p. 217–221, D01 p. 217–221).
   */
  catalog: {
    police: {
      // SC4 Police Kiosk (RH): 1×1, §80 / §40, strength 100 → 0, radius 12 (192 m) — BALANCE §18 P/E;
      // demolition AP-19; power and water AP-20; flammability 36 (police, PIM-X template E?, research 05) — AP-10.
      police_post: { w: 1, h: 1, cost: 80, upkeep: 40, demolish: 6, strength: 100, strengthEdge: 0, radius: 12, flammability: 36, power: 1, water: 1 },
      // SC4 Small Police Station: 3×2, §250 / §125, demolition §20, strength 200 → 0, radius 24 (384 m),
      // 2 MWh / 2 m³ — BALANCE §18 P/E, research 05; flammability 36 (PIM-X, research 05 E?) — AP-10.
      police_station: { w: 3, h: 2, cost: 250, upkeep: 125, demolish: 20, strength: 200, strengthEdge: 0, radius: 24, flammability: 36, power: 2, water: 2 },
      // SC4 Large Police Station: 3×3, §800 / §250, demolition §50, strength 300 → 0, radius 37 (585 m, X47),
      // 3 MWh / 5 m³ — BALANCE §18 P/E, research 05; flammability 36 (PIM-X, research 05 E?) — AP-10.
      police_headquarters: { w: 3, h: 3, cost: 800, upkeep: 250, demolish: 50, strength: 300, strengthEdge: 0, radius: 37, flammability: 36, power: 3, water: 5 },
    },
    fire: {
      // SC4 Small Fire Station: 1×2, §250 / §125, demolition §20, strength 200 → 50, radius 24,
      // 2 MWh / 5 m³ — BALANCE §19 P, research 05; flammability 32 (PIM-X, research 05 E?; the RH Landing
      // Strip has 32 by P) — AP-10.
      fire_station: { w: 1, h: 2, cost: 250, upkeep: 125, demolish: 20, strength: 200, strengthEdge: 50, radius: 24, flammability: 32, power: 2, water: 5 },
      // SC4 Large Fire Station: 3×2, §800 / §250 (X43), demolition §50, strength 200 → 50, radius 37,
      // 3 MWh / 10 m³ — BALANCE §19 P, research 05; flammability 32 (PIM-X, research 05 E?) — AP-10.
      fire_headquarters: { w: 3, h: 2, cost: 800, upkeep: 250, demolish: 50, strength: 200, strengthEdge: 50, radius: 37, flammability: 32, power: 3, water: 10 },
    },
    education: {
      // SC4 Elementary School: 2×2 (AP-13), §300 / §400 of which §100 buses (F04 E?/D), demolition §30,
      // 500 pupils, radius 24 (384 m), 2 MWh / 5 m³ — BALANCE §22 P, research 06; flammability 32 (schools,
      // PIM-X, research 05 E?) — AP-10.
      primary_school: { w: 2, h: 2, cost: 300, upkeep: 400, fleetUpkeep: 100, demolish: 30, places: 500, radius: 24, flammability: 32, power: 2, water: 5 },
      // SC4 High School: 4×4 (AP-13), §1 050 / §750 of which §100 buses (F04 E?/D), demolition §90,
      // 750 pupils (X50), radius 32 (512 m), 5 MWh / 15 m³ — BALANCE §22 P/D, research 06; flammability 32
      // (PIM-X, research 05 E?) — AP-10.
      secondary_school: { w: 4, h: 4, cost: 1050, upkeep: 750, fleetUpkeep: 100, demolish: 90, places: 750, radius: 32, flammability: 32, power: 5, water: 15 },
    },
    health: {
      // SC4 Medical Clinic: 2×2 (AP-13), §400 / §400 of which §100 ambulances (F04 E?/D), demolition §40,
      // 500 patients, radius 24 (384 m), 4 MWh / 10 m³ — BALANCE §23 P, research 06; flammability 36
      // (hospital, PIM-X, research 05 E?) — AP-10.
      clinic: { w: 2, h: 2, cost: 400, upkeep: 400, fleetUpkeep: 100, demolish: 40, places: 500, radius: 24, flammability: 36, power: 4, water: 10 },
      // SC4 Large Medical Center: 3×3 (AP-13), §1 100 / §1 200 (ambulances §100: AP-21), demolition §100,
      // 3 000 patients, radius 37 (X52), 63 MWh / 175 m³ — BALANCE §23 P, research 06; flammability 36
      // (PIM-X, research 05 E?) — AP-10.
      medical_center: { w: 3, h: 3, cost: 1100, upkeep: 1200, fleetUpkeep: 100, demolish: 100, places: 3000, radius: 37, flammability: 36, power: 63, water: 175 },
    },
    parks: {
      // SC4 parks: size, price / upkeep, demolition, Com and Res (strength / radius), air (− cleans),
      // power / water — BALANCE §24 P, research 06 (F01 p. 277–282, 217–221); flammability AP-10.
      // Open Grass Area.
      lawn: { w: 1, h: 1, cost: 40, upkeep: 5, demolish: 10, res: { strength: 30, radius: 15 }, com: { strength: 20, radius: 10 }, air: { strength: -2, radius: 2 }, flammability: 10, power: 0, water: 5 },
      // Small Park Green.
      park: { w: 1, h: 1, cost: 40, upkeep: 5, demolish: 10, res: { strength: 50, radius: 15 }, com: { strength: 30, radius: 15 }, air: { strength: -2, radius: 3 }, flammability: 10, power: 0, water: 5 },
      // Playground.
      playground: { w: 1, h: 1, cost: 90, upkeep: 10, demolish: 10, res: { strength: 60, radius: 15 }, com: NO_PARK, air: { strength: -1, radius: 2 }, flammability: 10, power: 0, water: 1 },
      // Small Plaza.
      square: { w: 1, h: 1, cost: 90, upkeep: 10, demolish: 10, res: { strength: 25, radius: 15 }, com: { strength: 50, radius: 15 }, air: NO_AIR, flammability: 10, power: 0, water: 0 },
      // Medium Park Green.
      green: { w: 2, h: 2, cost: 160, upkeep: 15, demolish: 20, res: { strength: 60, radius: 30 }, com: { strength: 20, radius: 15 }, air: { strength: -7, radius: 4 }, flammability: 10, power: 0, water: 10 },
      // Medium Plaza (power and water «?»: AP-20).
      plaza: { w: 2, h: 2, cost: 210, upkeep: 25, demolish: 20, res: { strength: 25, radius: 25 }, com: { strength: 60, radius: 15 }, air: NO_AIR, flammability: 10, power: 0, water: 0 },
      // Large Park Green.
      large_park: { w: 3, h: 3, cost: 320, upkeep: 25, demolish: 30, res: { strength: 75, radius: 45 }, com: { strength: 30, radius: 15 }, air: { strength: -15, radius: 6 }, flammability: 10, power: 0, water: 15 },
      // Large Plaza.
      large_plaza: { w: 3, h: 3, cost: 400, upkeep: 35, demolish: 40, res: { strength: 35, radius: 30 }, com: { strength: 80, radius: 15 }, air: NO_AIR, flammability: 10, power: 0, water: 0 },
    },
    power: {
      // SC4 power plants: size, price / upkeep, demolition, output MWh a month, air (strength / radius),
      // water m³ — BALANCE §14 P, research 04 (D01 p. 16, 208, 217–221). Flammability: wind, coal and oil
      // E (D03), gas AP-10.
      // Wind Power Plant.
      wind_turbine: { w: 2, h: 1, cost: 500, upkeep: 50, demolish: 20, output: 200, air: NO_AIR, flammability: 10, power: 0, water: 0 },
      // Natural Gas Power Plant.
      gas_plant: { w: 4, h: 4, cost: 9000, upkeep: 400, demolish: 410, output: 3000, air: { strength: 60, radius: 12 }, flammability: 100, power: 0, water: 20 },
      // Coal Power Plant.
      coal_plant: { w: 4, h: 4, cost: 10000, upkeep: 250, demolish: 450, output: 6000, air: { strength: 200, radius: 16 }, flammability: 100, power: 0, water: 50 },
      // Oil Power Plant.
      oil_plant: { w: 4, h: 4, cost: 17000, upkeep: 600, demolish: 770, output: 7000, air: { strength: 150, radius: 14 }, flammability: 100, power: 0, water: 25 },
    },
    water: {
      // SC4 Water Tower and Water Pump: size, price / upkeep, demolition, output m³ a month, power MWh,
      // air — BALANCE §15 P, research 04 (D01 p. 17, 213–214, 221). Flammability: tower E (D03), pump AP-10.
      water_tower: { w: 1, h: 1, cost: 150, upkeep: 50, demolish: 10, output: 2400, air: NO_AIR, flammability: 45, power: 1, water: 0 },
      water_pump: { w: 1, h: 1, cost: 1400, upkeep: 350, demolish: 100, output: 20000, air: { strength: 1, radius: 1 }, flammability: 45, power: 3, water: 0 },
    },
    waste: {
      // SC4 Recycling Center: 3×2, §5 000 / §350, demolition §450, air 4 / 3, 9 MWh / 150 m³ — BALANCE §16 P,
      // research 04; its effect (−20 % of the city's waste on up to 25 000 residents, X32) is `sanitation.recycling`.
      // Flammability AP-10.
      recycling_center: { w: 3, h: 2, cost: 5000, upkeep: 350, demolish: 450, output: 0, air: { strength: 4, radius: 3 }, flammability: 40, power: 9, water: 150 },
      // SC4 Waste to Energy Plant: 4×4, §25 000 / §1 000, demolition §2 250, up to 5 000 MWh a month from
      // burnt waste (AP-16, `sanitation.burning`), air 250 / 20, 1 000 m³ — BALANCE §14, §16 P, research 04.
      // Flammability AP-10.
      waste_to_energy: { w: 4, h: 4, cost: 25000, upkeep: 1000, demolish: 2250, output: 5000, air: { strength: 250, radius: 20 }, flammability: 100, power: 0, water: 1000 },
    },
  } satisfies {
    police: Record<string, CoverageNumbers>;
    fire: Record<string, CoverageNumbers>;
    education: Record<string, PlacesNumbers>;
    health: Record<string, PlacesNumbers>;
    parks: Record<string, ParkNumbers>;
    power: Record<string, StationNumbers>;
    water: Record<string, StationNumbers>;
    waste: Record<string, StationNumbers>;
  },

  // ------------------------------------------------------------------ P3-01: money (GAME_DESIGN §1)

  /**
   * Prices of zoning, roads and landfill and the demolition of what SC4 prices by tile, not by kind.
   * Whole dollars are charged; a fractional monthly rate (the road's 0.10 a tile) joins its budget line
   * unrounded and the line is rounded once at the month close (DECISIONS P3-D04, `finance.ts`). The start
   * of 100 000 is `economy.startingFunds` (balance.ts); catalog kinds carry their own price, upkeep and
   * demolition (`catalog` above).
   */
  money: {
    /**
     * Zoning R, C or I: price per tile that really changes zone or density, by the target density; a repeat
     * is free, nothing is refunded (`zoneChangeCost`) — BALANCE §10 P (10 / 20 / 50 § a flat tile; C high
     * 50 like R and I: X70).
     */
    zoneCost: { low: 10, medium: 20, high: 50 },
    /** Removing a zone, per tile — BALANCE §10 P. */
    dezone: 1,
    /**
     * Road: price per tile and upkeep per tile a month — BALANCE §4 P, §25 P. The highway is generated with
     * the map and costs no upkeep (GAME_DESIGN §1).
     */
    road: { cost: 10, upkeep: 0.1 },
    /**
     * Landfill: zoning price per tile and its upkeep per tile a month whatever it holds — BALANCE §16 P,
     * X37 (10 a tile, always). The rest of the landfill rules: P3-09.
     */
    landfill: { zoneCost: 50, upkeepPerTile: 10 },
    /**
     * Demolition SC4 does not price (roads, trees, R/C/I lots): the proto-2 prices — AP-14. Road and tree
     * per tile; a zone building `buildingPerLevelTile × stage × tiles` (a 2×2 stage 3: 120), an abandoned
     * one `abandonedPerTile × tiles`. Catalog kinds: their SC4 `demolish`.
     */
    demolish: { road: 5, tree: 5, buildingPerLevelTile: 10, abandonedPerTile: 5 },
  },

  // ------------------------------------------------------------------ P3-02: funding and strikes (GAME_DESIGN §3)

  /**
   * Department funding (`economy.funding`, `setFunding`): whole percent 0–120 in steps of 5, parks only to
   * 100 — BALANCE §5 P (the step: proto-2's 5, SC4 gives none). 100 by default. Expense is
   * `upkeep · f / 100` with no base share (BALANCE §5 D; the proto-2 `baseShare` is gone, GAME_DESIGN §3).
   */
  funding: { min: 0, max: 120, step: 5, default: 100, maxOf: { parks: 100 } },
  /** Funding of one building (`Building.funding`, `fleetFunding`): 0–120 % in steps of 5 — BALANCE §5 P. */
  buildingFunding: { min: 0, max: 120, step: 5, default: 100 },
  /**
   * What funding does (`fundingEffect`, AP-17): below 100 % the factor is `f / 100`; above it
   * `1 + bonus · (1 − (1 − t)^power)` with `t = (f − 100) / 20`, so it rises fast after 100 and flattens
   * towards `1 + bonus` at 120. Police and fire strength and radius +10 % at 120 (BALANCE §5 P), +7.5 % at
   * 110; places of schools and health the same +10 % reached almost at once (+9.4 % at 110, "above 110 %
   * hardly anything", BALANCE §5 P); the radius of buses and ambulances like police; stations give no more
   * than their output (SC4 funds wear above 100 %, not output — BALANCE §5 P; wear is proto-4).
   */
  fundingCurves: {
    coverage: { bonus: 0.1, power: 2 },
    places: { bonus: 0.1, power: 4 },
    fleet: { bonus: 0.1, power: 2 },
    output: { bonus: 0, power: 1 },
  },
  /**
   * Strikes of police, fire, schools and health (`core/sim/strikes.ts`, GAME_DESIGN §3). A striking
   * department works at `efficiency` (20 %, X15/X49/X57 — the guide) for at most `months` (18, X15); it ends
   * when the mean funding of its buildings is back to `endFunding` (90 %, X15 "≥ 90 % of the needed") or,
   * for schools and health, the places grade to `endGrade` of 5 (BALANCE §5 P). Chance a month (AP-04):
   * `chance · shortfall^power`, the shortfall `(100 − mean funding) / 100` below 100 % (police, fire) or
   * `(5 − grade) / 5` below 5 of 5 (schools, health): 10 % a month at 50 % funding, 1.6 % at 80 %, 0.1 % at 95 %.
   */
  strikes: { efficiency: 0.2, months: 18, endFunding: 90, endGrade: 4, chance: 0.4, power: 2 },

  // ------------------------------------------------------------------ P3-03: loans and taxes (GAME_DESIGN §4, §5)

  /**
   * Loans (`economy.loans`, `takeLoan { amount }`) — BALANCE §6 P: an amount in whole steps of 5 000 from
   * 5 000 to 200 000; at most 10 loans at once and 2 000 000 owed in all (outstanding principal of every
   * loan with the new one); 8.5 % a year, fixed (850 bp; r = 0.085 / 12 a month); 120 months; the annuity
   * payment `⌊P · r / (1 − (1 + r)^−120)⌋` (X18), the last one takes the rest. Allowed with negative funds.
   */
  loans: { maxCount: 10, step: 5000, min: 5000, max: 200000, maxDebt: 2000000, termMonths: 120, annualRateBp: 850 },

  /**
   * Taxes R/C/I (`economy.taxRates`, `setTaxRate`): whole percent 0–20 (BALANCE §9 F; the step 1 — AP-18,
   * SC4 likely 0.1), 9 by default and neutral (BALANCE §9 P: 9.0 % below 150 000 residents, which proto-3
   * cities do not reach).
   */
  taxes: {
    min: 0,
    max: 20,
    step: 1,
    default: 9,
    neutral: 9,
    /** Demand reads the highest rate of the last 90 days (`economy.taxPeak`) — BALANCE §9 P; income the rate now. */
    memoryDays: 90,
    /**
     * Effect on demand as a share of the zone's balance term (`taxDemandFactor`, BALANCE §9 P limits, shape
     * AP-03): below neutral linear up to `+low` at 0 % (+35 %); above it `−high · ((t − neutral) / (max −
     * neutral))^power` down to −350 % at 20 % (10 % → −2.9 %, 12 % → −26 %, 15 % → −104 %). The term is
     * `factor · |balance|`, so a high rate deepens a negative balance too.
     */
    demand: { low: 0.35, high: 3.5, power: 2 },
    /**
     * Income a month per resident (R) or filled job (C, I) of a stage-1 building at a 100 % rate — AP-01
     * (SC4: rate × building value × occupancy, scale unknown). P3-15 tuned it to PLAN §6: 5 / 6 / 5 gives the
     * reasonable city of seeds 1–5 an operating surplus of 16–21 % of taxes in years 8–12 (the P3-03 placeholder
     * 7 / 8.5 / 7 gave ~44 %), keeping P3-03's ratio of the zones. Larger buildings pay less per head — AP-02
     * (BALANCE §9 P, no numbers): `stageFactor` of the stage, a merged 2×2 least (P3-15 kept P3-03's shape).
     */
    incomePerUnit: { R: 5, C: 6, I: 5 },
    stageFactor: { 1: 1, 2: 0.9, 3: 0.8, big: 0.7 },
  },

  // ------------------------------------------------------------------ P3-04: ordinances (GAME_DESIGN §6)

  /**
   * The 15 ordinances of proto-3 (`economy.ordinances`, `core/sim/ordinances.ts`; the five SC4 ones of later
   * stages are out, P3-D08). Prices and effects are the SC4 game files (`research 02` «Таблица указов», E —
   * B04; BALANCE §7 E; where the guide differs, the files win: X10, X12, P3-D07). Per ordinance:
   * `enact` / `repeal` — one-off prices in §; the monthly price `constant + rate × base`, the base is the
   * city's residents or the month's exact expense of a group of buildings (§1 of funding: `health` — clinics
   * and medical centres, `parks`, `recycling` — recycling centres); `income` — money it brings a month
   * (only gambling, +100: BALANCE §7 P + E); `effects` — multipliers by effect (`ordinanceFactor`); the
   * demand ones (`demandI`, `demandC`) are the files' raw values applied once a month — AP-09 (X11);
   * `requires` — buildings the city must have to enact it (BALANCE §7 E: four need one). Gambling also
   * opens a casino in SC4 — not in proto-3.
   */
  ordinances: {
    // Clean Air Act: 20 / 10, 20 + 0.005 a resident; air ×0.90, demand ID ×0.9967 (our one I) — research 02 E, X11.
    clean_air: { enact: 20, repeal: 10, constant: 20, rate: 0.005, base: 'residents', income: 0, effects: { airPollution: 0.9, demandI: 0.9967 }, requires: [] },
    // Community CPR Training: 10 / 10, 50 + 0.005 a resident; HQ 110 % (our health target, AP-15) — research 02 E.
    cpr_training: { enact: 10, repeal: 10, constant: 50, rate: 0.005, base: 'residents', income: 0, effects: { healthTarget: 1.1 }, requires: [] },
    // Youth Curfew Act: 10 / 10, 40 + 0.002 a resident; crime ×0.95 — research 02 E.
    curfew: { enact: 10, repeal: 10, constant: 40, rate: 0.002, base: 'residents', income: 0, effects: { crime: 0.95 }, requires: [] },
    // Car Smogging: 20 / 10, 20 + 0.005 a resident (X10: the files, not the guide's 0.05); air ×0.90 — research 02 E.
    emission_checks: { enact: 20, repeal: 10, constant: 20, rate: 0.005, base: 'residents', income: 0, effects: { airPollution: 0.9 }, requires: [] },
    // Free Clinic Program: 10 / 10, 50 + 0.005 per § of clinic funding; HQ 110 % — research 02 E.
    free_clinics: { enact: 10, repeal: 10, constant: 50, rate: 0.005, base: 'health', income: 0, effects: { healthTarget: 1.1 }, requires: [] },
    // Legalize Gambling: 0 / 20, no monthly price; income +100 a month, crime ×1.20 — research 02 E, BALANCE §7 P + E.
    gambling: { enact: 0, repeal: 20, constant: 0, rate: 0, base: 'residents', income: 100, effects: { crime: 1.2 }, requires: [] },
    // Landfill Gas Recovery: 20 / 10, 20 + 0.001 a resident (X12: the files, not 50 a landfill tile); air of
    // landfills ×0.97; needs a landfill and a gas plant — research 02 E. Landfills have no air (X39): the factor
    // scales the waste plants' (GAME_DESIGN §6 «свалок и мусорных объектов», P3-D22); «the gas plant works better»
    // has no number in SC4 and is not modelled.
    landfill_gas: { enact: 20, repeal: 10, constant: 20, rate: 0.001, base: 'residents', income: 0, effects: { landfillAir: 0.97 }, requires: ['landfill', 'gas_plant'] },
    // Neighborhood Watch: 10 / 10, 10 + 0.001 a resident (20 at 10 000: BALANCE §7 D); crime ×0.95; needs police — research 02 E.
    neighborhood_watch: { enact: 10, repeal: 10, constant: 10, rate: 0.001, base: 'residents', income: 0, effects: { crime: 0.95 }, requires: ['police'] },
    // Paper Waste Reduction: 20 / 10, 20 + 0.005 a resident; garbage ×0.90, demand Co§§ ×0.9967 (our C) — research 02 E, X11.
    paper_reduction: { enact: 20, repeal: 10, constant: 20, rate: 0.005, base: 'residents', income: 0, effects: { garbage: 0.9, demandC: 0.9967 }, requires: [] },
    // Power Conservation Act: 20 / 10, 0.005 a resident; power ×0.90, demand ID ×0.995 — research 02 E, X11.
    power_saving: { enact: 20, repeal: 10, constant: 0, rate: 0.005, base: 'residents', income: 0, effects: { power: 0.9, demandI: 0.995 }, requires: [] },
    // Smoke Detector Program: 10 / 10, 0.001 a resident; flammability ×0.95 — research 02 E.
    smoke_detectors: { enact: 10, repeal: 10, constant: 0, rate: 0.001, base: 'residents', income: 0, effects: { flammability: 0.95 }, requires: [] },
    // Tire Recycling: 20 / 10, 20 + 0.001 a resident; garbage ×0.97 — research 02 E.
    tire_recycling: { enact: 20, repeal: 10, constant: 20, rate: 0.001, base: 'residents', income: 0, effects: { garbage: 0.97 }, requires: [] },
    // Trash Presort Requirement: 20 / 10, 20 + 0.003 per § of recycling funding (X12: the files); garbage
    // ×0.97; needs a recycling centre — research 02 E.
    trash_presort: { enact: 20, repeal: 10, constant: 20, rate: 0.003, base: 'recycling', income: 0, effects: { garbage: 0.97 }, requires: ['recycling_center'] },
    // Water Conservation: 10 / 10, 50 + 0.005 a resident; water ×0.90, demand ID ×0.995 — research 02 E, X11.
    water_saving: { enact: 10, repeal: 10, constant: 50, rate: 0.005, base: 'residents', income: 0, effects: { water: 0.9, demandI: 0.995 }, requires: [] },
    // Junior Sports: 20 / 10, 100 + 0.005 per § of park funding; crime ×0.95; needs a park — research 02 E.
    youth_sports: { enact: 20, repeal: 10, constant: 100, rate: 0.005, base: 'parks', income: 0, effects: { crime: 0.95 }, requires: ['park'] },
  },

  // ------------------------------------------------------------------ P3-05: coverage field, police and crime (GAME_DESIGN §10)

  /**
   * The coverage field of police and fire (`core/sim/coverage-field.ts`): a station gives its catalog
   * `strength` at the centre of its footprint, falling linearly to `strengthEdge` at its `radius` (Euclidean,
   * tile centres) and nothing beyond; the fields of stations add up (BALANCE §18 P, §21 P). Funding and a
   * strike scale strength, edge and radius alike (`fundingCurves.coverage`, `strikes.efficiency`, AP-17).
   * A station without a road connected to the highway within the access radius works at `noRoad` of its
   * strength and radius: police 1 — it needs no road (BALANCE §21 P: police works without power; research
   * 05: the guide names the −20 % for fire only, police "does not dispatch"), fire 0.8 (BALANCE §19 P;
   * read from P3-06 on).
   */
  coverage: { noRoad: { police: 1, fire: 0.8 } },

  /**
   * Crime (`core/sim/social.ts`, GAME_DESIGN §10). Homes breed it, shops and factories only suffer it
   * (BALANCE §20 P). A home's index 0–100 is its criminality — the percent of its residents that are
   * criminals — on the scale `fullScale` % = 100:
   * - `criminality`: the SC4 middle-class curve (one class until proto-5) over our education 0–100 read as EQ
   *   0–200: 15 % at 0 (BALANCE §20 F, R§§ at EQ 0), 11 % at 50 (§20 P, R§§ at EQ 100), 0 at 100 (§20 F, no
   *   criminals at EQ 200); linear between the points — AP-06;
   * - `unemployment`: up to +`points` percentage points (BALANCE §20 P: +10), linear in the city's jobless
   *   share up to `full` (20 %) — AP-06;
   * - `fullScale`: index 100 is 25 % criminality, the most a home reaches without ordinances (15 + 10) — AP-06;
   * - ordinances multiply it (`ordinanceFactor(state, 'crime')`: 0.95 each against crime, 1.20 gambling —
   *   BALANCE §20 P + E); the result is not capped before the police;
   * - `district`: a shop or factory carries the mean index of the homes within `district` tiles of its
   *   footprint (Chebyshev), weighted by residents; 0 without homes there — AP-06;
   * - `suppression`: the police strength `s` on a building's footprint (the mean of its tiles) prevents
   *   `max · min(1, s / full)` of it — at most 50 % (BALANCE §18 P), linear up to full at strength 100 — AP-05.
   */
  crime: {
    criminality: { education: [0, 50, 100], percent: [15, 11, 0] },
    unemployment: { points: 10, full: 0.2 },
    fullScale: 25,
    district: 3,
    suppression: { max: 0.5, full: 100 },
  },

  // ------------------------------------------------------------------ P3-06: fire (GAME_DESIGN §11)

  /**
   * Fires (`core/sim/fires.ts`). Every finished building has a flammability 0–255 (BALANCE §19 P + E):
   * - `flammability`: R/C/I by zone and stage — AP-10: SC4 growables § / §§ / §§§ are 45 / 40 / 35 (BALANCE
   *   §19 F/E, research 05 E06, E03); without wealth classes (proto-5) our stages stand for them, stage 1 the
   *   cheapest, stage 3 and the merged 2×2 the richest. Industry: dirty ID 80 at stage 1, manufacturing IM 70
   *   above (BALANCE §19 E?). Civic and utility kinds carry theirs in `catalog`;
   * - `noWater`: a building without water burns 25 % likelier (BALANCE §19 P) — applied to its flammability,
   *   as the game files name it (`Flammability multiplier, no water`, research 05 E), so the chance (∝
   *   flammability) is × 1.25 and a stage-1 house without water (45 × 1.25 = 56) crosses the hotspot threshold;
   * - `abandoned`: an abandoned building × 1.5 (BALANCE §19 P); together with no water × 1.875;
   * - `wastePerPoint`: the street backlog's fire term of proto-2 (`waste.street.fireRiskPer`, up to 20 points
   *   of the 0–100 fire risk) in flammability points: 255 / 100 per point — a unit change, not a new rule;
   * - Smoke Detectors × 0.95 (`ordinanceFactor(state, 'flammability')`, BALANCE §7 E); the result is capped at 255.
   * Hotspots (BALANCE §19 P, RH values): a disc of `hotspot.radius` (8) tiles around a tile holding at least
   * `hotspot.tiles[0]` (40) tiles of flammability ≥ `hotspot.threshold` (54); its fire chance a month is
   * `hotspot.chance` at 40 / 50 / 70 / 100 such tiles — 7 / 15 / 20 / 25 % (RH) — linear between the points
   * (45 tiles: 11 %, 60: 17.5 %, 85: 22.5 %), 25 % from 100 up, 0 below 40 — AP-10. Discs are chosen greedily
   * by count, their centres more than two radii apart, so no tile belongs to two hotspots — AP-10.
   * A random fire (AP-10; SC4 «5 % a month», on what unknown): every active R/C/I building catches fire with
   * `random.chance` a month per `random.per` points of flammability (0.06 % at 100; a stage-1 house 0.027 %,
   * a dirty factory 0.048 %). Only active R/C/I burn (as proto-2: a burned civic building has no state until
   * spreading and dispatch, proto-7); every finished building counts for hotspots. At most `maxPerMonth`
   * fires a month (GAME_DESIGN §11, for readable notifications).
   * Putting out (AP-10; SC4 «small fires in the radius go out by themselves», BALANCE §19 P): a fire in a
   * building with fire strength `s` on its footprint goes out without damage with chance
   * `extinguish.max · min(1, s / extinguish.full)` — none beyond every station's radius (the building burns
   * out), half at the edge of a station at 100 % (50), 95 % from strength 100 (half the radius of a small
   * station) — the rest are fires too big for the station (BALANCE §19 P «стадия больше, чем станция может
   * потушить»). `covered`: a building at strength ≥ 50 — the edge of a station at 100 % — is in fire cover
   * (the coverage figure, PLAN §6 «сила ≥ 50 над ≥ 80 % зданий»).
   */
  fire: {
    flammability: {
      R: { 1: 45, 2: 40, 3: 35, big: 35 },
      C: { 1: 45, 2: 40, 3: 35, big: 35 },
      I: { 1: 80, 2: 70, 3: 70, big: 70 },
    },
    max: 255,
    noWater: 1.25,
    abandoned: 1.5,
    wastePerPoint: 255 / 100,
    hotspot: { threshold: 54, radius: 8, tiles: [40, 50, 70, 100], chance: [0.07, 0.15, 0.2, 0.25] },
    random: { chance: 0.0006, per: 100 },
    extinguish: { max: 0.95, full: 100 },
    covered: 50,
    maxPerMonth: 3,
  },

  // ------------------------------------------------------------------ P3-07: schools and health (GAME_DESIGN §12)

  /**
   * Places of schools and health (`core/sim/services.ts`, `service-allocation.ts`). The two schools are one
   * service (education) with one need, the clinic and the medical centre another (health) — BALANCE §23 P
   * (RH: one type, they do not add up); places are the catalog's pupils and patients, SC4 1 : 1.
   * - `demand`: pupils and patients a month per resident of an active home (shops and factories need none),
   *   rounded per building — AP-22 (SC4 counts pupils by age and does not say who a patient is): pupils
   *   0.18 a resident (the proto-2 share: a primary school's 500 pupils ≈ 2 800 residents), patients 1 in 8
   *   (a clinic's 500 patients ≈ 4 000 residents — the proto-2 hospital and the P3-00 bridge; a medical
   *   centre's 3 000 ≈ 24 000);
   * - `target`: the education and health a home tends to at coverage 0 and 1 (linear between), on the
   *   proto-2 scale 0–100 — AP-15 (SC4 boosts EQ 24 and HQ 11.52 on 0–200 against a decay of 0.2 a month,
   *   BALANCE §22–§23 P, with no unit we can carry). The health ordinances multiply the health target
   *   (`ordinanceFactor(state, 'healthTarget')`, ×1.10 each — BALANCE §7 E) before the pollution and street
   *   waste terms (`social.target.health`, proto-2 until P3-08) take their share.
   */
  places: {
    demand: {
      education: { R: 0.18, C: 0, I: 0 },
      health: { R: 0.125, C: 0, I: 0 },
    },
    target: {
      education: { unserved: 25, served: 85 },
      health: { unserved: 45, served: 85 },
    },
  },

  // ------------------------------------------------------------------ P3-08: growth, desirability, air, parks (GAME_DESIGN §7–§9)

  /**
   * What R/C/I need to appear, keep their stage and grow (`core/sim/growth-rules.ts`, GAME_DESIGN §7):
   * - `requiresFromStage`: power from stage 1 — no building at all without it (BALANCE §10 P: «без
   *   электричества застройки нет ни на одной стадии»), water from stage 2 — the medium-density band of the
   *   middle class (BALANCE §10 P, X38: one threshold until the wealth classes of proto-5); a merged 2×2 needs both;
   * - `troubleMonths`: months in a row without what its stage needs before a building drops a stage (stage 1
   *   and a 2×2: is abandoned) — 6 without power or water, 2 without a road (BALANCE §10 P); the counter is one
   *   (`Building.troubleMonths`), the limit is that of the cause now;
   * - `minDesirability`: an empty lot gets a building only at desirability ≥ 50 (BALANCE §10, §13 P, X25).
   */
  zoneGrowth: { requiresFromStage: { power: 1, water: 2 }, troubleMonths: { resource: 6, road: 2 }, minDesirability: 50 },

  /**
   * Air pollution (`core/sim/air.ts`, GAME_DESIGN §8; BALANCE §17 P): a source puts its full strength on every
   * tile of its footprint and falls linearly to 0 at its radius from the footprint's edge (Euclidean between tile
   * centres: a tile next to the footprint is 1 away, the tile `radius` away gets 0); sources add up, negative ones
   * (parks, trees) clean; nothing crosses the map edge. The SC4 scale, not normalised (a coal plant 200 on its
   * footprint). Sources: the catalog's `air` of stations, the pump, recycling and the waste-to-energy plant while
   * they work, of finished parks (negative), and R/C/I by stage:
   * - `zones`: strength and radius of an active R/C/I building by stage — AP-12 from the growable exemplars
   *   (BALANCE §17, research 04 «растущие здания»: a house 1 / 3, apartments 6 / 4, a tower 6 / 6; a small shop
   *   1 / 3, a drive-in 7 / 4; IM 14 / 11 for 53 jobs, a large plant 49 / 20), scaled to the residents and jobs
   *   of our stages (`buildings.capacity`: 8 / 20 / 45 / 220 homes, 6 / 14 / 26 / 120 factory jobs): strength
   *   about 0.3 a job, radius about 1.5 √jobs for industry (2 / 4, 4 / 6, 8 / 8, 35 / 16);
   * - `trees`: −2 a tree tile within `radius` (Chebyshev) of a tile, at most −7 a tile (BALANCE §17 P: −2 a
   *   sapling, up to −7 a group) — radius 1 AP-12;
   * - `layerMax`: what the pollution layer (map, health, inspector) keeps of the sum, 0..255 — AP-12: SC4 names no
   *   maximum of a tile (BALANCE §17 ?), our layer is a byte; below 0 (clean air) it shows 0;
   * - `healthPer`: health target points per point of the layer on a home's tile — AP-12 (SC4 subtracts the
   *   pollution of the tile from HQ with an unknown factor, BALANCE §17 P/?): −0.1, so a home on a coal plant's
   *   footprint (200) loses 20 (proto-2: −0.25 on its 0–100 scale, its plant 90 → −22.5).
   * The ordinances multiply the positive sources: `airPollution` every one (Clean Air, Emission Checks ×0.90),
   * `landfillAir` the landfill tiles (BALANCE §7 E).
   */
  air: {
    zones: {
      R: { strength: { 1: 1, 2: 2, 3: 3, big: 6 }, radius: { 1: 3, 2: 3, 3: 4, big: 5 } },
      C: { strength: { 1: 1, 2: 2, 3: 3, big: 7 }, radius: { 1: 3, 2: 3, 3: 4, big: 5 } },
      I: { strength: { 1: 2, 2: 4, 3: 8, big: 35 }, radius: { 1: 4, 2: 6, 3: 8, big: 16 } },
    },
    trees: { per: -2, max: -7, radius: 1 },
    layerMax: 255,
    healthPer: -0.1,
  },

  /**
   * Desirability of R, C and I (`core/sim/fields.ts`, GAME_DESIGN §8): `base` 50 plus one term per factor, the
   * sum clamped to 0..`max` and rounded (AP-11). What a term adds at most (`plus`) and takes at most (`minus`)
   * is SC4's for the middle class of the zone (BALANCE §13 P, p. 107): R the R§§ column, C Cs§§, I IM. Its shape
   * is AP-11 (SC4 gives only the extremes and «a tolerance threshold of the type», desirability-curves.ts): the
   * term is 0 at the factor's `tolerance` and moves linearly with one slope on both sides — −minus at `bad`, +plus
   * as far on the other side (`curves`), flat beyond:
   * - `air`: the signed air of the tile (`air.ts`; trees and parks take it below 0): 0 at 20 (homes of stage 1–2
   *   breathe 10–20 of their own), −minus at 150 (four tiles from a coal plant; a home eight tiles away, 100,
   *   loses 31 against a clean one); a clean lot +8 on R, trees around it +10;
   * - `crime`: the mean crime 0–100 of the active R/C/I with a footprint tile within `district` tiles (Chebyshev,
   *   proto-2 P2-D21): 0 at 20, −minus at 80 (20 % criminals); homes without a school (52) −27 on R, with a school
   *   (13) +6, with a school and full police (6.5) +11; no such building near: 0;
   * - `garbage`: the street backlog above the harmless one (`waste.street.freePerBuilding`) at the tile itself — of
   *   the R/C/I building standing on it (every tile of its footprint) or of a street pile there, units; not a
   *   district mean (P3-09: BALANCE §16 P «по количеству мусора на клетке, а не по радиусу», GAME_DESIGN §13) —
   *   0 when clean (nothing is better than clean), −minus from 20 units;
   * - `health`, `education`: the mean of the active homes in the district, 0–100 — 0 at the neutral value of new
   *   homes (`social.neutral`: 50 and 40), −minus at 0: a school's 85 gives R +20 (the whole SC4 range), no school
   *   (25) −7.5, a clinic's 85 +5.6; none near: 0;
   * - `parks`: the Res sum on R, the Com sum on C, capped (`parks` below; I: none until proto-5's IHT);
   * - `noise` (R): next to the highway −minus; the other half (quiet streets) comes with traffic (proto-6);
   * - `customers` (C): +plus at `customers.full` residents of active homes within `customers.radius`, linear
   *   from 0; the negative half (no shoppers driving by) comes with trips (proto-6);
   * - `logistics` (I): +plus with the highway within `logistics.radius` (Chebyshev); the negative half (a long
   *   freight trip) comes with trips (proto-6).
   * Negative crime, health and education terms are scaled by `shortageRamp` — 0 up to 1 000 residents, full from
   * 5 000 (proto-2 P2-06): a town has no police or schools before it has people. The landfill nuisance (P3-09) is
   * SC4's NIMBY (`sanitation.landfill.nimby`: −100 within 32, BALANCE §13 P) added to the parks' Res / Com sum and
   * capped with it (`parks.cap`), not ramped.
   * Not in proto-3: land value (+10, proto-5), commute and freight trips (±10, ±15, proto-6), radiation (proto-4).
   */
  desirability: {
    base: 50,
    max: 100,
    district: 3,
    shortageRamp: { from: 1000, to: 5000 },
    curves: {
      air: { tolerance: 20, bad: 150 },
      crime: { tolerance: 20, bad: 80 },
      garbage: { tolerance: 0, bad: 20 },
      health: { tolerance: 50, bad: 0 },
      education: { tolerance: 40, bad: 0 },
    },
    range: {
      R: {
        air: { plus: 50, minus: 50 },
        crime: { plus: 50, minus: 50 },
        garbage: { plus: 50, minus: 50 },
        health: { plus: 8, minus: 8 },
        education: { plus: 20, minus: 20 },
        noise: 5,
        customers: 0,
        logistics: 0,
      },
      C: {
        air: { plus: 15, minus: 15 },
        crime: { plus: 50, minus: 50 },
        garbage: { plus: 50, minus: 50 },
        health: { plus: 0, minus: 0 },
        education: { plus: 0, minus: 0 },
        noise: 0,
        customers: 24,
        logistics: 0,
      },
      I: {
        air: { plus: 5, minus: 5 },
        crime: { plus: 25, minus: 25 },
        garbage: { plus: 5, minus: 5 },
        health: { plus: 0, minus: 0 },
        education: { plus: 0, minus: 0 },
        noise: 0,
        customers: 0,
        logistics: 15,
      },
    },
    customers: { radius: 6, full: 400 },
    logistics: { radius: 4 },
  },

  /**
   * Parks (`core/sim/parks.ts`, GAME_DESIGN §9; BALANCE §24 P): a working park's Res effect lifts R lots and its Com
   * effect C lots — the catalog strength on its footprint, falling linearly to 0 at its radius from the footprint's
   * edge (the rule of air) — summed over the parks and capped at `cap` (R 24: Res YIMBY of R§§; C 20: Com YIMBY of
   * Cs§§ — BALANCE §13, §24 P; I 0 until IHT, proto-5); the capped sum × parks funding / 100 («эффект
   * пропорционален funding», BALANCE §24 P). Below `neglectedBelow` % the parks look neglected (BALANCE §24 P; P3-12
   * draws it, `parksNeglected`). A finished park cleans the air with its catalog `air` whatever its road or funding.
   */
  parks: { cap: { R: 24, C: 20, I: 0 }, neglectedBelow: 60 },

  // ------------------------------------------------------------------ P3-09: waste, recycling and WTE (GAME_DESIGN §13)

  /**
   * Waste of proto-3 (`core/sim/waste.ts`, GAME_DESIGN §13; BALANCE §16). Units are our own — one ≈ a tonne of the
   * guide — with SC4's ratios: a landfill tile holds 300, a waste-to-energy plant burns 500 a month (X33, AP-07).
   * - `generationMilli`: what an active R/C/I makes a month, milli-units per resident or job by zone — AP-07 (the
   *   proto-2 rate: SC4 exemplars give «4 per building» whatever its size, BALANCE §16 E, and our stages hold 8–220
   *   people); × the `garbage` ordinances (Paper Reduction 0.90, Tire Recycling and Trash Presort 0.97 — BALANCE
   *   §7 E) × (1 − the recycling share);
   * - `landfill`: a zone of tiles in blocks of at least `minBlock` × `minBlock` (2×2, BALANCE §16 P) that takes waste
   *   with a road (no power); a tile holds `capacityPerTile` (300, §16 P, X33) and decomposes `decayPermille` of its
   *   contents a month (7 %, §16 P «~7 %»), at most `decayMaxPerTile` (15, §16 P) — SC4's «share with a ceiling»
   *   instead of proto-2's floor (P2-D30, P2-D41: gone); it takes at most `intakePerTile` a month × waste funding
   *   (linear) — AP-23 (SC4's «Garbage Transport Versus Landfill Tiles» has no values; proto-2's 50). No air or
   *   water pollution (X39). The zone is a NIMBY of R and C (`nimby`: −100 on its tiles, falling linearly to 0 at
   *   32 tiles from its edge — BALANCE §13 P), added to the parks' Res / Com sum and capped like it (`parks.cap`,
   *   AP-11);
   * - `collectionFee`: § per unit collected — taken by a landfill or burnt (BALANCE §16 P «Pickup and Delivery»);
   *   it joins the waste line exactly, the line is rounded once at the month close (P3-D04, P3-D13);
   * - `recycling`: every working centre takes `share` (20 %) off the city's generation while there are at most
   *   `residents` (25 000) residents per centre; above that the share falls in proportion; all centres together
   *   take at most `share` (BALANCE §16 P, X32). Waste funding scales the residents a centre covers, linear (AP-17);
   * - `burning`: a waste-to-energy plant burns up to `perMonth` (500, BALANCE §16 P, X33) × its funding / 100
   *   (linear, AP-17), old backlog first; the next month it gives `mwhPerUnit` MWh for every unit it burnt, at most its
   *   catalog output of 5 000 MWh — AP-16 (BALANCE §14 P: «пропорционально сожжённому», 5 000 at 500).
   */
  sanitation: {
    generationMilli: { R: 40, C: 60, I: 120 },
    landfill: { minBlock: 2, capacityPerTile: 300, decayPermille: 70, decayMaxPerTile: 15, intakePerTile: 50, nimby: { strength: -100, radius: 32 } },
    collectionFee: 0.005,
    recycling: { share: 0.2, residents: 25000 },
    burning: { perMonth: 500, mwhPerUnit: 10 },
  },

  // ------------------------------------------------------------------ P3-10: power, water and rolling blackouts (GAME_DESIGN §14)

  /**
   * What an active R/C/I building draws a month: power in MWh, water in m³, by zone and stage (1×1 stages 1–3, `big`
   * the merged 2×2) — AP-08. SC4 gives consumption per building in its exemplars, not per resident (BALANCE §14, §15 E,
   * research 04 «Потребление R/C/I»); the tables put those examples on our stages by the people they hold
   * (`buildings.capacity`: R 8 / 20 / 45 / 220 residents, C 4 / 10 / 22 / 110, I 6 / 14 / 26 / 120 jobs):
   * - power: a small house 1 MWh (White Cottage, Small Ranch House, 2 Story House: 1), a richer one 2–3 (Small
   *   Estate 3), a block of flats 3, a 2×2 tower 12 (Concrete Manor 4 for 1 565 people, Tri-Tip Towers 46 for 2 692:
   *   a large building draws less per resident); shops 1 / 1 / 2 / 8 (Bob's Grease Pit 1 for 15 jobs, Willmott
   *   Drive-In 3 for 131, Gordon Theaters 10 for 117); industry 2 / 4 / 6 / 28 (B. Powers Cloth, IM: 12 for 53 jobs,
   *   ≈ 0.23 a job);
   * - water: stage 1 draws none — it does not need water (`zoneGrowth.requiresFromStage.water` 2, BALANCE §10 P,
   *   X38), and drawing some would put a city without a pump into a shortage from its first houses; homes 2 / 5 / 24
   *   (2 Story House 2, Small Estate 6, Apartments 7 for 119, Concrete Manor 16); shops 6 / 12 / 50 (Bob's Grease
   *   Pit 6 for 15 jobs, Willmott Drive-In 32 for 131); industry 40 / 80 / 360 (B. Powers Cloth 197 for 53 jobs,
   *   ≈ 3.7 a job; a large factory 450 for ~150, F) — SC4's thirsty industry.
   * A 2×2 never draws less than the four stage-3 buildings it merges (it holds more people than they do): a merge
   * needs spare capacity for what it adds, not a free gift of it.
   * A city of ~30 000 residents draws ~5 000 MWh (one coal plant, 6 000) and ~30 000 m³ (two pumps). × the
   * `power` and `water` ordinances (Power / Water Conservation 0.9, BALANCE §14, §15 P). Civic buildings draw their
   * catalog SC4 `power` / `water` (`catalog` above); a water building draws power (pump 3, tower 1 MWh, BALANCE §15 P).
   */
  consumption: {
    power: {
      R: { 1: 1, 2: 2, 3: 3, big: 12 },
      C: { 1: 1, 2: 1, 3: 2, big: 8 },
      I: { 1: 2, 2: 4, 3: 6, big: 28 },
    },
    water: {
      R: { 1: 0, 2: 2, 3: 5, big: 24 },
      C: { 1: 0, 2: 6, 3: 12, big: 50 },
      I: { 1: 0, 2: 40, 3: 80, big: 360 },
    },
  },
  /**
   * Rolling blackout (BALANCE §14 P: «на месяц обесточивают такую часть города, чтобы потребление ушло ниже мощности.
   * Через месяц … другую часть»; the order SC4 picks is unknown — AP-24). The power consumers of the network stand in a
   * ring in the order of their anchor tiles (row by row, then id), each taking an arc as long as its consumption; a
   * month cuts the consumers whose arc meets a window as long as the shortfall that starts at `frac(m · stride)` of
   * the ring, `m` the index of the month it is for. The golden-ratio stride puts the next month's window 0.38 of the
   * ring away, so with a shortfall under 38 % of demand no building is dark two months in a row; nothing is saved.
   */
  blackout: { stride: 0.6180339887498949 },

  // ------------------------------------------------------------------ P3-00: bridge (DECISIONS P3-D09)

  /**
   * Proto-2 rule values the systems read until their proto-3 owner rewrites them. Every entry names
   * that owner; the owner deletes it with the rule. Nothing outside this section is a bridge value.
   */
  bridge: {
    // Units of the proto-2 power and water networks per SC4 MWh and m³: gone with P3-10 (the networks count MWh and
    // m³, `consumption` above).
    // Service capacity and reach of proto-2: gone with P3-05 (police), P3-06 (fire) and P3-07 (schools and
    // health: SC4 places and radius, `places` above).
    /**
     * Days of construction (proto-2 GAME_DESIGN §3.1) by role — bridge until a proto-3 rule replaces it
     * (SC4 gives no construction times): police and fire 45, education and health 60, parks 10 for 1×1 and
     * 20 larger, waste plants 45; utilities work at once.
     */
    buildDays: { police: 45, fire: 45, education: 60, health: 60, parksSmall: 10, parksLarge: 20, waste: 45, power: 0, water: 0 },
    // Park bonus and reach of proto-2 and the proto-2 pollution field: gone with P3-08 (SC4 Res / Com effects and
    // air from the footprint's edge: `parks`, `air` above). Recycling and burning capacities of proto-2: gone with
    // P3-09 (`sanitation` above).
  },
} as const;
