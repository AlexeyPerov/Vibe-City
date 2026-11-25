// What crime, health, education and street waste do to desirability (GAME_DESIGN proto-3 §8, §13, P3-08, P3-09;
// proto-2 §3.3, §5.1, P2-06, P2-D21). Crime, health and education read the tile's district: the mean over the
// footprint tiles of buildings within Chebyshev `desirability.district`, so police and schools help a district —
// homes and the lots around them — not only the buildings they serve. Each term follows its SC4 curve
// (`factorTerm`, desirability-curves.ts, AP-11) between the zone's most and least (BALANCE §13: R§§, Cs§§, IM):
// - crime (of active R/C/I, as `cityCrime` gives it: bred by homes, suppressed by the police field, P3-05):
//   + below the tolerance, − above; R and C ±50, I ±25;
// - health, education (of active R): + above the neutral value of new homes, − below; R ±8 and ±20, C and I none;
// - garbage (P3-09): the street backlog above the harmless one at the tile itself — of the R/C/I building on it
//   (any state; every tile of its footprint) plus a street pile there — not a district mean (BALANCE §16 P «по
//   количеству мусора на клетке, а не по радиусу»): 0 when clean, down to −50 (R, C) or −5 (I); not ramped, the
//   threshold per building lets a small town build collection.
// The landfill NIMBY is not here: it shares the parks' Res / Com sum (fields.ts, `landfillTerm`).
// No building of the kind in the district: the term is 0 (nobody lives or works there to judge). Negative
// crime, health and education terms are scaled by the population ramp (0 up to 1 000 residents, full from
// 5 000: `desirability.shortageRamp`); bonuses always apply.
//
// Derived (ARCHITECTURE §2): a pure function of buildings, layers, funding, stats and the waste store.
// Desirability (saved) is what growth reads, so recomputing after a load changes nothing.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type ZoneKey } from '../types.ts';
import type { SummedArea } from '../world/summed-area.ts';
import { factorTerm, garbageTerm } from './desirability-curves.ts';
import { cityCrime } from './social.ts';
import { streetWastePressure } from './waste-effects.ts';

const D = BALANCE.desirability;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Share of shortage penalties at `population` residents: 0 up to `shortageRamp.from`, 1 from `to`. */
export function penaltyRamp(population: number): number {
  const { from, to } = D.shortageRamp;
  return clamp((population - from) / (to - from), 0, 1);
}

/** Factor of shortage penalties now: the population ramp. */
export function shortageFactor(state: Pick<GameState, 'stats'>): number {
  return penaltyRamp(state.stats.population);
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
  /** Active R/C/I footprint tiles: crime. */
  crime: Mean | null;
  /**
   * Units of street waste above the harmless backlog at each tile: of the R/C/I building on it (any state, its
   * whole footprint) plus a street pile there; `null` while nothing is over the threshold.
   */
  waste: Float64Array | null;
  /** `shortageFactor` of the moment. */
  factor: number;
  /** Map width (rows of `waste`). */
  width: number;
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

/** Prepares the social terms of every tile from the state and the police field of the moment (crime). */
export function socialInputs(state: GameState): SocialInputs {
  const { world } = state;
  const { width, height } = world;
  const size = width * height;
  let homes: Tables | null = null;
  let crime: Tables | null = null;
  let waste: Float64Array | null = null;
  const crimes = cityCrime(state, undefined, false).byId;
  for (const b of state.buildings) {
    if (!isZoneKey(b.kind)) continue;
    const excess = streetWastePressure(b.waste).excess;
    if (excess > 0) {
      const at = (waste ??= new Float64Array(size));
      for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) at[y * width + x] = (at[y * width + x] ?? 0) + excess;
    }
    if (b.state !== 'active') continue;
    if (b.kind === 'R') (homes ??= new Tables(width, height, 2)).stamp(b.x, b.y, b.w, b.h, b.health, b.education);
    (crime ??= new Tables(width, height, 1)).stamp(b.x, b.y, b.w, b.h, crimes.get(b.id) ?? 0);
  }
  for (const p of state.waste.street) {
    const excess = streetWastePressure(p.amount).excess;
    if (excess === 0) continue;
    const at = (waste ??= new Float64Array(size));
    at[p.tile] = (at[p.tile] ?? 0) + excess;
  }
  return {
    homes: homes ? (homes as Tables).mean() : null,
    crime: crime ? (crime as Tables).mean() : null,
    waste,
    factor: shortageFactor(state),
    width,
  };
}

/** The social part of a tile's desirability (see the header); `socialTermsAt` returns their sum. */
export interface SocialTerms {
  crime: number;
  health: number;
  education: number;
  garbage: number;
}

export function emptySocialTerms(): SocialTerms {
  return { crime: 0, health: 0, education: 0, garbage: 0 };
}

/**
 * The square window of radius `D.district` around a tile, clipped to the map, as the four corner offsets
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

/** A negative term scaled by the population ramp `f`; a positive one as it is. */
function ramped(term: number, f: number): number {
  return term < 0 ? (f === 0 ? 0 : term * f) : term;
}

/** Writes the social terms of tile (x, y) with the weights of `zone` into `out`; returns their sum. */
export function socialTermsAt(inp: SocialInputs, x: number, y: number, zone: ZoneKey, out: SocialTerms): number {
  const f = inp.factor;
  let health = 0;
  let education = 0;
  let crime = 0;
  const any = inp.homes ?? inp.crime;
  if (any) setWindow(any, x, y, D.district);
  const homes = inp.homes;
  const n = homes && zone === 'R' ? windowSum(homes.count) : 0;
  if (homes && n > 0) {
    health = ramped(factorTerm('health', zone, windowSum(homes.values[0]!) / n), f);
    education = ramped(factorTerm('education', zone, windowSum(homes.values[1]!) / n), f);
  }
  const m = inp.crime ? windowSum(inp.crime.count) : 0;
  if (inp.crime && m > 0) crime = ramped(factorTerm('crime', zone, windowSum(inp.crime.values[0]!) / m), f);
  out.crime = crime;
  out.health = health;
  out.education = education;
  out.garbage = inp.waste ? garbageTerm(zone, inp.waste[y * inp.width + x] ?? 0) : 0;
  return out.crime + out.health + out.education + out.garbage;
}
