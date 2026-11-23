// What services, social indicators and waste do to desirability (GAME_DESIGN proto-2 §3.3, §5.1, §5.3;
// P2-06, P2-D21). A tile reads its neighbourhood: the mean over the footprint tiles of buildings
// within Chebyshev `social.effects.radius`, so a police station helps a district — homes and the lots
// around them — not only the buildings it serves. Terms by the tile's zone weights (no zone: R):
// - health, education (of active R): a bonus above `neutral` up to the effect at 100, a penalty below
//   it down to the negative effect at 0;
// - crime, fire risk (of active R/C/I): `value / 100` of the (negative) effect — crime as `cityCrime`
//   gives it (bred by homes, suppressed by the police field, proto-3 P3-05), fire risk as `fireRiskOf`
//   (flammability against the fire field, P3-06). Fire risk here leaves street waste out — waste has its
//   own term, so one backlog is not charged twice;
// - waste: street backlog pressure of R/C/I buildings (any state) and street piles, by
//   `streetWastePressure` — not ramped, the threshold per building lets a small town build collection;
// - socialCap: bonuses together at most `maxBonus`, penalties together at least `maxPenalty`;
// - landfill: the nuisance of the nearest landfill tile within its radius, falling linearly (R and C).
// Shortage penalties (negative health, education, crime and fire terms) are scaled by the population
// ramp (0 up to 1 000 residents, full from 5 000); bonuses always apply.
//
// Derived (ARCHITECTURE §2): a pure function of buildings, layers, funding, stats and the waste store.
// Desirability (saved) is what growth reads, so recomputing after a load changes nothing.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, ZoneType, type ZoneKey } from '../types.ts';
import { squareSum, summedArea, type SummedArea } from '../world/summed-area.ts';
import { coverageField, footprintStrength } from './coverage-field.ts';
import { fireRiskOf, flammabilityOf } from './fires.ts';
import { ordinanceFactor } from './ordinances.ts';
import { cityCrime } from './social.ts';
import { streetWastePressure } from './waste-effects.ts';

const S = BALANCE.social;
const E = S.effects;
const L = BALANCE.waste.landfill.desirability;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Share of shortage penalties at `population` residents: 0 up to `penaltyRamp.from`, 1 from `to`. */
export function penaltyRamp(population: number): number {
  const { from, to } = E.penaltyRamp;
  return clamp((population - from) / (to - from), 0, 1);
}

/** Factor of shortage penalties now: the population ramp. */
export function shortageFactor(state: Pick<GameState, 'stats'>): number {
  return penaltyRamp(state.stats.population);
}

/**
 * Term of an indicator 0..max around `neutral`: `effect` at max, `−effect` at 0, linear on each side.
 */
export function indicatorTerm(value: number, neutral: number, effect: number): number {
  if (effect === 0 || value === neutral) return 0;
  return value > neutral ? (effect * (value - neutral)) / (S.max - neutral) : (effect * (value - neutral)) / neutral;
}

/** Term of a risk 0..100: `effect` (≤ 0) times its share. */
export function riskTerm(value: number, effect: number): number {
  return effect === 0 || value === 0 ? 0 : (effect * value) / 100;
}

type Effects = { readonly R: number; readonly C: number };

function effectOf(table: Effects, zone: ZoneKey): number {
  return zone === 'I' ? 0 : table[zone];
}

/** Landfill nuisance reaches R and C. */
function landfillShare(zone: ZoneKey): number {
  return zone === 'I' ? 0 : 1;
}

/**
 * Chebyshev distance from (x, y) to the nearest landfill tile of `landfill` (a summed-area table of
 * landfill tiles) within the nuisance radius; −1 when none is that close.
 */
export function landfillDistance(landfill: SummedArea, x: number, y: number): number {
  for (let d = 0; d <= L.radius; d++) if (squareSum(landfill, x, y, d) !== 0) return d;
  return -1;
}

/**
 * The landfill term of desirability (≤ 0) on a tile with the weights of `zone` whose nearest landfill
 * tile is `d` tiles away (Chebyshev; −1: none within the radius): the penalty next to it, falling linearly.
 */
export function landfillNuisanceAt(zone: ZoneKey, d: number): number {
  if (d < 0 || d > L.radius || landfillShare(zone) === 0) return 0;
  return (L.penalty * landfillShare(zone) * (L.radius + 1 - d)) / (L.radius + 1);
}

