// Numbers of proto-4 (specs/proto-4): SimCity 4 utility networks — power lines and pipes, wear of plants and
// water buildings, water pollution, network incidents and utility strikes. Spread into BALANCE after
// PROTO3_BALANCE (balance.ts), so a key here overrides a proto-3 one of the same name.
//
// Source rule (DECISIONS proto-3 P3-D06, kept by proto-4 P4-D01): every number carries a comment with its
// source — `BALANCE §N L` (specs/reference-sc-4/SC4-BALANCE.md section N, label P / E / E? / F / D), `X…` for
// a contradiction resolved in DECISIONS P4-D04, `research NN` for a row only in the research files — or an
// approximation `AP-NN` of the registry (AP-25 and up are proto-4's, DECISIONS proto-4). A number without one
// is a review defect. The SC4 name of a building lives only in the comment (P3-D05).
//
// Sections by owner task: P4-00 lays down every section with its numbers; the rules that read them come with
// P4-01 (power lines), P4-02 (pipes), P4-03 (wear), P4-04 (water pollution) and P4-05 (incidents and strikes).
// Until then a section is data only.

import type { AirSource } from './balance-proto3.ts';

/**
 * SC4 water pollution of a building (BALANCE §17 P): strength on its footprint, strength at the edge of its
 * radius (0 for every source but the water treatment plant) and the radius in tiles from the footprint's edge.
 * Negative: it cleans the water.
 */
export interface WaterSource {
  readonly strength: number;
  readonly edge: number;
  readonly radius: number;
}

/** A point `[x, y]` of a piecewise-linear SC4 table (AP-29: linear between the points, flat past the ends). */
export type TablePoint = readonly [number, number];

const NO_WATER: WaterSource = { strength: 0, edge: 0, radius: 0 };

