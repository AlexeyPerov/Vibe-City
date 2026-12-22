// Developers (P5-03; GAME_DESIGN proto-5 §2, §4; DECISIONS P5-D07, P5-D09, P5-D21): which of the twelve SimCity 4
// developer types may grow on a zone and density, the stage thresholds by the population of a type and the target
// shares of its stages (AP-48), who displaces whom, who takes a building over when its own type no longer wants it,
// and how full a building is (occupancy, AP-55). Pure functions of the balance and the state; the growth rules and
// actions (growth-rules.ts, growth-actions.ts), the economy and the inspector all ask here.

import { BALANCE } from '../config/balance.ts';
import type { CurvePoint, StageThresholds } from '../config/balance-proto5.ts';
import type { GameState } from '../state.ts';
import { DEVELOPER_TYPES, perType, type Density, type DeveloperType, type PerType, type TileIndex, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { capacityOf, emptyStageRow, type StagedBuilding } from './stages.ts';

const DEV = BALANCE.developers;
const ST = BALANCE.stages;
const OCC = BALANCE.occupancy;

/** The value of a piecewise-linear curve at `x`: linear between the points, flat past the ends. */
export function piecewise(points: readonly CurvePoint[], x: number): number {
  const first = points[0];
  if (!first) return 0;
  if (x <= first[0]) return first[1];
  for (let k = 1; k < points.length; k++) {
    const [x1, y1] = points[k]!;
    if (x <= x1) {
      const [x0, y0] = points[k - 1]!;
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return points[points.length - 1]![1];
}

// ---------------------------------------------------------------- where types grow

/** The developer types that may grow on a lot of `zone` at `density` (P5-D07, AP-59); none without a density. */
export function allowedTypes(zone: ZoneKey, density: Density): readonly DeveloperType[] {
  return density === 'none' ? [] : DEV.allowed[zone][density];
}

/** The zone of a developer type. */
export function zoneOfType(type: DeveloperType): ZoneKey {
  return DEV.types[type].zone;
}

/** A farm type (IA): no stages, I low density only. */
export function isFarmType(type: DeveloperType): boolean {
  return DEV.types[type].thresholds === null;
}

/** Whether `richer` may replace a building of `poorer` (research 03, C01 p. 118: only a richer type displaces). */
export function displaces(richer: DeveloperType, poorer: DeveloperType): boolean {
  return (DEV.displaces[richer] as readonly DeveloperType[]).includes(poorer);
}

/** The types that may displace `type` (richer ones), canonical order. */
export function displacersOf(type: DeveloperType): readonly DeveloperType[] {
  return DISPLACERS[type];
}

const DISPLACERS: PerType<readonly DeveloperType[]> = perType((t) => DEVELOPER_TYPES.filter((r) => displaces(r, t)));

/** The type one wealth level down that takes a building of `type` over (`developers.poorer`), or `null`. */
export function poorerType(type: DeveloperType): DeveloperType | null {
  return (DEV.poorer as Partial<Record<DeveloperType, DeveloperType>>)[type] ?? null;
}

/** How many wealth levels a building of `type` may have dropped: the length of the chain of richer types above it. */
export function maxDeclined(type: DeveloperType): number {
  let most = 0;
  for (const t of DEVELOPER_TYPES) {
    let k = 0;
    for (let p = poorerType(t); p !== null; p = poorerType(p)) {
      k += 1;
      if (p === type) most = Math.max(most, k);
    }
  }
  return most;
}

// ---------------------------------------------------------------- stage thresholds and shares

/** The threshold table of a type (`stages.thresholds`), `null` for farms. */
function thresholdsOf(type: DeveloperType): StageThresholds | null {
  const key = DEV.types[type].thresholds;
  return key === null ? null : ST.thresholds[key];
}

/**
 * Own-type population that opens `stage` of `type` (GAME_DESIGN proto-5 §4: SC4 1 : 1, Hard ×1.00): 0 for stage 1,
 * `Infinity` past the type's last stage (and for any stage of a farm but the first).
 */
export function stageThreshold(type: DeveloperType, stage: number): number {
  if (stage <= 1) return 0;
  const table = thresholdsOf(type);
  const t = table?.[stage - 2];
  return t === undefined ? Infinity : t * ST.hardMultiplier;
}

/** The highest stage the population of its own type opens for `type` (1 with none; a farm 1). */
export function openStage(type: DeveloperType, population: number): number {
  let stage = 1;
  while (population >= stageThreshold(type, stage + 1)) stage += 1;
  return stage;
}

/** The base tables every table of a family maps onto (AP-48): R/Co, Cs, I. */
const BASE = ST.thresholds.base;
const FAMILY: Readonly<Record<NonNullable<(typeof DEV.types)[DeveloperType]['thresholds']>, { family: 'rco' | 'cs' | 'ind'; table: StageThresholds; onto: StageThresholds }>> = {
  base: { family: 'rco', table: ST.thresholds.base, onto: ST.thresholds.base },
  r1: { family: 'rco', table: ST.thresholds.r1, onto: ST.thresholds.base },
  cs: { family: 'cs', table: ST.thresholds.cs, onto: ST.thresholds.cs },
  cs1: { family: 'cs', table: ST.thresholds.cs1, onto: ST.thresholds.cs },
  industry: { family: 'ind', table: ST.thresholds.industry, onto: ST.thresholds.industry },
  id: { family: 'ind', table: ST.thresholds.id, onto: ST.thresholds.industry },
};

/**
 * `population` of a table carried onto another by its stage thresholds (AP-48): linear between the thresholds of the
 * same stage (0 → 0), and past the last one by the ratio of the last ones — so the Rush Hour tables (R§, Cs§, ID: step
 * ×1.2) reach each share of their family at their own threshold.
 */
export function mapPopulation(from: StageThresholds, onto: StageThresholds, population: number): number {
  const last = from.length - 1;
  if (population >= from[last]!) return (population * onto[last]!) / from[last]!;
  const points: CurvePoint[] = [[0, 0], ...from.map((t, k) => [t, onto[k]!] as CurvePoint)];
  return piecewise(points, population);
}

/** The R/Co shares of stages 1…8 in percent at an R/Co population (C01 p. 112–113; between rows linear, above the last row). */
export function rcoShares(population: number): number[] {
  const rows = ST.sharesRCo;
  const out = emptyStageRow();
  const row = (k: number): readonly number[] => rows[k]![1];
  let hi = rows.findIndex(([p]) => p >= population);
  if (hi === -1) hi = rows.length - 1;
  const lo = Math.max(0, hi - (rows[hi]![0] > population ? 1 : 0));
  const [p0] = rows[lo]!;
  const [p1] = rows[hi]!;
  const f = p1 === p0 ? 1 : Math.min(1, Math.max(0, (population - p0) / (p1 - p0)));
  for (let s = 0; s < out.length; s++) out[s] = (row(lo)[s] ?? 0) * (1 - f) + (row(hi)[s] ?? 0) * f;
  return out;
}

/**
 * Target shares of the stages of `type` in percent (index 0 = stage 1) at the population of its own type (AP-48, X23):
 * - R/Co types: the C01 table; R§ carried onto it by its thresholds (`mapPopulation`);
 * - Cs types: stage 1 by the Cs anchors (100 → 64 % at 5 376 → 40 % at 125 267), stage 8 a quarter of R/Co's (5 % at
 *   125 267 against 20 %), the stages between in R/Co's proportions;
 * - industry (1–3): stage 3 by its anchors (1 % at 2 447 … 70 % at 125 267), stage 2 the rest's share past stage 1 of
 *   R/Co at the carried population;
 * - a farm: stage 1 only.
 * Stages the thresholds have not opened may get a small share between rows; `stageOpen` decides those.
 */
export function targetShares(type: DeveloperType, population: number): number[] {
  const key = DEV.types[type].thresholds;
  const out = emptyStageRow();
  if (key === null) {
    out[0] = 100;
    return out;
  }
  const { family, table, onto } = FAMILY[key];
  const p = mapPopulation(table, onto, population);
  if (family === 'rco') return rcoShares(mapPopulation(onto, BASE, p));
  if (family === 'cs') {
    const r = rcoShares(mapPopulation(onto, BASE, p));
    const lastRow = ST.sharesRCo[ST.sharesRCo.length - 1]![1];
    const s8 = (r[7]! * ST.csAnchors.stage8At125267) / (lastRow[7] ?? 1);
    let s1 = piecewise(ST.csAnchors.stage1, p);
    const middle = r.slice(1, 7).reduce((a, b) => a + b, 0);
    if (middle <= 0) s1 = 100 - s8;
    out[0] = s1;
    for (let s = 1; s < 7; s++) out[s] = middle > 0 ? (r[s]! * (100 - s1 - s8)) / middle : 0;
    out[7] = s8;
    return out;
  }
  const s3 = p >= (onto[1] ?? Infinity) ? piecewise(ST.industryStage3, p) : 0;
  const r = rcoShares(mapPopulation(onto, BASE.slice(0, onto.length), p));
  const s2 = p >= (onto[0] ?? Infinity) ? (100 - s3) * (1 - r[0]! / 100) : 0;
  out[0] = 100 - s2 - s3;
  out[1] = s2;
  out[2] = s3;
  return out;
}

/** Buildings of each type by stage (active and under construction), and their totals: what the shares count. */
export interface TypeCensus {
  stages: PerType<number[]>;
  total: PerType<number>;
}

/** The census of the state's R/C/I buildings (abandoned ones count for no type). */
export function censusOf(state: Pick<GameState, 'buildings'>): TypeCensus {
  const stages = perType(() => emptyStageRow());
  const total = perType(() => 0);
  for (const b of state.buildings) {
    if (b.state === 'abandoned' || b.developer === 'none') continue;
    const row = stages[b.developer];
    row[b.stage - 1] = (row[b.stage - 1] ?? 0) + 1;
    total[b.developer] += 1;
  }
  return { stages, total };
}

/** The census after a building of `type` moves from stage `from` (0: it did not count) to `to` (0: it stops counting). */
export function moveInCensus(census: TypeCensus, from: { type: DeveloperType; stage: number } | null, to: { type: DeveloperType; stage: number } | null): void {
  if (from) {
    census.stages[from.type][from.stage - 1]! -= 1;
    census.total[from.type] -= 1;
  }
  if (to) {
    census.stages[to.type][to.stage - 1] = (census.stages[to.type][to.stage - 1] ?? 0) + 1;
    census.total[to.type] += 1;
  }
}

/** Share of `stage` among the buildings of `type`, percent (0 without buildings). */
export function stageShare(census: TypeCensus, type: DeveloperType, stage: number): number {
  const total = census.total[type];
  return total > 0 ? (100 * (census.stages[type][stage - 1] ?? 0)) / total : 0;
}

/** Why a type cannot have a building at `stage` yet: the threshold of its population, or a stage already at its share. */
export type StageGate = { code: 'stage_threshold'; value: number; required: number } | { code: 'stage_share'; value: number; required: number };

/**
 * Whether `type` may build (or grow a building into) `stage` (GAME_DESIGN proto-5 §4): its own population reached the
 * stage's threshold, and the stage is still below its target share — the developer keeps the shares (research 03,
 * C01 p. 109–113). Stage 1 is always open; its share does not stop new buildings (they appear at stage 1 and grow,
 * AP-48: so stage 1 never holds a city back). `null` when it may.
 */
export function stageGate(type: DeveloperType, stage: number, population: number, census: TypeCensus): StageGate | null {
  if (stage <= 1) return null;
  const threshold = stageThreshold(type, stage);
  if (population < threshold) return { code: 'stage_threshold', value: population, required: threshold };
  const target = targetShares(type, population)[stage - 1] ?? 0;
  const share = stageShare(census, type, stage);
  return share < target ? null : { code: 'stage_share', value: share, required: target };
}

// ---------------------------------------------------------------- desirability and occupancy

/**
 * Desirability of tile `i` for `type` (GAME_DESIGN proto-5 §7). The bridge until P5-05 (DECISIONS P5-D17): proto-3's
 * desirability of the tile's zone — the same for every type of a zone.
 */
export function typeDesirability(state: GameState, i: TileIndex, _type: DeveloperType): number {
  return state.world.desirability[i] ?? 0;
}

/** Desirability of a building's lot for `type` (default: its own): at its anchor tile, as proto-3's growth read it. */
export function buildingDesirability(state: GameState, b: Pick<Building, 'x' | 'y' | 'developer'>, type?: DeveloperType): number {
  const t = type ?? (b.developer === 'none' ? null : b.developer);
  const i = b.y * state.world.width + b.x;
  return t === null ? (state.world.desirability[i] ?? 0) : typeDesirability(state, i, t);
}

/**
 * Occupancy of a building at desirability `d` for its type (BALANCE §13 P: proportional to desirability; AP-55, DECISIONS
 * P5-D21): `d / occupancy.full`, 100 % from 80 up; under `minShare` (30 %, desirability below 24) the building empties.
 */
export function occupancyShare(d: number): number {
  return Math.min(1, Math.max(0, d / OCC.full));
}

/** Residents (R) or occupied jobs (C, I) of an active building at occupancy `share`: its capacity × the share, whole. */
export function occupantsOf(b: StagedBuilding, share: number): number {
  return Math.round(capacityOf(b) * share);
}

/** Whether a building whose type finds its lot this desirable empties: under 30 % full (BALANCE §10 P + E). */
export function tooEmpty(d: number): boolean {
  return occupancyShare(d) < OCC.minShare;
}

/** Days a new building does not empty for (research 03: `Lot Developer Stay New Time`, E?). */
export function isNew(state: Pick<GameState, 'tick'>, b: Pick<Building, 'bornAt'>): boolean {
  return state.tick - b.bornAt < OCC.newGraceDays;
}

// ---------------------------------------------------------------- choice

/** A candidate type and the weight of its choice (its demand). */
export interface TypeCandidate {
  type: DeveloperType;
  weight: number;
}

/**
 * The type a draw `u` in [0, 1) picks among `candidates` with a chance proportional to their weights (research 03,
 * C01 p. 117: the larger the demand, the larger the chance); the first one when every weight is 0.
 */
export function pickType(candidates: readonly TypeCandidate[], u: number): DeveloperType | null {
  if (candidates.length === 0) return null;
  const sum = candidates.reduce((a, c) => a + Math.max(0, c.weight), 0);
  if (sum <= 0) return candidates[0]!.type;
  let x = u * sum;
  for (const c of candidates) {
    x -= Math.max(0, c.weight);
    if (x < 0) return c.type;
  }
  return candidates[candidates.length - 1]!.type;
}
