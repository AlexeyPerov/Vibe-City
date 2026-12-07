// Parks (GAME_DESIGN proto-3 §9, P3-08; BALANCE §24): the eight park kinds of the catalog lift the desirability of
// the lots around them — the SC4 Res effect lifts homes (R), the Com effect shops (C), industry gets nothing until
// proto-5's high-tech. Each effect puts its catalog strength on every tile of the park's footprint and falls
// linearly to 0 at its radius from the footprint's edge (the rule of air, air.ts: Euclidean between tile centres,
// the tile next to the footprint is 1 away). The effects of all working parks add up per tile and zone, the sum
// is capped (`parks.cap`: R 24, C 20), then scaled by parks funding (`funding / 100`). Parks funding below
// `parks.neglectedBelow` (60 %) makes them look neglected (`parksNeglected`, drawn by P3-12).
//
// A park works when it is finished, has road access (the rule of zone buildings) and parks funding is above 0
// (`parkStatus`). Its air (cleaning, negative) is air.ts's and counts once it is finished, road or not.
//
// Derived (ARCHITECTURE proto-2 §2): a pure function of the buildings, road access and parks funding, never saved
// and never touching the RNG. fields.ts adds it to desirability as the `parks` term; `refreshParkEffect`
// (fields.ts) applies a change at once — a park finished, bulldozed, cut off from the roads or unfunded —
// without the rest of the month close. Upkeep does not depend on any of this: a park costs while it stands.