export const PROTO4_BALANCE = {
  // ------------------------------------------------------------------ networks (GAME_DESIGN proto-4 §1–§3)

  /**
   * Power lines and water pipes, a tile each. Power line (SC4 Power Line): price 2, upkeep 0.10 a month,
   * demolition 5 — BALANCE §4 P, research 04 «ЛЭП и потребление» (D01 p. 16, 206); power travels 4 tiles from
   * a plant, a line, a powered building or zone — BALANCE §14 P, X30 → 4 (P4-D04). Water pipe (SC4 Water
   * Pipe): price 11 — X37 → 11 (P4-D04), upkeep 0.10 — BALANCE §4, §15 P, demolition 1 — research 04 «Водные
   * здания и трубы» (D01 p. 212); pipes water 6 tiles — BALANCE §15 P, X31 → 6. The metric of both reaches is
   * Chebyshev — AP-25. Rules: P4-01 (lines), P4-02 (pipes).
   */
  networks: {
    powerLine: { cost: 2, upkeep: 0.1, demolish: 5, reach: 4 },
    pipe: { cost: 11, upkeep: 0.1, demolish: 1, reach: 6 },
  },

  // ------------------------------------------------------------------ catalog additions (GAME_DESIGN proto-4 §1)

  /**
   * SC4 Water Treatment Plant (BALANCE §15 P, research 04 «Водные здания и трубы», D01 p. 17, 173, 213–214, 221):
   * 7×6, price 15 000, upkeep 350, demolition 1 350, no water of its own, power 50 MWh, it draws 100 m³ of water
   * (when watered; it does not need it, P), air 1 / 3. Flammability 45 — AP-38 (as the tower and pump, E D03).
   * Its water pollution and life are in `stations`. It cleans the water from P4-04; until then it only draws.
   */
  treatment: {
    water_treatment: { w: 7, h: 6, cost: 15000, upkeep: 350, demolish: 1350, air: { strength: 1, radius: 3 } as AirSource, flammability: 45, power: 50, water: 100 },
  },

  /**
   * New columns of the stations and water buildings (GAME_DESIGN proto-4 §1).
   * - `life`: SC4 Plant Life Expectancy in years at full funding — BALANCE §14 P (wind 100, gas, coal, oil 75,
   *   waste-to-energy 80) and §15 P (tower 100, pump 75, treatment 75). Kinds not listed do not wear (P4-D08).
   * - `explodes`: power plants explode at the end of their life — BALANCE §14 P; the wind turbine does not
   *   (research 04: E, D03 «не взрывается в конце срока»); the waste-to-energy plant follows the plants' tables
   *   (P4-D04). Water buildings stop at the end (the second output table, P4-D04).
   * - `water`: SC4 water pollution (strength on the footprint, at the radius edge, radius) — BALANCE §14 P
   *   (gas 65 / 12, coal 150 / 14, oil 80 / 14, waste-to-energy 200 / 19, wind 0) and §15 P, X36 → −300 / −250 at
   *   48 (P4-D04) for the treatment plant; the tower and pump have none (research 04: WP 0 / 0). Effect — P4-04.
   */
  stations: {
    life: {
      wind_turbine: 100,
      gas_plant: 75,
      coal_plant: 75,
      oil_plant: 75,
      waste_to_energy: 80,
      water_tower: 100,
      water_pump: 75,
      water_treatment: 75,
    },
    explodes: ['gas_plant', 'coal_plant', 'oil_plant', 'waste_to_energy'],
    water: {
      wind_turbine: NO_WATER,
      gas_plant: { strength: 65, edge: 0, radius: 12 },
      coal_plant: { strength: 150, edge: 0, radius: 14 },
      oil_plant: { strength: 80, edge: 0, radius: 14 },
      waste_to_energy: { strength: 200, edge: 0, radius: 19 },
      water_tower: NO_WATER,
      water_pump: NO_WATER,
      water_treatment: { strength: -300, edge: -250, radius: 48 },
    } satisfies Record<string, WaterSource>,
  },

  // ------------------------------------------------------------------ wear (GAME_DESIGN proto-4 §6; rules P4-03)

  /**
   * Wear of plants and water buildings. `Building.wear` is the share of life used, in millionths (`scale`):
   * a power plant ends at 100 % (BALANCE §14 P: output 0, it explodes), a water building at 110 % (the second
   * output table reaches 0 there, research 04 D01 p. 203, P4-D04); `max` bounds the stored value.
   * - `rate`: aging speed × funding — 110 / 100 / 90 % at 0 / 100 / 120 % (BALANCE §5 P, research 04 D01 p. 202)
   *   and × load (consumption / output of the grid) — 10 / 20 / 45 / 85 / 125 / 155 / 200 % at 0 / 25 / 50 / 75 /
   *   90 / 100 / 110 % (BALANCE §14 P, D01 p. 202); linear between points, 200 % above 110 % — AP-29.
   * - `output`: output by share of life — power plants 100 / 95 / 92 / 86 / 77 / 60 / 35 / 0 % at 0 / 40 / 50 /
   *   60 / 70 / 80 / 90 / 100 % (BALANCE §14 P, D01 p. 203); water buildings 100 / 95 / 90 / 80 / 55 / 30 / 0 % at
   *   0 / 50 / 65 / 75 / 90 / 100 / 110 % (D01 p. 203, the second table, P4-D04).
   * - `upkeep`: upkeep by share of life — power plants 100 / 103 / 105 / 115 / 130 / 155 / 185 / 300 % at 0 / 40 /
   *   50 / 65 / 75 / ~80 (OCR) / 90 / 100 % (BALANCE §4 P, D01 p. 201); water buildings 100 / 103 / 110 / 120 /
   *   150 / 175 / 220 % at 0 / 50 / 65 / 75 / 90 / 100 / 110 % (same page).
   * - `warnConditions`: notifications at a condition (100 % − share of life) of 25 % and 10 % — a UI choice of
   *   the plan (GAME_DESIGN §6), not an SC4 number.
   */
  wear: {
    scale: 1_000_000,
    end: { power: 1_000_000, water: 1_100_000 },
    max: 1_100_000,
    rate: {
      funding: [
        [0, 1.1],
        [100, 1],
        [120, 0.9],
      ] satisfies TablePoint[],
      load: [
        [0, 0.1],
        [0.25, 0.2],
        [0.5, 0.45],
        [0.75, 0.85],
        [0.9, 1.25],
        [1, 1.55],
        [1.1, 2],
      ] satisfies TablePoint[],
    },
    output: {
      power: [
        [0, 1],
        [0.4, 0.95],
        [0.5, 0.92],
        [0.6, 0.86],
        [0.7, 0.77],
        [0.8, 0.6],
        [0.9, 0.35],
        [1, 0],
      ] satisfies TablePoint[],
      water: [
        [0, 1],
        [0.5, 0.95],
        [0.65, 0.9],
        [0.75, 0.8],
        [0.9, 0.55],
        [1, 0.3],
        [1.1, 0],
      ] satisfies TablePoint[],
    },
    upkeep: {
      power: [
        [0, 1],
        [0.4, 1.03],
        [0.5, 1.05],
        [0.65, 1.15],
        [0.75, 1.3],
        [0.8, 1.55],
        [0.9, 1.85],
        [1, 3],
      ] satisfies TablePoint[],
      water: [
        [0, 1],
        [0.5, 1.03],
        [0.65, 1.1],
        [0.75, 1.2],
        [0.9, 1.5],
        [1, 1.75],
        [1.1, 2.2],
      ] satisfies TablePoint[],
    },
    warnConditions: [25, 10],
  },

  // ------------------------------------------------------------------ water pollution (GAME_DESIGN proto-4 §7; P4-04)

  /**
   * - `pumpStopsAbove`: a water pump or tower whose footprint has more water pollution stops — BALANCE §15, §17 P
   *   (D01 p. 169, 213: > 512).
   * - `zones`: water pollution of R/C/I by stage 1 / 2 / 3 / merged 2×2 — AP-31, a first cut from the exemplar
   *   examples (research 04 D05, WP / R: house 1 / 4, apartments 2 / 5, IM 10 / 17 on 53 jobs, a big I 34 / 25):
   *   about 0.7 of the air strength of AP-12 and its radius × 1.3. P4-04 tunes it.
   * - `healthPer`: points of the health target per unit of water pollution on a home, positive part only — AP-32
   *   (as air, AP-12: SC4 subtracts the cell's pollution from HQ, the factor is unknown).
   */
  waterPollution: {
    pumpStopsAbove: 512,
    zones: {
      R: { 1: { strength: 1, edge: 0, radius: 4 }, 2: { strength: 1, edge: 0, radius: 4 }, 3: { strength: 2, edge: 0, radius: 5 }, big: { strength: 4, edge: 0, radius: 6 } },
      C: { 1: { strength: 1, edge: 0, radius: 4 }, 2: { strength: 2, edge: 0, radius: 5 }, 3: { strength: 3, edge: 0, radius: 5 }, big: { strength: 5, edge: 0, radius: 6 } },
      I: { 1: { strength: 1, edge: 0, radius: 6 }, 2: { strength: 3, edge: 0, radius: 9 }, 3: { strength: 6, edge: 0, radius: 12 }, big: { strength: 25, edge: 0, radius: 20 } },
    } satisfies Record<'R' | 'C' | 'I', Record<1 | 2 | 3 | 'big', WaterSource>>,
    healthPer: -0.1,
  },

  // ------------------------------------------------------------------ network incidents (GAME_DESIGN proto-4 §8; P4-05)

  /**
   * - `spark`: power lines spark only below 50 % power funding — BALANCE §5, §28 P (D01 p. 155, 206, 334). Chance a
   *   month per line tile `perTile · (below − f) / below`, a spark sets fire to one active R/C/I within `reach`
   *   tiles, at most `firesPerMonth` such fires a month — AP-34 (P4-05 tunes it).
   * - `burst`: pipes burst only below 50 % water funding — BALANCE §5, §28 P (D01 p. 155, 212, 335). Chance a month
   *   per intact pipe tile `perTile · (below − f) / below`; a neighbour (by side) of a broken tile bursts at the
   *   next close with `spread` while funding stays below; the sinkhole wrecks every building within `reach`
   *   (Chebyshev) — AP-35, DECISIONS P4-D02 answer 3в.
   * - `repairAbove`: every broken pipe is repaired at a month close with water funding above 90 % — BALANCE §5 P
   *   (D01 p. 335).
   */
  incidents: {
    spark: { below: 50, perTile: 0.01, reach: 1, firesPerMonth: 1 },
    burst: { below: 50, perTile: 0.005, spread: 0.25, reach: 1 },
    repairAbove: 90,
  },

  /**
   * Strikes of the utility departments power, water and waste (DECISIONS P4-D02 answer 4а): efficiency 20 % —
   * BALANCE §5 P, X15 (P4-D04); a year (12 month closes) — BALANCE §5 P («1 год у коммунальных»); over when the
   * department's level is back at 90 % — BALANCE §5 P. Chance a month `chance · shortfall^power`, shortfall =
   * (100 − department level) / 100 — AP-36 (the shape of AP-04). Rules — P4-05.
   */
  utilityStrikes: { efficiency: 0.2, months: 12, endFunding: 90, chance: 0.4, power: 2 },
} as const;
