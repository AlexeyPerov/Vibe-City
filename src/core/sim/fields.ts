// Pollution and desirability (GAME_DESIGN §8, D-35): two 0..100 layers recomputed in full once a
// month (step 7 of the close, after the fire, before economy) and once for a new game; desirability
// also as soon as the park effect changes (`refreshParkEffect`, proto-2 §2). Growth (T08) reads
// desirability, the R demand modifier reads its average over R tiles, overlays (T15) show both.
// Proto-2 (P2-06): working incinerators and filled landfill tiles pollute; desirability adds the
// social terms of social-field.ts — health, education, crime, fire risk, street waste under common
// caps, and the landfill nuisance.
// "Things within radius r" are counted with summed-area tables, so the cost does not depend on radii.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, producesFor } from '../config/civic.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { RoadType, zoneTypeOf, type ZoneKey } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { areaSum, squareSum, summedArea, type SummedArea } from '../world/summed-area.ts';
import type { World } from '../world/world.ts';
import { parkField, parkShare } from './parks.ts';
import { allocateServices, type CityServices } from './services.ts';
import { emptySocialTerms, socialInputs, socialTermsAt, type SocialInputs, type SocialTerms } from './social-field.ts';
import type { MonthClose, SimSystem } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';
import { wastePollutionSources } from './waste-effects.ts';
import { computeStats } from './economy.ts';

const P = BALANCE.pollution;
const D = BALANCE.desirability;

type ZoneWeights = { readonly [K in keyof (typeof D.weights)['R']]: number };
/** Weights by value of the `zone` layer: tiles without a zone use R. */
const WEIGHTS: readonly ZoneWeights[] = [D.weights.R, D.weights.R, D.weights.C, D.weights.I];
const WEIGHT_KEYS: readonly ZoneKey[] = ['R', 'R', 'C', 'I'];
/** Share of the park effect by value of the `zone` layer, following the weights (industry: none). */
const PARK_SHARES: readonly number[] = WEIGHT_KEYS.map(parkShare);

/** Whose desirability weights a tile of `zone` layer value `code` uses: its zone, R without one (landfill too). */
export function weightsKeyOf(code: number): ZoneKey {
  return WEIGHT_KEYS[code] ?? 'R';
}

/** The pollution term of desirability (≤ 0) on a tile of `zone` layer value `code` at `pollution` points. */
export function pollutionTerm(code: number, pollution: number): number {
  return pollution === 0 ? 0 : (WEIGHTS[code] ?? D.weights.R).pollutionPer * pollution;
}

export interface PollutionSource {
  strength: number;
  /** Euclidean, in tiles: the contribution reaches 0 at this distance from the footprint centre. */
  radius: number;
}

/**
 * What a building emits: only `active` industry (by stage) and power plants pollute (D-35); a plant's
 * source is its catalog `pollution` (the SC4 air through the proto-3 bridge until P3-08). The waste plant
 * pollutes while it works, through the waste sources (waste-effects.ts).
 */
