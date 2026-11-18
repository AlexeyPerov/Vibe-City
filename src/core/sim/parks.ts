// Parks (GAME_DESIGN proto-2 §2; the eight park kinds of proto-3, GAME_DESIGN proto-3 §2): a working park
// raises the desirability of the R/C tiles around it. Until P3-08 brings the SC4 Res / Com effects, each
// kind has a proto-2 bonus and reach (`bridge.parkBonus`, catalog `reach`; DECISIONS P3-D09). The effect is derived (ARCHITECTURE proto-2 §2): a pure function of the buildings, road
// access and parks funding, never saved and never touching the RNG. fields.ts adds it to desirability
// as the `parks` term; `refreshParkEffect` (fields.ts) applies a change at once — a park finished,
// bulldozed, cut off from the roads or unfunded — without the rest of the month close.
//
// Per tile: Σ over working parks of `bonus · min(1, (reach + 1 − d) / reach)` for `d ≤ reach`, where
// `d` is the Chebyshev distance from the nearest footprint tile, so every park counts once, a 2×2 too.
// The sum is capped at `parks.cap`, then scaled by parks funding and by the share of the tile's zone
// (industry gets none). Upkeep does not depend on any of this: a park costs while it stands (P2-03).

import { BALANCE } from '../config/balance.ts';
import { kindsOfRole, placeableSpec } from '../config/civic.ts';
import type { FacilityStatus } from '../contracts.ts';
import type { GameState } from '../state.ts';
import type { CivicKind, ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { hasRoadAccess } from './growth-rules.ts';

const PK = BALANCE.parks;

export type ParkKind = Extract<CivicKind, 'lawn' | 'park' | 'playground' | 'square' | 'green' | 'plaza' | 'large_park' | 'large_plaza'>;
/** The park kinds in catalog order (the `parks` role). */
export const PARK_KINDS: readonly ParkKind[] = kindsOfRole('parks') as ParkKind[];

export function isParkKind(kind: string): kind is ParkKind {
  return (PARK_KINDS as readonly string[]).includes(kind);
}

/** Proto-2 bonus of a park kind next to its footprint (desirability points; the bridge until P3-08). */
export function parkBonusOf(kind: ParkKind): number {
  return BALANCE.bridge.parkBonus[kind];
}

export type ParkBuilding = Building & { kind: ParkKind };

export function isParkBuilding(b: Building): b is ParkBuilding {
  return isParkKind(b.kind);
}

/** Why a park does or does not work (a subset of the facility statuses of the contracts). */
export type ParkStatus = Extract<FacilityStatus, 'working' | 'construction' | 'no_road' | 'unfunded'>;

/**
 * Whether a park works now and, if not, the first reason: still being built, no road connected to the
 * highway within reach of its footprint (the access rule of zone buildings), or parks funding at 0.
 */
export function parkStatus(state: GameState, b: ParkBuilding): ParkStatus {
  if (b.state !== 'active') return 'construction';
  if (!hasRoadAccess(state, b)) return 'no_road';
  if (state.economy.funding.parks <= 0) return 'unfunded';
  return 'working';
}

/** Working parks in id order (the building table order). */
export function workingParks(state: GameState): ParkBuilding[] {
  const parks: ParkBuilding[] = [];
  for (const b of state.buildings) if (isParkBuilding(b) && parkStatus(state, b) === 'working') parks.push(b);
  return parks;
}

/**
 * Whether parks funding changes the park effect now: a finished park with road access exists (working,
 * or unfunded at 0%). `setFunding` for parks refreshes desirability only then.
 */
export function fundingMovesParks(state: GameState): boolean {
  return state.buildings.some((b) => isParkBuilding(b) && b.state === 'active' && hasRoadAccess(state, b));
}

/** Ids of the working parks, ascending: equal lists mean an equal park effect at the same funding. */
export function workingParkIds(state: GameState): number[] {
  return workingParks(state).map((b) => b.id);
}

/** Chebyshev distance from tile (x, y) to the nearest tile of the footprint (0 on it). */
export function footprintDistance(b: Pick<Building, 'x' | 'y' | 'w' | 'h'>, x: number, y: number): number {
  const right = b.x + b.w - 1;
  const bottom = b.y + b.h - 1;
  const dx = x < b.x ? b.x - x : x > right ? x - right : 0;
  const dy = y < b.y ? b.y - y : y > bottom ? y - bottom : 0;
  return Math.max(dx, dy);
}

/**
 * What one park of `kind` adds at distance `d` from its footprint, before the cap and funding: the full
 * bonus next to it, falling linearly to 0 just past the radius (one step of `bonus / radius` a tile).
 */
export function parkBonusAt(kind: ParkKind, d: number): number {
  const { reach: radius } = placeableSpec(kind);
  if (d > radius) return 0;
  const bonus = parkBonusOf(kind);
  // Multiply first: whole balance numbers give exact steps (8, 6, 4, 2 for a park).
  return radius === 0 ? bonus : Math.min(bonus, (bonus * (radius + 1 - d)) / radius);
}

/** Share of the park effect a tile gets by the zone whose desirability weights it uses (I: none). */
export function parkShare(zone: ZoneKey): number {
  return PK.zoneShare[zone];
}

/** Adds the bonus of one park to every tile it reaches (clipped to the map). */
function stampPark(field: Float64Array, width: number, height: number, b: ParkBuilding): void {
  const { reach: radius } = placeableSpec(b.kind);
  for (let y = Math.max(0, b.y - radius); y <= Math.min(height - 1, b.y + b.h - 1 + radius); y++) {
    for (let x = Math.max(0, b.x - radius); x <= Math.min(width - 1, b.x + b.w - 1 + radius); x++) {
      const i = y * width + x;
      field[i] = (field[i] ?? 0) + parkBonusAt(b.kind, footprintDistance(b, x, y));
    }
  }
}

/**
 * The park effect of every tile for a zone share of 1: the sum over working parks, capped at
 * `parks.cap`, times parks funding. `null` when no park works (nothing to add, nothing allocated).
 */
export function parkField(state: GameState): Float64Array | null {
  const parks = workingParks(state);
  if (parks.length === 0) return null;
  const { width, height } = state.world;
  const field = new Float64Array(width * height);
  for (const b of parks) stampPark(field, width, height, b);
  const funding = state.economy.funding.parks;
  for (let i = 0; i < field.length; i++) {
    const sum = field[i] ?? 0;
    if (sum > 0) field[i] = parkTerm(sum, funding);
  }
  return field;
}

/**
 * The park effect of a tile for a zone share of 1 from the sum of the bonuses that reach it: capped at
 * `parks.cap`, times parks funding (`funding` in percent). `parkField`, `parkEffectAt` and the placement
 * preview (`placement-effects.ts`) use this one expression.
 */
export function parkTerm(sum: number, funding: number): number {
  return sum > 0 ? Math.min(PK.cap, sum) * (funding / 100) : 0;
}

/** One working park that reaches a tile and what it adds there before the cap and funding. */
export interface ParkContribution {
  id: number;
  kind: ParkKind;
  /** Chebyshev distance from the nearest footprint tile. */
  distance: number;
  bonus: number;
}

/** How the park effect of tile (x, y) adds up (inspector, tests): the same terms as `parkField`. */
export interface ParkEffect {
  /** Working parks within reach, in id order. */
  contributions: ParkContribution[];
  /** Σ bonus of the contributions. */
  sum: number;
  /** min(sum, `parks.cap`) times parks funding: the value of `parkField` at the tile. */
  value: number;
}

export function parkEffectAt(state: GameState, x: number, y: number): ParkEffect {
  const contributions: ParkContribution[] = [];
  let sum = 0;
  for (const b of workingParks(state)) {
    const distance = footprintDistance(b, x, y);
    const bonus = parkBonusAt(b.kind, distance);
    if (bonus <= 0) continue;
    contributions.push({ id: b.id, kind: b.kind, distance, bonus });
    sum += bonus;
  }
  const value = parkTerm(sum, state.economy.funding.parks);
  return { contributions, sum, value };
}
