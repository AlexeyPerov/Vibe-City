// The shape of a desirability term (GAME_DESIGN proto-3 §8, P3-08; AP-11): a factor's value is 0 at its
// `tolerance` and moves linearly with one slope on both sides — down to the zone's least (−minus) at `bad`, up
// towards its most (+plus) as far on the other side — and stays flat beyond. SC4 gives each factor's most and
// least per type of developer (BALANCE §13 P) and «a tolerance threshold of the type» without its value; the
// points are ours (`desirability.curves`). One slope keeps a clean, quiet lot from taking the whole SC4 bonus
// at once: the most is reached only twice as far below the tolerance as the least above it. Pure numbers:
// fields.ts, social-field.ts, waste-effects.ts and the inspector read these, so a term is one expression.

import { BALANCE } from '../config/balance.ts';
import type { ZoneKey } from '../types.ts';

const D = BALANCE.desirability;

/**
 * Where a factor's term is 0 and where it reaches the least: `bad` above `tolerance` for a nuisance (air,
 * crime, garbage), below it for an indicator (health, education).
 */
export interface TermCurve {
  readonly tolerance: number;
  readonly bad: number;
}

/**
 * The term of value `v` on `curve`: `−minus · t` towards `bad`, `+plus · t` the other way, where `t` is the
 * distance from the tolerance in units of `|bad − tolerance|`, at most 1 (both `plus` and `minus` ≥ 0).
 */
export function curveTerm(v: number, curve: TermCurve, plus: number, minus: number): number {
  const { tolerance, bad } = curve;
  if (v === tolerance || bad === tolerance) return 0;
  const t = (v - tolerance) / (bad - tolerance);
  if (t > 0) return minus === 0 ? 0 : -minus * Math.min(1, t);
  return plus === 0 ? 0 : plus * Math.min(1, -t);
}

/** Factors with a curve (`desirability.curves`). */
export type CurveFactor = keyof typeof D.curves;

/** The term of `factor` at value `v` for a tile with the weights of `zone` (BALANCE §13 ranges of R§§ / Cs§§ / IM). */
export function factorTerm(factor: CurveFactor, zone: ZoneKey, v: number): number {
  const range = D.range[zone][factor];
  return curveTerm(v, D.curves[factor], range.plus, range.minus);
}

/**
 * The garbage term (≤ 0) of `excess` units of street waste above the harmless backlog for a tile with the weights
 * of `zone`: 0 when clean, the zone's whole minus from `curves.garbage.bad` units (P3-09 replaces the source).
 */
export function garbageTerm(zone: ZoneKey, excess: number): number {
  return excess > 0 ? factorTerm('garbage', zone, excess) : 0;
}
