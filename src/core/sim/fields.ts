// Pollution and desirability (GAME_DESIGN proto-3 §8, P3-08; proto-2 D-35): two layers recomputed in full once
// a month (step 7 of the close, after the fire, before economy) and once for a new game, and both as soon as the
// park effect changes (`refreshParkEffect`: parks lift lots and clean the air). Growth reads desirability, the R
// demand modifier its average over R tiles, overlays and the inspector both.
// - pollution: the SC4 air of every tile (air.ts: sources from the footprint's edge, parks and trees clean, the
//   ordinances), kept in the layer rounded and clamped to 0..255 (`layerValue`, AP-12);
// - desirability: base 50 and one term per SC4 factor of the tile's zone (no zone: R) — air, crime, garbage,
//   health, education, parks, highway noise, customers, logistics, the landfill NIMBY — each along its curve
//   between the zone's most and least (desirability-curves.ts, BALANCE §13, AP-11); the sum clamped to 0..100
//   and rounded. The social terms are social-field.ts's, the parks term parks.ts's; the landfill NIMBY (P3-09,
//   `landfillNimby`, waste-effects.ts) shares the parks' capped Res / Com sum (`landfillTerm`).
// "Things within radius r" are counted with summed-area tables, so the cost does not depend on radii.

import { BALANCE } from '../config/balance.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { RoadType, zoneTypeOf, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { capacityOf } from './stages.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { areaSum, squareSum, summedArea, type SummedArea } from '../world/summed-area.ts';
import type { World } from '../world/world.ts';
import { airField, layerValue } from './air.ts';
import { factorTerm } from './desirability-curves.ts';
import { landfillTerm, parkFields, parkTermOf, type ParkFields } from './parks.ts';
import { emptySocialTerms, socialInputs, socialTermsAt, type SocialInputs, type SocialTerms } from './social-field.ts';
import type { MonthClose, SimSystem } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';
import { computeStats } from './economy.ts';
import { landfillNimby } from './waste-effects.ts';

const D = BALANCE.desirability;

/** Whose desirability weights a tile of `zone` layer value `code` uses: by value of the layer, R without a zone (landfill too). */
const WEIGHT_KEYS: readonly ZoneKey[] = ['R', 'R', 'C', 'I'];

/** Whose desirability weights a tile of `zone` layer value `code` uses: its zone, R without one (landfill too). */
export function weightsKeyOf(code: number): ZoneKey {
  return WEIGHT_KEYS[code] ?? 'R';
}

/** The air term of desirability on a tile of `zone` layer value `code` with signed air `air` (BALANCE §13, AP-11). */
export function airTerm(code: number, air: number): number {
  return factorTerm('air', weightsKeyOf(code), air);
}

/** Writes `next` into `layer`, marking the tiles whose value changed on the `overlays` channel. */
function commitLayer(world: World, layer: Uint8Array, next: Uint8Array, dirty: DirtySet | undefined): void {
  for (let i = 0; i < layer.length; i++) {
    if (layer[i] === next[i]) continue;
    layer[i] = next[i] ?? 0;
    if (dirty) markTileDirty(dirty, world, 'overlays', i);
  }
}

/**
 * Recomputes the `pollution` layer from the city's air now (`airField`: rebuilt only when a source, an ordinance
 * or a tree changed): the signed sum rounded and clamped to 0..`air.layerMax`.
 */
export function recomputePollution(state: GameState, dirty?: DirtySet, air: Float64Array = airField(state)): void {
  const { world } = state;
  const next = new Uint8Array(air.length);
  for (let i = 0; i < air.length; i++) next[i] = layerValue(air[i] ?? 0);
  commitLayer(world, world.pollution, next, dirty);
}

/**
 * A per-building quantity summed by footprint anchor, one table per footprint size (P5-02: lots up to 8×8): a
 * `w` × `h` building anchored at `(ax, ay)` reaches a window `w − 1` tiles further left and `h − 1` further up than
 * a 1×1 would. Only sizes that occur have a table.
 */
type BuildingSums = { w: number; h: number; table: SummedArea }[];