/** A neighbourhood mean: the sum of values and the number of tiles that carry one. */
interface Mean {
  count: SummedArea;
  values: SummedArea[];
}

/** Everything the social terms need, prepared once per desirability recompute. */
export interface SocialInputs {
  /** Active R footprint tiles: health, education. */
  homes: Mean | null;
  /** Active R/C/I footprint tiles: crime, fire risk (without street waste). */
  risks: Mean | null;
  /** R/C/I footprint tiles (any state) and street piles: desirability pressure of the backlog. */
  waste: Mean | null;
  /** Landfill tiles. */
  landfill: SummedArea | null;
  /** `shortageFactor` of the moment. */
  factor: number;
}

/**
 * Summed-area tables built in place: values are stamped at their cell of the `(width + 1) × (height + 1)`
 * buffer, then `prefix` turns the buffer into the table (one allocation per table, no separate grid).
 */
class Tables {
  readonly width: number;
  readonly height: number;
  readonly bufs: Float64Array[];
  constructor(width: number, height: number, n: number) {
    this.width = width;
    this.height = height;
    this.bufs = Array.from({ length: n + 1 }, () => new Float64Array((width + 1) * (height + 1)));
  }

  /** Adds 1 to the count and `v0`, `v1` to the values on every tile of the rectangle. */
  stamp(x0: number, y0: number, w: number, h: number, v0: number, v1 = 0): void {
    const stride = this.width + 1;
    const [count, a, b] = this.bufs;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y + 1) * stride + x + 1;
        count![i]! += 1;
        a![i]! += v0;
        if (b) b[i]! += v1;
      }
    }
  }

  mean(): Mean {
    const tables = this.bufs.map((buf) => prefix(this.width, this.height, buf));
    return { count: tables[0]!, values: tables.slice(1) };
  }
}

function prefix(width: number, height: number, sums: Float64Array): SummedArea {
  const stride = width + 1;
  for (let y = 0; y < height; y++) {
    const above = y * stride;
    const here = above + stride;
    let row = 0;
    for (let x = 1; x <= width; x++) {
      row += sums[here + x]!;
      sums[here + x] = sums[above + x]! + row;
    }
  }
  return { width, height, sums };
}

/** Prepares the social terms of every tile from the state and the police and fire fields of the moment. */
export function socialInputs(state: GameState): SocialInputs {
  const { world } = state;
  const { width, height } = world;
  const size = width * height;
  const free = BALANCE.waste.street.freePerBuilding;
  // The waste mean exists once anything is over the threshold; clean buildings count as clean tiles.
  const waste =
    state.buildings.some((b) => b.waste > free && isZoneKey(b.kind)) || state.waste.street.some((p) => p.amount > free)
      ? new Tables(width, height, 1)
      : null;
  let homes: Tables | null = null;
  let risks: Tables | null = null;
  const crimes = cityCrime(state).byId;
  const fire = coverageField(state, 'fire');
  const ordinance = ordinanceFactor(state, 'flammability');
  for (const b of state.buildings) {
    if (!isZoneKey(b.kind)) continue;
    if (waste) waste.stamp(b.x, b.y, b.w, b.h, b.waste > free ? streetWastePressure(b.waste).desirability : 0);
    if (b.state !== 'active') continue;
    if (b.kind === 'R') (homes ??= new Tables(width, height, 2)).stamp(b.x, b.y, b.w, b.h, b.health, b.education);
    const crime = crimes.get(b.id) ?? 0;
    const risk = fireRiskOf(flammabilityOf(state, b, { waste: false, ordinance }), footprintStrength(fire, b));
    (risks ??= new Tables(width, height, 2)).stamp(b.x, b.y, b.w, b.h, crime, risk);
  }
  if (waste) {
    for (const p of state.waste.street) waste.stamp(p.tile % width, Math.floor(p.tile / width), 1, 1, streetWastePressure(p.amount).desirability);
  }
  let landfill: SummedArea | null = null;
  const { zone } = world;
  let cells: Uint8Array | null = null;
  for (let i = 0; i < size; i++) if (zone[i] === ZoneType.Landfill) (cells ??= new Uint8Array(size))[i] = 1;
  if (cells) landfill = summedArea(width, height, cells);
  return {
    homes: homes ? (homes as Tables).mean() : null,
    risks: risks ? (risks as Tables).mean() : null,
    waste: waste ? waste.mean() : null,
    landfill,
    factor: shortageFactor(state),
  };
}

