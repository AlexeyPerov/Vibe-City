// Numbers of proto-5 (specs/proto-5): SimCity 4 wealth and land — twelve developer types, lots and eight stages,
// stage thresholds by own-type population, demand by type with job matrices and caps, desirability by type, land
// value, terrain and water. Spread into BALANCE after PROTO4_BALANCE (balance.ts); its keys are new names, so no
// proto-2…proto-4 section is overridden (balance-proto5.test.ts checks it).
//
// Source rule (DECISIONS proto-3 P3-D06, kept by proto-5 P5-D03): every section follows a comment with its sources —
// `BALANCE §N L` (specs/reference-sc-4/SC4-BALANCE.md section N, label P / E / E? / F / D), `research NN` for a row
// only in the research files, `X…` for a contradiction resolved in DECISIONS P5-D15 — or an approximation `AP-NN` of
// the registry (AP-39 and up are proto-5's, DECISIONS proto-5). A number without one is a review defect. Developer
// types are keyed by our ids (`DeveloperType`): R1 = R§, Cs2 = Cs§§, Co3 = Co§§§ and so on.
//
// Sections by owner task (P5-00 lays them down; the rules that read them come later): `terrain` and `beach` — P5-01;
// `stages` — P5-02 (stage bands) and P5-03 (thresholds, shares); `developers`, `typeDemand`, `occupancy` — P5-03;
// `demandCaps` — P5-04; `typeDesirability`, `landValue` — P5-05; `wealthTaxes` — P5-03 (rates by type in tenths) and
// P5-06 (income); `catalogRanges`, `byType`, `zoneStages`, `stageFigures` — P5-02 (lots, capacity, figures by stage).
// Until then a section is data only.

import type { DeveloperType, PlaceableKind, ZoneDensity, ZoneKey } from '../types.ts';

/** A point `[x, y]` of a piecewise-linear SC4 curve (linear between the points, flat past the ends). */
export type CurvePoint = readonly [number, number];

/** Stage limits of a stage threshold table: own-type population that opens stage 2, 3, … (index 0 → stage 2). */
export type StageThresholds = readonly number[];

/** One developer type (GAME_DESIGN proto-5 §2, §4). */
export interface DeveloperSpec {
  readonly zone: ZoneKey;
  /** 1 low, 2 medium, 3 high wealth (BALANCE §10 P). */
  readonly wealth: 1 | 2 | 3;
  /** Land value class it likes: +10 desirability on a match (BALANCE §13 P; Cs and Co — AP-54). */
  readonly landClass: 'low' | 'medium' | 'high';
  /** Highest stage it reaches without water: 0 — it does not grow without; `null` — it needs none (BALANCE §10 P, X38). */
  readonly dryStage: number | null;
  /** Which threshold table opens its stages (`stages.thresholds`); `null` — farms, no stages. */
  readonly thresholds: keyof typeof STAGE_THRESHOLDS | null;
}

/** The threshold tables (BALANCE §10 P + D, research 03 «Пороги стадий»): stage 2…8 for R/C, 2…3 for I. */
const STAGE_THRESHOLDS = {
  /** R§§, R§§§, Co§§, Co§§§ (base table). */
  base: [300, 507, 1114, 3181, 9086, 25952, 43859],
  /** Cs§§, Cs§§§ (base Cs table). */
  cs: [300, 507, 1114, 1882, 5376, 15356, 43859],
  /** R§ (Rush Hour: step ×1.2, C01 p. 371). */
  r1: [300, 432, 746, 1547, 3206, 6647, 9571],
  /** Cs§ (Rush Hour). */
  cs1: [300, 432, 746, 1074, 2227, 4616, 9571],
  /** IM, IHT (base I table). */
  industry: [300, 2447],
  /** ID (Rush Hour). */
  id: [300, 1289],
} as const satisfies Record<string, StageThresholds>;