/** Total over the buildings with any footprint tile within Chebyshev radius `r` of `(x, y)`. */
function sumWithin(s: BuildingSums, x: number, y: number, r: number): number {
  let total = 0;
  for (const { w, h, table } of s) {
    total += w === 1 && h === 1 ? squareSum(table, x, y, r) : areaSum(table, x - r - w + 1, y - r - h + 1, x + r, y + r);
  }
  return total;
}

/** Everything desirability counts, prepared once per recompute. */
interface FieldInputs {
  world: World;
  /** The signed air of every tile (`airField`). */
  air: Float64Array;
  highway: SummedArea;
  /** Residents of active R buildings (customers of shops). */
  residents: BuildingSums;
  /** The park term of every tile for R and C (`parkFields`); `null` while no park works. */
  parks: ParkFields | null;
  /** The raw NIMBY of the landfills on every tile (≤ 0, `landfillNimby`); `null` without a landfill. */
  nimby: Float64Array | null;
  /** Crime, health, education and street waste. */
  social: SocialInputs;
}

function fieldInputs(state: GameState, air: Float64Array = airField(state)): FieldInputs {
  const { world } = state;
  const { width, height, road } = world;
  const size = width * height;
  const highwayCells = new Uint8Array(size);
  for (let i = 0; i < size; i++) highwayCells[i] = road[i] === RoadType.Highway ? 1 : 0;
  // Residents by footprint anchor, one layer per footprint size (in the order sizes first appear: deterministic).
  const cells = new Map<number, { w: number; h: number; layer: Float64Array }>();
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R') continue;
    const key = b.w * 16 + b.h;
    let part = cells.get(key);
    if (!part) cells.set(key, (part = { w: b.w, h: b.h, layer: new Float64Array(size) }));
    const i = b.y * width + b.x;
    part.layer[i] = (part.layer[i] ?? 0) + capacityOf(b);
  }
  const residents: BuildingSums = [...cells.values()].map(({ w, h, layer }) => ({ w, h, table: summedArea(width, height, layer) }));
  return {
    world,
    air,
    highway: summedArea(width, height, highwayCells),
    residents,
    parks: parkFields(state),
    nimby: landfillNimby(state),
    social: socialInputs(state),
  };
}

/** Every term of a tile's desirability (GAME_DESIGN proto-3 §8), kept apart so tests and the inspector can explain it. */
export interface DesirabilityTerms extends SocialTerms {
  /** Whose weights apply: the tile's zone, R for tiles without one. */
  weights: ZoneKey;
  base: number;
  /** Air pollution of the tile (signed: trees and parks clean it below 0 for a bonus). */
  air: number;
  /** Working parks nearby: the Res sum on R, the Com sum on C, capped, × parks funding (I: none). */
  parks: number;
  /** Landfills nearby (≤ 0): their NIMBY in the parks' sum, the sum floored at −cap (`landfillTerm`, P3-09; I: none). */
  landfill: number;
  /** R next to the highway. */
  noise: number;
  /** C: residents of homes nearby. */
  customers: number;
  /** I: the highway nearby. */
  logistics: number;
  /** The sum clamped to 0..100 and rounded: the layer value. */
  total: number;
}

function termsAt(inp: FieldInputs, x: number, y: number, out: DesirabilityTerms): number {
  const { world } = inp;
  const { width, height, road } = world;
  const i = y * width + x;
  const key = weightsKeyOf(world.zone[i] ?? 0);
  const range = D.range[key];
  out.weights = key;
  out.base = D.base;
  out.air = factorTerm('air', key, inp.air[i] ?? 0);
  out.parks = parkTermOf(inp.parks, key, i);
  out.landfill = inp.nimby ? landfillTerm(out.parks, inp.nimby[i] ?? 0, key) : 0;
  out.noise = 0;
  if (range.noise !== 0) {
    // A highway on one of the four neighbours.
    const H = RoadType.Highway;
    const near =
      (y > 0 && road[i - width] === H) || (y < height - 1 && road[i + width] === H) || (x < width - 1 && road[i + 1] === H) || (x > 0 && road[i - 1] === H);
    if (near) out.noise = -range.noise;
  }
  out.customers =
    range.customers === 0 ? 0 : range.customers * Math.min(1, sumWithin(inp.residents, x, y, D.customers.radius) / D.customers.full);
  out.logistics = range.logistics !== 0 && squareSum(inp.highway, x, y, D.logistics.radius) > 0 ? range.logistics : 0;
  let sum = out.base + out.air + out.parks + out.landfill + out.noise + out.customers + out.logistics;
  sum += socialTermsAt(inp.social, x, y, key, out);
  out.total = Math.round(Math.min(D.max, Math.max(0, sum)));
  return out.total;
}