/** The social part of a tile's desirability (see the header); `total` is their sum. */
export interface SocialTerms {
  health: number;
  education: number;
  crime: number;
  fireRisk: number;
  waste: number;
  /** ≤ 0: what the common caps take off the terms above. */
  socialCap: number;
  landfill: number;
}

export function emptySocialTerms(): SocialTerms {
  return { health: 0, education: 0, crime: 0, fireRisk: 0, waste: 0, socialCap: 0, landfill: 0 };
}

/**
 * The square window of radius `E.radius` around a tile, clipped to the map, as the four corner offsets
 * into a summed-area table: every table of one recompute has the same size, so a tile computes them once.
 */
const win = { a: 0, b: 0, c: 0, d: 0 };

function setWindow(m: Mean, x: number, y: number, r: number): void {
  const { width, height } = m.count;
  const left = Math.max(0, x - r);
  const top = Math.max(0, y - r);
  const right = Math.min(width - 1, x + r);
  const bottom = Math.min(height - 1, y + r);
  const stride = width + 1;
  win.a = (bottom + 1) * stride + right + 1;
  win.b = top * stride + right + 1;
  win.c = (bottom + 1) * stride + left;
  win.d = top * stride + left;
}

function windowSum(t: SummedArea): number {
  const s = t.sums;
  return (s[win.a] ?? 0) - (s[win.b] ?? 0) - (s[win.c] ?? 0) + (s[win.d] ?? 0);
}

/** Writes the social terms of tile (x, y) with the weights of `zone` into `out`; returns their sum. */
export function socialTermsAt(inp: SocialInputs, x: number, y: number, zone: ZoneKey, out: SocialTerms): number {
  const r = E.radius;
  const f = inp.factor;
  let health = 0;
  let education = 0;
  let crime = 0;
  let fireRisk = 0;
  let waste = 0;
  const any = inp.homes ?? inp.risks ?? inp.waste;
  if (any) setWindow(any, x, y, r);
  if (zone !== 'I') {
    const homes = inp.homes;
    const n = homes ? windowSum(homes.count) : 0;
    if (homes && n > 0) {
      health = indicatorTerm(windowSum(homes.values[0]!) / n, S.neutral.health, effectOf(E.health, zone));
      education = indicatorTerm(windowSum(homes.values[1]!) / n, S.neutral.education, effectOf(E.education, zone));
    }
    const risks = inp.risks;
    const m = risks ? windowSum(risks.count) : 0;
    if (risks && m > 0) {
      crime = riskTerm(windowSum(risks.values[0]!) / m, effectOf(E.crime, zone));
      fireRisk = riskTerm(windowSum(risks.values[1]!) / m, effectOf(E.fireRisk, zone));
    }
    // Shortage penalties follow the population ramp; bonuses do not.
    if (health < 0) health = f === 0 ? 0 : health * f;
    if (education < 0) education = f === 0 ? 0 : education * f;
    if (crime < 0) crime = f === 0 ? 0 : crime * f;
    if (fireRisk < 0) fireRisk = f === 0 ? 0 : fireRisk * f;
  }
  if (inp.waste) {
    const n = windowSum(inp.waste.count);
    if (n > 0) waste = windowSum(inp.waste.values[0]!) / n;
  }
  out.health = health;
  out.education = education;
  out.crime = crime;
  out.fireRisk = fireRisk;
  out.waste = waste;
  const bonus = (health > 0 ? health : 0) + (education > 0 ? education : 0);
  const penalty = (health < 0 ? health : 0) + (education < 0 ? education : 0) + crime + fireRisk + waste;
  out.socialCap = Math.min(bonus, E.maxBonus) - bonus + (Math.max(penalty, E.maxPenalty) - penalty);
  out.landfill = inp.landfill && landfillShare(zone) > 0 ? landfillNuisanceAt(zone, landfillDistance(inp.landfill, x, y)) : 0;
  return out.health + out.education + out.crime + out.fireRisk + out.waste + out.socialCap + out.landfill;
}