const DEVELOPERS = {
  R1: { zone: 'R', wealth: 1, landClass: 'low', dryStage: 3, thresholds: 'r1' },
  R2: { zone: 'R', wealth: 2, landClass: 'medium', dryStage: 3, thresholds: 'base' },
  R3: { zone: 'R', wealth: 3, landClass: 'high', dryStage: 0, thresholds: 'base' },
  Cs1: { zone: 'C', wealth: 1, landClass: 'low', dryStage: 3, thresholds: 'cs1' },
  Cs2: { zone: 'C', wealth: 2, landClass: 'medium', dryStage: 3, thresholds: 'cs' },
  Cs3: { zone: 'C', wealth: 3, landClass: 'high', dryStage: 0, thresholds: 'cs' },
  Co2: { zone: 'C', wealth: 2, landClass: 'medium', dryStage: 3, thresholds: 'base' },
  Co3: { zone: 'C', wealth: 3, landClass: 'high', dryStage: 0, thresholds: 'base' },
  IA: { zone: 'I', wealth: 1, landClass: 'low', dryStage: null, thresholds: null },
  ID: { zone: 'I', wealth: 1, landClass: 'low', dryStage: 1, thresholds: 'id' },
  IM: { zone: 'I', wealth: 2, landClass: 'medium', dryStage: 1, thresholds: 'industry' },
  IHT: { zone: 'I', wealth: 3, landClass: 'high', dryStage: 0, thresholds: 'industry' },
} as const satisfies Record<DeveloperType, DeveloperSpec>;