import { BALANCE } from '../config/balance.ts';
import type { ParkEffect } from '../config/balance-proto3.ts';
import { kindsOfRole, placeableSpec } from '../config/civic.ts';
import type { FacilityStatus } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { zoneKeyOf, type CivicKind, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { edgeDistance, edgeFalloff, stampEdgeSource } from './edge-field.ts';
import { hasRoadAccess } from './growth-rules.ts';

const PK = BALANCE.parks;

export type ParkKind = Extract<CivicKind, 'lawn' | 'park' | 'playground' | 'square' | 'green' | 'plaza' | 'large_park' | 'large_plaza' | 'beach'>;
/** The park kinds in catalog order (the `parks` role). */
export const PARK_KINDS: readonly ParkKind[] = kindsOfRole('parks') as ParkKind[];

export function isParkKind(kind: string): kind is ParkKind {
  return (PARK_KINDS as readonly string[]).includes(kind);
}

/** The zones a park lifts: R by its Res effect, C by its Com effect. */
export type ParkZone = Extract<ZoneKey, 'R' | 'C'>;
export const PARK_ZONES: readonly ParkZone[] = ['R', 'C'];

const NO_EFFECT: ParkEffect = { strength: 0, radius: 0 };

/** The SC4 effect of a park kind on the lots of `zone` (BALANCE §24): Res on R, Com on C, nothing on I. */
export function parkEffectOf(kind: ParkKind, zone: ZoneKey): ParkEffect {
  const effect = placeableSpec(kind).parkEffect;
  if (!effect || zone === 'I') return NO_EFFECT;
  return zone === 'R' ? effect.res : effect.com;
}

/** The most the parks together add to a lot of `zone` before funding (`parks.cap`: R 24, C 20, I 0). */
export function parkCap(zone: ZoneKey): number {
  return PK.cap[zone];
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

/** Parks funding below which parks look neglected (BALANCE §24 P: under 60 %); the drawing is P3-12's. */
export function isNeglectedFunding(funding: number): boolean {
  return funding < PK.neglectedBelow;
}

/** Whether the city's parks look neglected now: parks funding below `parks.neglectedBelow`. */
export function parksNeglected(state: GameState): boolean {
  return isNeglectedFunding(state.economy.funding.parks);
}

/** What one park of `kind` adds to a lot of `zone` `d` tiles from its footprint, before the cap and funding. */
export function parkEffectAt(kind: ParkKind, zone: ZoneKey, d: number): number {
  const { strength, radius } = parkEffectOf(kind, zone);
  return strength === 0 ? 0 : strength * edgeFalloff(d, radius);
}

/**
 * The park term of a lot of `zone` from the sum of the effects that reach it: capped at `parks.cap`, times parks
 * funding (`funding` in percent). `parkFields`, `parkEffectsAt` and the placement preview use this one expression.
 */
export function parkTerm(sum: number, funding: number, zone: ZoneKey): number {
  return sum > 0 ? Math.min(parkCap(zone), sum) * (funding / 100) : 0;
}

/**
 * The landfill NIMBY's part of the Res / Com term (≤ 0, P3-09; BALANCE §13 P, AP-11): SC4 sums NIMBY and YIMBY effects
 * into one term capped at ±the zone's cap (R 24, C 20, I 0) — so the parks' part `park` (≥ 0: capped, × funding,
 * `parkTerm`) plus the landfills' raw `nimby` (≤ 0, `landfillNimby`) is floored at −cap, and this is what the landfills
 * take off it. A park next to a landfill makes up for it only far from it; I gets none.
 */
export function landfillTerm(park: number, nimby: number, zone: ZoneKey): number {
  const cap = parkCap(zone);
  if (nimby >= 0 || cap === 0) return 0;
  return Math.max(-cap, park + nimby) - park;
}

/** The park term of every tile for R and C lots: the capped sum of the working parks' effects × funding. */
export interface ParkFields {
  R: Float64Array;
  C: Float64Array;
}

/** Raw sums (before the cap and funding) of the effects of `parks` on every tile, per zone. */
export function parkSums(state: GameState, parks: readonly ParkBuilding[]): ParkFields {
  const { width, height } = state.world;
  const sums: ParkFields = { R: new Float64Array(width * height), C: new Float64Array(width * height) };
  for (const b of parks) {
    for (const zone of PARK_ZONES) {
      const { strength, radius } = parkEffectOf(b.kind, zone);
      stampEdgeSource(width, height, sums[zone], b, strength, radius);
    }
  }
  return sums;
}

/** What the fields were made of: working parks (id, kind, place) and parks funding. */
interface ParkCache {
  key: string;
  fields: ParkFields | null;
}

const cache = new WeakMap<GameState, ParkCache>();

/**
 * The park term of every tile for R and C lots now (`null` when no park works). Kept per state: rebuilt only when
 * the working parks, their places, parks funding or the map size changed (the arrays must not be written).
 */
export function parkFields(state: GameState): ParkFields | null {
  const parks = workingParks(state);
  const funding = state.economy.funding.parks;
  const { width, height } = state.world;
  let key = `${width}x${height}@${funding}`;
  for (const b of parks) key += `|${b.id},${b.kind},${b.x},${b.y}`;
  const known = cache.get(state);
  if (known && known.key === key) return known.fields;
  let fields: ParkFields | null = null;
  if (parks.length > 0) {
    fields = parkSums(state, parks);
    for (const zone of PARK_ZONES) {
      const f = fields[zone];
      for (let i = 0; i < f.length; i++) f[i] = parkTerm(f[i] ?? 0, funding, zone);
    }
  }
  cache.set(state, { key, fields });
  return fields;
}

/** The zone whose park effect a tile of `zone` layer value `code` gets: its zone, R without one (as desirability). */
export function parkZoneOf(code: number): ZoneKey {
  return zoneKeyOf(code) ?? 'R';
}

/** The park term of tile `i` for a lot of `zone` from `fields` (0 for I or without parks). */
export function parkTermOf(fields: ParkFields | null, zone: ZoneKey, i: number): number {
  if (!fields || zone === 'I') return 0;
  return fields[zone][i] ?? 0;
}

/** One working park that reaches a tile and what it adds there, per zone, before the cap and funding. */
export interface ParkContribution {
  id: number;
  kind: ParkKind;
  /** Euclidean distance from the nearest footprint tile (`edgeDistance`). */
  distance: number;
  R: number;
  C: number;
}

/** How the park effect of tile (x, y) adds up (inspector, tests): the same terms as `parkFields`. */
export interface ParkEffects {
  /** Working parks that reach it, in id order. */
  contributions: ParkContribution[];
  /** Σ of the contributions per zone. */
  sum: { R: number; C: number };
  /** min(sum, cap) × parks funding per zone: the value of `parkFields` at the tile. */
  value: { R: number; C: number };
}

export function parkEffectsAt(state: GameState, x: number, y: number): ParkEffects {
  const contributions: ParkContribution[] = [];
  const sum = { R: 0, C: 0 };
  for (const b of workingParks(state)) {
    const distance = edgeDistance(b, x, y);
    const R = parkEffectAt(b.kind, 'R', distance);
    const C = parkEffectAt(b.kind, 'C', distance);
    if (R <= 0 && C <= 0) continue;
    contributions.push({ id: b.id, kind: b.kind, distance, R, C });
    sum.R += R;
    sum.C += C;
  }
  const funding = state.economy.funding.parks;
  return { contributions, sum, value: { R: parkTerm(sum.R, funding, 'R'), C: parkTerm(sum.C, funding, 'C') } };
}