function emptyTerms(): DesirabilityTerms {
  return { weights: 'R', base: 0, air: 0, parks: 0, landfill: 0, noise: 0, customers: 0, logistics: 0, ...emptySocialTerms(), total: 0 };
}

/** Recomputes the `desirability` layer from the current world. */
export function recomputeDesirability(state: GameState, dirty?: DirtySet, air: Float64Array = airField(state)): void {
  const { world } = state;
  const inp = fieldInputs(state, air);
  const next = new Uint8Array(world.desirability.length);
  const terms = emptyTerms();
  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) next[y * world.width + x] = termsAt(inp, x, y, terms);
  }
  commitLayer(world, world.desirability, next, dirty);
}

/**
 * The terms of one tile's desirability for the current world (the layer keeps the value of the last
 * monthly recompute, so the two differ after mid-month changes). O(map size): for tests and the
 * inspector, not for per-tile loops.
 */
export function desirabilityTermsAt(state: GameState, x: number, y: number): DesirabilityTerms {
  const terms = emptyTerms();
  termsAt(fieldInputs(state), x, y, terms);
  return terms;
}

/**
 * The park effect changed — a park finished, was bulldozed, lost or regained road access, or parks
 * funding changed (P2-03 calls this after `setFunding` for parks): desirability follows at once, and pollution
 * with it (a finished park cleans the air, P3-08), the rest of the month close (budget, demand) does not. Growth
 * reads the layer, so this is part of the simulation: it runs from commands and the daily step, never from the
 * UI. Both layers are those of the current world, as in any recompute.
 */
export function refreshParkEffect(state: GameState, ctx: ApplyContext): void {
  recomputeFields(state, ctx.changes.dirty);
}

/**
 * Both layers: pollution first (the layer the map shows), then desirability. Changed tiles go to `overlays` of `dirty`.
 * One `airField` for both: even a cache hit lists and compares every source (~0.4 ms on a built-up 64×64, P3-11).
 */
export function recomputeFields(state: GameState, dirty?: DirtySet): void {
  const air = airField(state);
  recomputePollution(state, dirty, air);
  recomputeDesirability(state, dirty, air);
}

/**
 * Average desirability of the tiles zoned `zone` (built or not), for the R demand modifier
 * (GAME_DESIGN §9.2); the neutral base when there are no such tiles.
 */
export function avgDesirability(state: GameState, zone: ZoneKey): number {
  const { zone: zones, desirability } = state.world;
  const code = zoneTypeOf(zone);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < zones.length; i++) {
    if (zones[i] !== code) continue;
    sum += desirability[i] ?? 0;
    count += 1;
  }
  return count === 0 ? D.base : sum / count;
}

/**
 * Step 7 of the month close (ARCHITECTURE proto-2 §4): when a fire of the month damaged a building, power
 * and water follow the change; then the stats of the city after the close (the population ramp reads them)
 * and both layers for the next month. Desirability reads no allocation since proto-3 P3-06 (the fire field
 * replaced the last one it read), so a fire needs no new allocation.
 */
export function fieldsMonthly(state: GameState, ctx: ApplyContext, month?: MonthClose): void {
  const dirty = ctx.changes.dirty;
  // A fire only abandons R/C/I buildings: they still conduct and touch no pipe, so the grids and networks stand.
  if (month?.fires.some((f) => f.outcome === 'damaged')) recomputeUtilities(state, dirty, { grids: true, networks: true });
  state.stats = computeStats(state);
  if (month) month.stats = state.stats;
  recomputeFields(state, dirty);
}

export const fieldsSystem: SimSystem = { name: 'fields', monthly: fieldsMonthly };