export const PROTO5_BALANCE = {
  // ------------------------------------------------------------------ terrain and water (GAME_DESIGN proto-5 §1)

  /**
   * Heights and water (P5-01). SC4 gives no units, range or sea level and says nothing about networks over water —
   * AP-42: heights in metres, one Uint8 per tile, one water level per map (water below it), power lines over water
   * and pipes under it as on land. Map presets and the water level of each — AP-44 (SC4 maps are painted by the
   * player in God Mode, research 01 §3; no terraforming after founding, answer В2 «а»). Slope limits in metres
   * between neighbouring tiles — AP-43 (BALANCE §10 P: «the steeper, the rarer the large stages»; the zoning cost
   * multiplier on a slope is known only by its property name, research 03): roads 4, zones 8 with the cost
   * ×(1 + slope / 8) up to ×2, placed buildings 4 across the footprint, growing lots 6, and on 4–6 m a lot reaches
   * stage 5 (R/C) or 2 (I) at most. Bridges — AP-45 (research 07 §1.1: road bridges exist; their prices and lengths
   * are not in the reference): straight, up to 16 tiles over water, 5× the road price a tile, upkeep as a road.
   */
  terrain: {
    maxHeight: 255,
    waterLevel: { flat: 0, hills: 0, coast: 20, river: 20, lakes: 20 },
    slope: { road: 4, zone: 8, zoneCostPer: 8, zoneCostMax: 2, place: 4, lot: 6, lotStageFrom: 4, lotStageMax: { R: 5, C: 5, I: 2 } },
    bridge: { maxLength: 16, costFactor: 5 },
  },

  /**
   * The beach park (SC4 Beach, BALANCE §24 P, research 03 «Парки»): price 70, upkeep 5, Res. effect 80 / 10, Com.
   * effect 50 / 10, R cap relief 250 (BALANCE §12 P). Its size in the reference is «7×5?» — AP-58: 3×2 on land with a
   * long side on water (2 of its 3 tiles), turned 2×3 to face water west or east. Not in the reference, as for the
   * small parks (BALANCE §24 P): demolition 10, flammability 10 (as proto-3's parks), no air effect, no power or water use.
   */
  beach: {
    w: 3,
    h: 2,
    cost: 70,
    upkeep: 5,
    demolish: 10,
    res: { strength: 80, radius: 10 },
    com: { strength: 50, radius: 10 },
    air: { strength: 0, radius: 0 },
    flammability: 10,
    power: 0,
    water: 0,
    capRelief: 250,
  },

  // ------------------------------------------------------------------ developers (GAME_DESIGN proto-5 §2)

  /**
   * The twelve developer types (BALANCE §10 P, C01 p. 56; research 03 «Уровни достатка»): zone, wealth, the land value
   * class each likes (R§ / IA / ID low, R§§ / IM medium, R§§§ / IHT high — BALANCE §13 P; Cs and Co are not named:
   * AP-54), how far each grows without water (BALANCE §10 P, X38: R§, R§§, Cs§, Cs§§, Co§§, IA to stage 3 — farms need
   * none; ID, IM to 1; R§§§, Cs§§§, Co§§§, IHT not at all) and its threshold table. Which types a zone and density
   * allow: R any density all three; C low only Cs, medium and high Cs and Co (AP-59: the reference does not say);
   * I low only farms (BALANCE §10 P), medium and high ID, IM, IHT. Who displaces whom — only a richer type (research 03
   * «Порядок застройки», C01 p. 118). `poorer` — the type one wealth level down a building is taken over by when its
   * own type no longer wants it (BALANCE §9 P, C01 p. 59, 146: homes and shops one level, offices to offices, industry
   * IHT → IM → ID; Co§§, Cs§, R§, farms and ID have none); `declineCapacity` — a home taken over by poorer residents
   * holds 40 % more a level (C01 p. 61: 12 → 17 — AP-47). `defaults` — the type of a record or a planned building that
   * names none (debug spawns, the previews of placement effects): the middle columns, as proto-3's desirability; growth
   * chooses its own (P5-03).
   */
  developers: {
    types: DEVELOPERS,
    allowed: {
      R: { low: ['R1', 'R2', 'R3'], medium: ['R1', 'R2', 'R3'], high: ['R1', 'R2', 'R3'] },
      C: { low: ['Cs1', 'Cs2', 'Cs3'], medium: ['Cs1', 'Cs2', 'Cs3', 'Co2', 'Co3'], high: ['Cs1', 'Cs2', 'Cs3', 'Co2', 'Co3'] },
      I: { low: ['IA'], medium: ['ID', 'IM', 'IHT'], high: ['ID', 'IM', 'IHT'] },
    } as const satisfies Record<ZoneKey, Record<ZoneDensity, readonly DeveloperType[]>>,
    displaces: {
      R1: [],
      R2: ['R1'],
      R3: ['R2', 'R1'],
      Cs1: [],
      Cs2: ['Cs1'],
      Cs3: ['Cs2', 'Cs1', 'Co2'],
      Co2: ['Cs1'],
      Co3: ['Co2', 'Cs2', 'Cs1'],
      IA: [],
      ID: [],
      IM: ['ID'],
      IHT: ['IM', 'ID'],
    } as const satisfies Record<DeveloperType, readonly DeveloperType[]>,
    poorer: { R2: 'R1', R3: 'R2', Cs2: 'Cs1', Cs3: 'Cs2', Co3: 'Co2', IM: 'ID', IHT: 'IM' } as const satisfies Partial<Record<DeveloperType, DeveloperType>>,
    declineCapacity: 1.4,
    defaults: { R: 'R2', C: 'Cs2', I: 'IM' } as const satisfies Record<ZoneKey, DeveloperType>,
  },

  // ------------------------------------------------------------------ stages (GAME_DESIGN proto-5 §4)

  /**
   * Stages (BALANCE §10 P, research 03 «Стадии роста»): R and C 1–8, I 1–3, farms none; density is the upper bound —
   * R/C low 1–3, medium 4–6, high 7–8; I medium 1–2, high 3 (P; the high row is D by OCR). Thresholds — own-type
   * population of the city (X29 → our city is the region) at SC4 numbers 1 : 1 (answer 3а), Hard multiplier 1.00
   * (research 03, C01 p. 368; C03 `Stage Popluation Multiplier` Default 1.2 1.1 1 — E). Target stage shares at the
   * thresholds (C01 p. 112–113, P, columns checked to sum to 100): the full R/Co table; Cs and I only as anchors —
   * the reference has no full table (AP-48: P5-03 interpolates; X23 → Cs§§§ uses the Cs anchors; above 125 267 the
   * last row).
   */
  stages: {
    max: { R: 8, C: 8, I: 3 },
    bands: {
      R: { low: [1, 3], medium: [4, 6], high: [7, 8] },
      C: { low: [1, 3], medium: [4, 6], high: [7, 8] },
      I: { low: [1, 1], medium: [1, 2], high: [3, 3] },
    } as const satisfies Record<ZoneKey, Record<ZoneDensity, readonly [number, number]>>,
    hardMultiplier: 1,
    thresholds: STAGE_THRESHOLDS,
    /** R/Co: own-type population → share of stages 1…8 in percent. */
    sharesRCo: [
      [0, [100]],
      [300, [95, 5]],
      [507, [60, 35, 5]],
      [857, [30, 45, 25]],
      [1114, [27, 40, 28, 5]],
      [3181, [14, 26, 33, 23, 4]],
      [9086, [8, 15, 21, 39, 14, 3]],
      [25952, [4, 8, 10, 28, 30, 18, 2]],
      [43859, [2, 5, 7, 22, 24, 27, 11, 2]],
      [125267, [1, 2, 5, 10, 15, 18, 29, 20]],
    ] as const satisfies readonly (readonly [number, readonly number[]])[],
    /** Cs anchors: stage 1 share 100 → 64 % at 5 376 → 40 % at 125 267; stage 8 at 125 267 — 5 %. */
    csAnchors: { stage1: [[0, 100], [5376, 64], [125267, 40]] as readonly CurvePoint[], stage8At125267: 5 },
    /** I anchors: stage 3 share 1 % at 2 447, 11 % at 6 989, 70 % at 125 267. */
    industryStage3: [[2447, 1], [6989, 11], [125267, 70]] as readonly CurvePoint[],
  },

  /**
   * Lots and stages of growing buildings (P5-02; GAME_DESIGN proto-5 §3, §4) — the tables derived from `catalogRanges`:
   * - `lots` — AP-46: lot sizes `[width along the road, depth]` a building of a stage takes, the largest first (growth
   *   takes the first that fits, so a block fills to its depth from the road; every lot of a stage fits inside a lot of
   *   the next stage, so a building can always grow when its neighbours make room, and from stage 4 a stage keeps the
   *   sizes of the one before, so two equal neighbours never lock each other in), from SC4's catalog (C06: houses 1×1…1×3, the villa 2×3, medium density 2×2…3×3, towers 3×3…4×4); industry
   *   touches a road and reaches up to 6 deep (X22 → at most 8); a farm (IA, I low density) takes 4×4…8×8 of I low
   *   density (BALANCE §10 P), the largest that fits first.
   * - `perTile` — AP-47 (answer В5 «а»): residents (R) or jobs (C, I) a lot tile holds at each stage, rising with the
   *   stage so the catalog's ranges come out on the lot sizes: R 6–12 a house, 12–48 a villa-sized lot, 40–315 at medium
   *   density (catalog 20–335), 990–4 000 at stages 7–8 (catalog 1 232–6 978 at stage 8); C about half of R (offices of
   *   stage 8 3 200 on a 4×4, catalog 1 203–5 339); I 12–120 a building (catalog 6–158); a farm one job a tile.
   * - `slope` — AP-43: a lot rising more than `terrain.slope.lot` (6 m) is not built; one rising more than
   *   `lotStageFrom` (4 m) reaches stage `lotStageMax` at most (R/C 5, I 2) — «the steeper, the rarer the large stages»
   *   (BALANCE §10 P).
   * - `rebuildDays`: a building that moves to a larger lot (absorbing lower neighbours, P5-D08) is a construction site
   *   for this long — proto-4's merge (60 days), which it replaces.
   */
  zoneStages: {
    lots: {
      R: [
        [[1, 3], [1, 2], [1, 1]],
        [[1, 3], [1, 2], [1, 1]],
        [[2, 3], [1, 3], [1, 2]],
        [[2, 3], [2, 2]],
        [[3, 3], [2, 3], [2, 2]],
        [[3, 3], [2, 3]],
        [[3, 4], [3, 3], [2, 3]],
        [[4, 4], [3, 4], [3, 3], [2, 3]],
      ],
      C: [
        [[1, 3], [1, 2], [1, 1]],
        [[2, 2], [1, 3], [1, 2], [1, 1]],
        [[2, 3], [2, 2], [1, 3], [1, 2]],
        [[2, 3], [2, 2]],
        [[3, 3], [2, 3], [2, 2]],
        [[3, 3], [2, 3]],
        [[3, 4], [3, 3], [2, 3]],
        [[4, 4], [3, 4], [3, 3], [2, 3]],
      ],
      I: [
        [[3, 3], [2, 3], [2, 2]],
        [[3, 4], [3, 3]],
        [[4, 6], [4, 4]],
      ],
      farm: [[8, 8], [6, 6], [5, 5], [4, 4]],
    },
    perTile: { R: [6, 7, 8, 10, 20, 35, 110, 250], C: [3, 4, 5, 6, 12, 22, 70, 200], I: [3, 4, 5], farm: 1 },
    rebuildDays: 60,
  },

  /**
   * Figures of growing buildings by stage (P5-02, AP-57; GAME_DESIGN proto-5 §9) that replace proto-3's and proto-4's
   * tables by stage 1 / 2 / 3 / merged 2×2. SC4 gives them per exemplar, not per stage (BALANCE §14, §15, §17 E):
   * - `use` — power (MWh) and water (m³) a month per resident or job: proto-3's stage-3 rows (AP-08: R 3 MWh and 5 m³ for
   *   45 residents, C 2 and 12 for 22 jobs, I 6 and 80 for 26 jobs) — the exemplar examples put on our people —
   *   scaled to the capacity of the building (AP-57: «the rest by capacity»); a building draws power from stage 1 (at
   *   least 1 MWh) and water only from the stage that needs it (`developers.types[*].dryStage`, X38), a farm none;
   * - `air` and `water` — strength and radius of an active building's pollution by stage, R and C 1…8, I 1…3: proto-3's
   *   AP-12 and proto-4's AP-31 rows spread over the stages by people (R/C stages 1–2 ≈ old 1, 3–4 ≈ 2, 5–6 ≈ 3, 7–8 ≈ the
   *   2×2; I 1 ≈ old 2, 2 ≈ 3, 3 ≈ the 2×2 minus its 2×2 radius); a farm makes no air pollution and pollutes water by
   *   `byType.farmWaterPollution` (BALANCE §17 P);
   * - `income` — the factor of proto-3's `incomePerUnit` by stage (AP-02: larger buildings pay less per head; R/C
   *   1.0 → 0.7 over the stages as proto-3's 1 → 2×2, I over three) — the bridge to P5-06's building values (P5-D17).
   * Flammability by developer type is `byType.flammability`.
   */
  stageFigures: {
    use: {
      power: { R: 3 / 45, C: 2 / 22, I: 6 / 26 },
      water: { R: 5 / 45, C: 12 / 22, I: 80 / 26 },
    },
    air: {
      R: { strength: [1, 1, 2, 2, 3, 4, 5, 6], radius: [3, 3, 3, 3, 4, 4, 5, 5] },
      C: { strength: [1, 1, 2, 2, 3, 4, 6, 7], radius: [3, 3, 3, 3, 4, 4, 5, 5] },
      I: { strength: [4, 8, 20], radius: [6, 8, 12] },
    },
    water: {
      R: { strength: [1, 1, 1, 2, 2, 3, 3, 4], radius: [4, 4, 4, 5, 5, 5, 6, 6] },
      C: { strength: [1, 1, 2, 2, 3, 3, 4, 5], radius: [4, 4, 5, 5, 5, 5, 6, 6] },
      I: { strength: [3, 6, 15], radius: [9, 12, 16] },
    },
    income: { R: [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.72, 0.7], C: [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.72, 0.7], I: [1, 0.85, 0.7], farm: 1 },
  },

  // ------------------------------------------------------------------ demand by type (GAME_DESIGN proto-5 §5)

  /**
   * Demand by type (BALANCE §11, §12 P; research 03 «Кто где работает», «Какие места требует житель»). Scale ±1 000
   * (X20 → the guide's 1 000). Each job needs 2 residents — workforce 50 % (BALANCE §11 P «≈ 50 %, depends on HQ»;
   * without HQ until proto-6 — AP-40) — split by wealth as `workforce` (C01 p. 65, P). Each resident needs 0.5 jobs
   * (BALANCE §12 P) split by `business` — per resident wealth and EQ band 1–4, percent of each job type (C01 p. 66, P;
   * columns checked to sum to 100 without IA; the IA column 100 / 80 is outside the sum, its meaning unknown — AP-49:
   * farm demand reads it apart). EQ band of a home from its education 0–100 — AP-39: below 25, 50, 75, else 4 (EQ is
   * proto-6). Civic jobs make R demand too (C01 p. 79, P): Large Medical Center 35 / 53 / 11, Clinic 1 / 6 / 1,
   * Elementary 12 / 4 / 0, High School 90 / 10 / 0, Coal plant 30 / 16 / 2 (R§ / R§§ / R§§§ workers); other kinds by
   * their nearest named analogue — AP-50 (`civicAnalogue`: police and fire posts and stations like the clinic and the
   * schools, the headquarters like the high school, plants like the coal plant, the small water buildings like the
   * clinic; parks employ nobody).
   * The formula (AP-49; the guide publishes none): demand of a type = `scale` · (wanted − have) / max(have, floor),
   * where wanted = `overbuild` · (what the jobs or residents need) + `base`, have = its residents or occupied jobs.
   * `overbuild` — C03 `Tract Developer Overbuild` Default 1.5 (E?: «developers tend to overbuild», C01 p. 68): the gain
   * that keeps a balanced city growing (2 residents a job and 0.5 jobs a resident alone close the loop at 1, so a city
   * would stand still; proto-3's 0.38 / 0.52 gave 1.37). `base` — what a city of nobody still wants (proto-3's
   * `baseMigration` 30 residents and `serviceBase` 12 shop jobs, split over the poorer types; farms 20 jobs, so a town
   * whose residents are not EQ 1 still sees a few farms); `floor` — proto-3's `rawFloor` (R 40, C and I 20). The term
   * of each type then follows proto-3 on the scale of 1 000: `rawWeight`, the tax share at its own rate, the demand
   * ordinances of its zone, the shortage −100, R's no-power cap ×10, smoothing 0.5. The HUD bar of a zone is the sum of
   * its types / `zoneBarDivisor`, clamped to ±100 (GAME_DESIGN proto-5 §5).
   */
  typeDemand: {
    scale: 1000,
    residentsPerJob: 2,
    jobsPerResident: 0.5,
    eqBands: [25, 50, 75],
    overbuild: 1.5,
    base: { R1: 20, R2: 10, R3: 0, Cs1: 8, Cs2: 4, Cs3: 0, Co2: 0, Co3: 0, IA: 20, ID: 0, IM: 0, IHT: 0 } as const satisfies Record<DeveloperType, number>,
    floor: { R: 40, C: 20, I: 20 } as const satisfies Record<ZoneKey, number>,
    zoneBarDivisor: 10,
    workforce: {
      Cs1: [100, 0, 0],
      Cs2: [68, 27, 5],
      Cs3: [62, 30, 8],
      Co2: [40, 50, 10],
      Co3: [20, 65, 15],
      IA: [100, 0, 0],
      ID: [100, 0, 0],
      IM: [50, 45, 5],
      IHT: [10, 80, 10],
    } as const satisfies Partial<Record<DeveloperType, readonly [number, number, number]>>,
    /** Job type → percent of the jobs a resident needs, by [R1 EQ1…4, R2 EQ1…4, R3 EQ1…4]. */
    business: {
      Cs1: [25, 25, 20, 15, 10, 5, 0, 0, 5, 0, 0, 0],
      Cs2: [0, 0, 5, 10, 15, 20, 25, 20, 15, 10, 5, 0],
      Cs3: [0, 0, 0, 0, 0, 0, 0, 5, 5, 15, 20, 25],
      Co2: [0, 0, 15, 45, 20, 30, 15, 10, 40, 40, 20, 0],
      Co3: [0, 0, 0, 15, 0, 5, 15, 30, 15, 30, 40, 50],
      ID: [75, 50, 25, 0, 20, 10, 0, 0, 10, 0, 0, 0],
      IM: [0, 25, 35, 15, 35, 30, 20, 0, 10, 5, 0, 0],
      IHT: [0, 0, 0, 0, 0, 0, 25, 35, 0, 0, 15, 25],
      IA: [100, 0, 0, 0, 80, 0, 0, 0, 0, 0, 0, 0],
    } as const satisfies Partial<Record<DeveloperType, readonly number[]>>,
    civicJobs: {
      medical_center: [35, 53, 11],
      clinic: [1, 6, 1],
      primary_school: [12, 4, 0],
      secondary_school: [90, 10, 0],
      coal_plant: [30, 16, 2],
    },
    civicAnalogue: {
      police_post: 'clinic',
      police_station: 'primary_school',
      police_headquarters: 'secondary_school',
      fire_station: 'primary_school',
      fire_headquarters: 'secondary_school',
      primary_school: 'primary_school',
      secondary_school: 'secondary_school',
      clinic: 'clinic',
      medical_center: 'medical_center',
      recycling_center: 'primary_school',
      waste_to_energy: 'coal_plant',
      wind_turbine: 'clinic',
      gas_plant: 'coal_plant',
      coal_plant: 'coal_plant',
      oil_plant: 'coal_plant',
      water_tower: 'clinic',
      water_pump: 'clinic',
      water_treatment: 'primary_school',
    } as const satisfies Partial<Record<PlaceableKind, 'medical_center' | 'clinic' | 'primary_school' | 'secondary_school' | 'coal_plant'>>,
  },

  /**
   * Demand caps (BALANCE §12 P, research 03 «Потолки спроса»): initial caps R§ 20 000, R§§ 2 000, R§§§ 1 000 residents,
   * Co§§ 3 000, Co§§§ 2 000, IA 30 000, ID 14 000, IM 7 000, IHT 4 000 jobs; Cs has none. Demand at a cap reaches at
   * most `scale · (1 − population / cap)` (D from C01 p. 69). R relief by park (each of R§, R§§, R§§§; P): Open Grass
   * `lawn` 250, Small Park Green `park` 250, Beach 250, Playground 1 000, Small Plaza `square` 1 000, Medium Park
   * Green `green` 1 000, Medium Plaza `plaza` 4 000, Large Park Green `large_park` 2 500, Large Plaza `large_plaza`
   * 9 000; clinic and medical center 20 each. Co relief by connection to SimNation, 1st / 2nd / 3rd (P + E, C01 p. 72;
   * C03 Default): highway 100 000 / 58 496 / 41 504, road 10 000 / 5 850 / 4 150; past the third the total is the
   * first × log₂(n + 1) (D) — which connections count is AP-52. I relief: +20 to each I type per freight trip that
   * reaches a connection (P + E, C01 p. 74); trips without a traffic model — AP-51: jobs of ID, IM, IHT linked by road
   * to a connection × 0.1 a month. The IA cap is taken by the jobs of every C and I type but IA (X26 → the guide).
   */
  demandCaps: {
    initial: { R1: 20000, R2: 2000, R3: 1000, Co2: 3000, Co3: 2000, IA: 30000, ID: 14000, IM: 7000, IHT: 4000 } as const satisfies Partial<Record<DeveloperType, number>>,
    parkRelief: { lawn: 250, park: 250, beach: 250, playground: 1000, square: 1000, green: 1000, plaza: 4000, large_park: 2500, large_plaza: 9000 },
    clinicRelief: 20,
    connections: { highway: [100000, 58496, 41504], road: [10000, 5850, 4150] },
    freight: { reliefPerTrip: 20, tripsPerJob: 0.1 },
  },

  /**
   * Occupancy and decline (P5-03). Occupancy is proportional to the desirability for its type (BALANCE §13 P) — AP-55:
   * 100 % at desirability 80 or more, linear down to 30 % at 50; below 30 % the building is abandoned (BALANCE §10 P +
   * E, C03 30 %); a new building does not empty for 90 days (research 03, C03 `Lot Developer Stay New Time` — E?).
   * Growth needs desirability 50 for its type (X25 → 50, as proto-3).
   */
  occupancy: { full: 80, threshold: 50, minShare: 0.3, newGraceDays: 90 },

  // ------------------------------------------------------------------ desirability and land value (GAME_DESIGN proto-5 §7)

  /**
   * Desirability limits by type, `[max, min]` of each factor (research 03 «Привлекательность», C01 p. 107, P; the OCR
   * lost some minus signs — «12/12» read as +12 / −12, D). Order of a row: R1 R2 R3 Co2 Co3 Cs1 Cs2 Cs3 IA ID IM IHT.
   * Curves of each factor keep proto-3's shapes (AP-11) — AP-53; proximity radius 6 tiles (AP-53: the reference gives
   * no radii). Commute and freight trips (±10 R, ±15 I) wait for proto-7; radiation (−2000) for proto-8.
   */
  typeDesirability: {
    order: ['R1', 'R2', 'R3', 'Co2', 'Co3', 'Cs1', 'Cs2', 'Cs3', 'IA', 'ID', 'IM', 'IHT'] as const satisfies readonly DeveloperType[],
    air: [[25, -15], [50, -50], [50, -50], [15, -25], [40, -40], [12, -12], [15, -15], [40, -40], [50, -50], [0, 0], [5, -5], [50, -50]],
    crime: [[15, -15], [50, -50], [50, -50], [50, -50], [50, -50], [25, -25], [50, -50], [50, -50], [10, -10], [10, -10], [25, -25], [50, -50]],
    garbage: [[15, -15], [50, -50], [50, -50], [50, -50], [50, -50], [25, -25], [50, -50], [50, -50], [50, -50], [5, -5], [5, -5], [50, -50]],
    health: [[5, -5], [8, -8], [10, -10], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]],
    schools: [[10, -10], [20, -20], [15, -25], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]],
    landValue: [[10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0], [10, 0]],
    resYimby: [[10, -10], [24, -24], [30, -30], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [30, -30]],
    comYimby: [[0, 0], [0, 0], [0, 0], [20, -20], [30, -30], [10, -10], [20, -20], [30, -30], [0, 0], [0, 0], [0, 0], [0, 0]],
    coProximity: [[0, 0], [0, 0], [0, 0], [0, -10], [0, -10], [0, 0], [0, -10], [0, -20], [0, 0], [0, 0], [0, 0], [0, 0]],
    rProximity: [[5, -5], [5, -5], [5, -5], [0, 0], [0, 0], [0, -15], [0, -20], [0, -40], [0, 0], [0, 0], [0, 0], [0, 0]],
    traffic: [[2, -1], [5, -5], [10, -10], [20, -20], [24, -24], [20, -20], [24, -24], [40, -40], [50, -50], [0, 0], [0, 0], [0, 0]],
    slope: [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [10, 0], [10, 0], [10, 0], [10, 0]],
    proximityRadius: 6,
  },

  /**
   * Land value 0–255 a tile (BALANCE §13; the Uint8 scale — D). Intrinsic (P): water nearby up to +50, linear to 0 at
   * 10 tiles; altitude above the mean height of zoned land by SC4's curve (C03 `Land Value Altitude Effect` Default —
   * E?; units unknown — AP-54: metres). The base and the desirability term (X28: the reference infers intrinsic +
   * desirability) — AP-54: base 64, + 1.5 × (desirability for R§§ − 50) of the previous month. Class boundaries
   * (`Land Value Wealth Boundaries`, values unknown) — AP-54: low below 96, high from 160. A class match gives +10
   * desirability (`typeDesirability.landValue`, P).
   */
  landValue: {
    max: 255,
    base: 64,
    water: { bonus: 50, radius: 10 },
    altitude: [[0, 0], [25, 20], [50, 50], [75, 85], [100, 100], [125, 60], [150, 0]] as readonly CurvePoint[],
    desirabilityFactor: 1.5,
    classes: { medium: 96, high: 160 },
  },

  // ------------------------------------------------------------------ taxes by type (GAME_DESIGN proto-5 §8)

  /**
   * Taxes by type (BALANCE §9; research 02): twelve rates — Rush Hour taxes farms (P, C01 p. 429); default 9 % each
   * (P + E, C03 `Budget: Initial Tax Rate` Default 9); the step 0.1 point (answer В6 «а»: BALANCE §9 F / D), rates kept
   * in whole tenths 0–200 (DECISIONS P5-D13); a home taken over by poorer residents is worth 25 % less per wealth level
   * (P, C01 p. 146); the neutral rate 9.0 % up to 149 999 residents, 8.0 % at 2 100 000–2 249 999 (P, C01 p. 76; the
   * steps between — P5-06). Building value by type and stage — AP-56 (no table in the reference), P5-06.
   */
  wealthTaxes: {
    tenthsPerPercent: 10,
    defaultTenths: 90,
    maxTenths: 200,
    wealthDecline: 0.75,
    neutral: { start: 9, startUntil: 149999, floor: 8, floorFrom: 2100000 },
  },

  // ------------------------------------------------------------------ figures by type (GAME_DESIGN proto-5 §3, §4, §9)

  /**
   * SC4 catalog ranges the tables of P5-02 are derived from (research 03 «Участки», BALANCE §10 F, C06): lots — houses
   * of R§ / R§§ at low density 1×1…1×3 with 5–12 residents, R§§§ villa 2×3 with 12–30, stage 8 towers 3×3…4×4, the
   * largest growing lot 6×6 (Cs§§§ low); capacity — R medium density 20–335 residents, R stage 8 1 232–6 978, Co stage 8
   * 1 203–5 339 jobs, an industrial building 6–158 jobs; industry grows up to 8 tiles deep (X22 → 8×8); a farm needs
   * at least 4×4 of I low density (BALANCE §10 P). The tables themselves — AP-46 (lots), AP-47 (capacity), P5-02.
   */
  catalogRanges: {
    lots: { house: { w: 1, h: [1, 3] }, villa: { w: 2, h: 3 }, tower: [3, 4], largest: 6, industryDepth: 8, farmMin: 4 },
    capacity: { rLow: [5, 12], villa: [12, 30], rMedium: [20, 335], rStage8: [1232, 6978], coStage8: [1203, 5339], industry: [6, 158] },
  },

  /**
   * Figures by type. Flammability (research 05, E?): R§ 45, R§§ 40, R§§§ 35, Cs alike, Co§§ 40, Co§§§ 35, IA 50, ID 80,
   * IM 70, IHT 45; abandoned ×1.5 (BALANCE §10 P). A farm pollutes the water 4 within 6 tiles of each of its tiles
   * (BALANCE §17 P). Exemplar consumption examples for the stage tables (BALANCE §14, §15 E; the tables — AP-57, P5-02):
   * power — an R§ house 1, an R§ tower 4, an R§§ building 46, a stage 8 office 34–36 MWh; water — an R§ house 1, an R§
   * tower 16, an R§§ building 92, a stage 8 office 334–351 m³.
   */
  byType: {
    flammability: { R1: 45, R2: 40, R3: 35, Cs1: 45, Cs2: 40, Cs3: 35, Co2: 40, Co3: 35, IA: 50, ID: 80, IM: 70, IHT: 45 } as const satisfies Record<DeveloperType, number>,
    abandonedFlammability: 1.5,
    farmWaterPollution: { strength: 4, radius: 6 },
    consumptionExamples: {
      power: { r1House: 1, r1Tower: 4, r2Building: 46, office8: [34, 36] },
      water: { r1House: 1, r1Tower: 16, r2Building: 92, office8: [334, 351] },
    },
  },
} as const;