export function pollutionSourceOf(b: Pick<Building, 'kind' | 'level' | 'w' | 'h' | 'state'>): PollutionSource | null {
  if (b.state !== 'active') return null;
  if (producesFor(b.kind) === 'power') return catalogSpec(b.kind)?.pollution ?? null;
  if (b.kind !== 'I') return null;
  const stage = stageKeyOf(b);
  return { strength: P.industrial.strength[stage], radius: P.industrial.radius[stage] };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * `1 − dist/radius` of a footprint `w × h` over the box it reaches (`NaN` where it does not): the same
 * expression the stamp used per tile, so the values are identical; kept per (w, h, radius), since a
 * city has a handful of source shapes and a month close stamps thousands of sources (P2-13).
 */
interface Kernel {
  reach: number;
  /** Row length: `w + 2 · reach`. */
  cols: number;
  falloff: Float64Array;
}

const kernels = new Map<string, Kernel>();

function kernelOf(w: number, h: number, radius: number): Kernel {
  const key = `${w},${h},${radius}`;
  const known = kernels.get(key);
  if (known) return known;
  const reach = Math.ceil(radius);
  const cols = w + 2 * reach;
  const rows = h + 2 * reach;
  const r2 = radius * radius;
  const falloff = new Float64Array(cols * rows);
  // Offsets from the footprint's top-left tile; the centre is at (w/2, h/2) from it.
  for (let oy = -reach; oy < h + reach; oy++) {
    const dy = oy + 0.5 - h / 2;
    for (let ox = -reach; ox < w + reach; ox++) {
      const dx = ox + 0.5 - w / 2;
      const d2 = dx * dx + dy * dy;
      falloff[(oy + reach) * cols + ox + reach] = d2 >= r2 ? Number.NaN : 1 - Math.sqrt(d2) / radius;
    }
  }
  const kernel = { reach, cols, falloff };
  kernels.set(key, kernel);
  return kernel;
}

/**
 * Adds `strength · max(0, 1 − dist/radius)` of one source to every tile of `acc` (one value per map
 * tile) it reaches: the month close's stamp, also what a placement preview adds (`placement-effects.ts`).
 */
export function stampSource(world: World, acc: Float64Array, b: Rect, { strength, radius }: PollutionSource): void {
  const { width, height } = world;
  const { reach, cols, falloff } = kernelOf(b.w, b.h, radius);
  const y0 = Math.max(0, b.y - reach);
  const y1 = Math.min(height - 1, b.y + b.h - 1 + reach);
  const x0 = Math.max(0, b.x - reach);
  const x1 = Math.min(width - 1, b.x + b.w - 1 + reach);
  for (let y = y0; y <= y1; y++) {
    const row = (y - b.y + reach) * cols + reach - b.x;
    for (let x = x0; x <= x1; x++) {
      const k = falloff[row + x]!;
      if (k !== k) continue; // NaN: out of reach
      const i = y * width + x;
      acc[i] = (acc[i] ?? 0) + strength * k;
    }
  }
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
 * Recomputes the `pollution` layer: the sum of all sources — buildings in id order, then the waste
 * handling of `wastePollutionSources` (incinerators, landfill tiles by fill) — rounded and capped at 100.
 */
export function recomputePollution(state: GameState, dirty?: DirtySet): void {
  const { world } = state;
  const acc = new Float64Array(world.pollution.length);
  for (const b of state.buildings) {
    const source = pollutionSourceOf(b);
    if (source) stampSource(world, acc, b, source);
  }
  for (const source of wastePollutionSources(state)) stampSource(world, acc, source, source);
  const next = new Uint8Array(acc.length);
  for (let i = 0; i < acc.length; i++) next[i] = Math.round(Math.min(P.max, acc[i] ?? 0));
  commitLayer(world, world.pollution, next, dirty);
}

/**
 * A per-building quantity summed by footprint anchor, 1×1 and 2×2 buildings apart: a 2×2 anchored
 * at `(ax, ay)` reaches a window one tile further up and left than a 1×1 would. A part with
 * nothing in it is `null` and costs nothing to query.
 */
interface BuildingSums {
  small: SummedArea | null;
  big: SummedArea | null;
}

/** Total over the buildings with any footprint tile within Chebyshev radius `r` of `(x, y)`. */
function sumWithin(s: BuildingSums, x: number, y: number, r: number): number {
  const small = s.small ? squareSum(s.small, x, y, r) : 0;
  return s.big ? small + areaSum(s.big, x - r - 1, y - r - 1, x + r, y + r) : small;
}

/** Everything desirability counts, prepared once per recompute. */
interface FieldInputs {
  world: World;
  trees: SummedArea;
  highway: SummedArea;
  /** Active C buildings. */
  shops: BuildingSums;
  /** Residents of active R buildings. */
  residents: BuildingSums;
  /** Abandoned buildings. */
  abandoned: BuildingSums;
  /** Park effect at a zone share of 1 (`parkField`); `null` while no park works. */
  parks: Float64Array | null;
  /** Services, indicators, waste and landfills (proto-2). */
  social: SocialInputs;
}

/** `services`: the allocation of this moment when the caller has it (the month close), else computed. */
function fieldInputs(state: GameState, services?: CityServices): FieldInputs {
  const { world } = state;
  const { width, height, tree, road } = world;
  const size = width * height;
  const treeCells = new Uint8Array(size);
  const highwayCells = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    treeCells[i] = tree[i] !== 0 ? 1 : 0;
    highwayCells[i] = road[i] === RoadType.Highway ? 1 : 0;
  }
  // Shops, residents and abandoned buildings in one pass: cells [2q] for 1×1, [2q + 1] for 2×2.
  const cells: (Float64Array | null)[] = [null, null, null, null, null, null];
  const add = (q: number, b: Building, v: number): void => {
    const part = 2 * q + (b.w > 1 || b.h > 1 ? 1 : 0);
    const layer = (cells[part] ??= new Float64Array(size));
    const i = b.y * width + b.x;
    layer[i] = (layer[i] ?? 0) + v;
  };
  for (const b of state.buildings) {
    if (b.state === 'abandoned') add(2, b, 1);
    else if (b.state !== 'active') continue;
    else if (b.kind === 'C') add(0, b, 1);
    else if (b.kind === 'R') add(1, b, BALANCE.buildings.capacity.R[stageKeyOf(b)]);
  }
  const table = (part: number): SummedArea | null => {
    const c = cells[part];
    return c ? summedArea(width, height, c) : null;
  };
  const sums = (q: number): BuildingSums => ({ small: table(2 * q), big: table(2 * q + 1) });
  return {
    world,
    trees: summedArea(width, height, treeCells),
    highway: summedArea(width, height, highwayCells),
    shops: sums(0),
    residents: sums(1),
    abandoned: sums(2),
    parks: parkField(state),
    social: socialInputs(state, services ?? allocateServices(state)),
  };
}

/** Every term of a tile's desirability (GAME_DESIGN §8), kept apart so tests and the inspector can explain it. */
export interface DesirabilityTerms extends SocialTerms {
  /** Whose weights apply: the tile's zone, R for tiles without one. */
  weights: ZoneKey;
  base: number;
  road: number;
  trees: number;
  pollution: number;
  shops: number;
  customers: number;
  highwayNoise: number;
  logistics: number;
  abandoned: number;
  /** Working parks and plazas nearby (proto-2 §2): capped, funded, times the zone's share (0 for I). */
  parks: number;
  /** The sum clamped to 0..100 and rounded: the layer value. */
  total: number;
}

/** `per · n` capped at `cap` (a floor when `per < 0`); exactly 0 when either factor is 0. */
function capped(per: number, n: number, cap: number): number {
  if (per === 0 || n === 0) return 0;
  return per > 0 ? Math.min(cap, per * n) : Math.max(cap, per * n);
}

function termsAt(inp: FieldInputs, x: number, y: number, out: DesirabilityTerms): number {
  const { world } = inp;
  const { width, height, road } = world;
  const i = y * width + x;
  const code = world.zone[i] ?? 0;
  const w = WEIGHTS[code] ?? D.weights.R;
  const r = D.radius;
  // The four neighbours: any road (the highway too) gives frontage, the highway also gives noise.
  const n = y > 0 ? (road[i - width] ?? 0) : 0;
  const s = y < height - 1 ? (road[i + width] ?? 0) : 0;
  const e = x < width - 1 ? (road[i + 1] ?? 0) : 0;
  const wv = x > 0 ? (road[i - 1] ?? 0) : 0;
  const H = RoadType.Highway;
  const pollution = world.pollution[i] ?? 0;

  out.weights = weightsKeyOf(code);
  out.base = D.base;
  out.road = n !== 0 || s !== 0 || e !== 0 || wv !== 0 ? w.roadAdjacent : 0;
  // Each count is only queried when the tile's weights use it.
  out.trees = w.treePer === 0 ? 0 : capped(w.treePer, squareSum(inp.trees, x, y, r.trees), w.treeMax);
  out.pollution = pollutionTerm(code, pollution);
  out.shops = w.shopPer === 0 ? 0 : capped(w.shopPer, sumWithin(inp.shops, x, y, r.shops), w.shopMax);
  out.customers =
    w.customerPer === 0
      ? 0
      : capped(w.customerPer, sumWithin(inp.residents, x, y, r.customers) / D.residentsPerCustomerPoint, w.customerMax);
  out.highwayNoise = n === H || s === H || e === H || wv === H ? w.highwayNoise : 0;
  out.logistics = w.logistics !== 0 && squareSum(inp.highway, x, y, r.logistics) > 0 ? w.logistics : 0;
  out.abandoned =
    w.abandonedPer === 0 ? 0 : capped(w.abandonedPer, sumWithin(inp.abandoned, x, y, r.abandoned), w.abandonedMax);
  const park = inp.parks ? (inp.parks[i] ?? 0) : 0;
  const share = PARK_SHARES[code] ?? PARK_SHARES[0] ?? 0;
  out.parks = park === 0 || share === 0 ? 0 : park * share;
  let sum = out.base + out.road + out.trees + out.pollution + out.shops;
  sum += out.customers + out.highwayNoise + out.logistics + out.abandoned + out.parks;
  sum += socialTermsAt(inp.social, x, y, out.weights, out);
  out.total = Math.round(Math.min(D.max, Math.max(0, sum)));
  return out.total;
}

function emptyTerms(): DesirabilityTerms {
  return {
    weights: 'R', base: 0, road: 0, trees: 0, pollution: 0, shops: 0, customers: 0, highwayNoise: 0, logistics: 0,
    abandoned: 0, parks: 0, ...emptySocialTerms(), total: 0,
  };
}

/**
 * Recomputes the `desirability` layer from the current world and `pollution` layer; `services` is the
 * allocation of the moment when the caller already has it.
 */
export function recomputeDesirability(state: GameState, dirty?: DirtySet, services?: CityServices): void {
  const { world } = state;
  const inp = fieldInputs(state, services);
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
 * inspector, not for per-tile loops. `services`: the allocation of this moment when the caller has it.
 */
export function desirabilityTermsAt(state: GameState, x: number, y: number, services?: CityServices): DesirabilityTerms {
  const terms = emptyTerms();
  termsAt(fieldInputs(state, services), x, y, terms);
  return terms;
}

/**
 * The park effect changed — a park finished, was bulldozed, lost or regained road access, or parks
 * funding changed (P2-03 calls this after `setFunding` for parks): desirability follows at once, the
 * rest of the month close (pollution, budget, demand) does not. Growth reads the layer, so this is part
 * of the simulation: it runs from commands and the daily step, never from the UI. Pollution stays as of
 * the month close; the other terms are those of the current world, as in any recompute.
 */
export function refreshParkEffect(state: GameState, ctx: ApplyContext): void {
  recomputeDesirability(state, ctx.changes.dirty);
}

/** Both layers: pollution first (desirability reads it). Changed tiles go to `overlays` of `dirty`. */
export function recomputeFields(state: GameState, dirty?: DirtySet, services?: CityServices): void {
  recomputePollution(state, dirty);
  recomputeDesirability(state, dirty, services);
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
 * Step 7 of the month close (ARCHITECTURE proto-2 §4): when the month's fire damaged a building, power
 * and water and the service allocation follow the change; then the stats of the city after the close
 * (the population ramp reads them) and both layers for the next month.
 */
export function fieldsMonthly(state: GameState, ctx: ApplyContext, month?: MonthClose): void {
  const dirty = ctx.changes.dirty;
  let services = month?.services ?? undefined;
  if (month?.fire?.outcome === 'damaged') {
    recomputeUtilities(state, dirty);
    services = allocateServices(state);
    month.services = services;
  }
  state.stats = computeStats(state);
  recomputeFields(state, dirty, services);
}

export const fieldsSystem: SimSystem = { name: 'fields', monthly: fieldsMonthly };
