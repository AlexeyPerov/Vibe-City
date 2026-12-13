// Water pollution (GAME_DESIGN proto-4 §7, P4-04; DECISIONS P4-D09, BALANCE §14, §15, §17 P): a signed value per
// tile on the SC4 scale, built like the air of proto-3 (air.ts, AP-12): every source puts its strength on its
// footprint and falls linearly from the footprint's edge to its strength at the edge of its radius (`edge`, 0 but
// for the treatment plant), Euclidean between tile centres; nothing beyond the radius, sources add up with their
// sign, nothing crosses the map edge (`stampEdgeSourceTo`). Sources, buildings in id order:
// - active R/C/I by zone and stage (`waterPollution.zones`, AP-31);
// - power plants while they work (finished, a road, output after funding and wear — the rule of `distributePower`):
//   gas 65 / 12, coal 150 / 14, oil 80 / 14 (BALANCE §14 P); the waste-to-energy plant 200 / 19 while it burns
//   (`facilityStatus` working); the wind turbine, tower and pump none;
// - the water treatment plant while it works — finished, a road, power from its grid, water funding above 0 —
//   −300 on its footprint and −250 at 48 tiles (X36, P4-D04), both × the `output` curve of the water department's
//   level (AP-17) × its output by share of life (`wearOutputFactor`, P4-03) — AP-33.
// Landfills have none (X39), farms are proto-5, traffic pollutes no water.
//
// Effects (BALANCE §17 P): a water pump or tower with more than `pumpStopsAbove` (512) on any footprint tile pumps
// nothing (`pumpPolluted`, read by `distributeWater`); the health target of a home falls by `healthPer` (−0.1) a unit
// of the positive part on its tile (AP-32, social.ts); desirability does not read it. Derived and never saved
// (P4-D03): the field is kept per state and rebuilt only when a source changes (`waterPollutionField` compares them
// exactly, as `airField` does). Pure.

import { BALANCE } from '../config/balance.ts';
import { burnsWaste, catalogSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { isZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { stageWaterPollution, type StagedBuilding } from './stages.ts';
import { stampEdgeSourceScaled, stampEdgeSourceTo } from './edge-field.ts';
import { fundingEffect, strikeFactor } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { producerSupply } from './resources.ts';
import { facilityStatus } from './services.ts';
import { wearOutputFactor } from './wear.ts';

const WP = BALANCE.waterPollution;

/** One source of water pollution: a footprint, its strength there, at the edge of its radius, and the radius. */
export interface WaterPollutionSource {
  x: number;
  y: number;
  w: number;
  h: number;
  strength: number;
  /** Strength at `radius` tiles from the footprint's edge (the treatment plant's −250); 0 for the rest. */
  edge: number;
  radius: number;
}

/** What an active R/C/I building pollutes by stage (AP-31, by stage 1–8 since P5-02; a farm BALANCE §17); `null` for anything else. */
export function zoneWaterOf(b: StagedBuilding & Pick<Building, 'state'>): { strength: number; edge: number; radius: number } | null {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return null;
  return stageWaterPollution(b);
}

/**
 * Whether the treatment plant `b` cleans now: finished, a road to the highway, power from its grid (the `power`
 * layer), the water department funded above 0 (P4-D09).
 */
export function treatmentWorks(state: GameState, b: Building): boolean {
  if (b.state !== 'active' || !hasRoadAccess(state, b)) return false;
  if (state.world.power[b.y * state.world.width + b.x] !== 1) return false;
  return state.economy.funding.water > 0;
}

/** The share of its catalog strength a working treatment plant cleans at: the `output` curve of the water level × its age × a water strike (20 %, P4-05). */
export function treatmentFactor(state: GameState, b: Pick<Building, 'kind' | 'wear'>): number {
  return fundingEffect('water_treatment', state.economy.funding.water) * wearOutputFactor(b) * strikeFactor(state, 'water');
}

/**
 * What a building pollutes the water with now (`null`: nothing): R/C/I by stage; a power plant while it works; the
 * waste-to-energy plant while it burns; a working treatment plant its (negative) strength and edge, scaled.
 */
export function buildingWaterOf(state: GameState, b: Building): { strength: number; edge: number; radius: number } | null {
  if (b.state !== 'active') return null;
  if (isZoneKey(b.kind)) return zoneWaterOf(b);
  const spec = catalogSpec(b.kind);
  const source = spec?.waterPollution;
  if (!spec || !source) return null;
  if (source.strength < 0) {
    if (!treatmentWorks(state, b)) return null;
    const k = treatmentFactor(state, b);
    return k > 0 ? { strength: source.strength * k, edge: source.edge * k, radius: source.radius } : null;
  }
  const works = burnsWaste(b.kind) ? facilityStatus(state, b) === 'working' : hasRoadAccess(state, b) && producerSupply(state, b, 'power') > 0;
  return works ? { strength: source.strength, edge: source.edge, radius: source.radius } : null;
}

/** Every source of the city now, in id order (the order the field sums them). */
export function waterPollutionSources(state: GameState): WaterPollutionSource[] {
  const out: WaterPollutionSource[] = [];
  for (const b of state.buildings) {
    const s = buildingWaterOf(state, b);
    if (s && s.strength !== 0) out.push({ x: b.x, y: b.y, w: b.w, h: b.h, ...s });
  }
  return out;
}

/** Numbers a packed source takes: id, x, y, w, h, strength, edge, radius. */
const STRIDE = 8;
/** The field is kept in whole milli-units: incremental stamps add and remove exactly (`stampEdgeSourceScaled`). */
const SCALE = 1000;

/**
 * The sources packed as numbers (id, x, y, w, h, strength, edge, radius each), buildings in id order: the cache key of
 * the field, written without an object per building (the month close lists them two or three times).
 */
function packedSources(state: GameState): Float64Array {
  let out = new Float64Array(STRIDE * 256);
  let n = 0;
  const push = (b: Building, strength: number, edge: number, radius: number): void => {
    if (n + STRIDE > out.length) {
      const grown = new Float64Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    out[n] = b.id;
    out[n + 1] = b.x;
    out[n + 2] = b.y;
    out[n + 3] = b.w;
    out[n + 4] = b.h;
    out[n + 5] = strength;
    out[n + 6] = edge;
    out[n + 7] = radius;
    n += STRIDE;
  };
  for (const b of state.buildings) {
    if (b.state !== 'active') continue;
    if (isZoneKey(b.kind)) {
      const z = stageWaterPollution(b);
      if (z.strength !== 0) push(b, z.strength, z.edge, z.radius);
      continue;
    }
    if (!catalogSpec(b.kind)?.waterPollution) continue;
    const s = buildingWaterOf(state, b);
    if (s && s.strength !== 0) push(b, s.strength, s.edge, s.radius);
  }
  return out.subarray(0, n);
}

interface FieldCache {
  width: number;
  height: number;
  sources: Float64Array;
  /** The field in milli-units. */
  milli: Int32Array;
  /** `milli` / 1000: what callers get (a new array whenever the field changes). */
  field: Float64Array;
}

const cache = new WeakMap<GameState, FieldCache>();

/** Stamps packed source `k` of `sources` with `sign` onto a milli-unit field. */
function stampPacked(width: number, height: number, milli: Int32Array, sources: Float64Array, k: number, sign: 1 | -1): void {
  const b = { x: sources[k + 1]!, y: sources[k + 2]!, w: sources[k + 3]!, h: sources[k + 4]! };
  stampEdgeSourceScaled(width, height, milli, b, sources[k + 5]!, sources[k + 6]!, sources[k + 7]!, SCALE, sign);
}

function samePacked(a: Float64Array, i: number, b: Float64Array, j: number): boolean {
  for (let o = 0; o < STRIDE; o++) if (a[i + o] !== b[j + o]) return false;
  return true;
}

/**
 * Brings `milli` from `old` sources to `next` ones by stamping only what changed: both lists are in id order, so one
 * walk finds the sources gone or changed (stamped off) and the new or changed ones (stamped on). `false` when the ids
 * are out of order (the caller rebuilds).
 */
function updateIncrementally(width: number, height: number, milli: Int32Array, old: Float64Array, next: Float64Array): boolean {
  let i = 0;
  let j = 0;
  let lastId = -1;
  while (i < old.length || j < next.length) {
    const a = i < old.length ? old[i]! : Number.POSITIVE_INFINITY;
    const b = j < next.length ? next[j]! : Number.POSITIVE_INFINITY;
    const id = Math.min(a, b);
    if (id <= lastId) return false;
    lastId = id;
    if (a === b) {
      if (!samePacked(old, i, next, j)) {
        stampPacked(width, height, milli, old, i, -1);
        stampPacked(width, height, milli, next, j, 1);
      }
      i += STRIDE;
      j += STRIDE;
    } else if (a < b) {
      stampPacked(width, height, milli, old, i, -1);
      i += STRIDE;
    } else {
      stampPacked(width, height, milli, next, j, 1);
      j += STRIDE;
    }
  }
  return true;
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The signed water pollution of every tile of the city now (row-major), to a thousandth of a unit. Kept per state:
 * when a source, its strength or the map size changed it is brought up to date — only the sources that changed are
 * stamped again, in whole milli-units, so the result is exactly the field built from scratch (save / load and a long
 * game agree); otherwise the array of the last call is returned (it must not be written). The treatment plant reads
 * the `power` layer: within a recompute, call it after the power layer is committed.
 */
export function waterPollutionField(state: GameState): Float64Array {
  const { width, height } = state.world;
  const sources = packedSources(state);
  const known = cache.get(state);
  if (known && known.width === width && known.height === height && sameNumbers(known.sources, sources)) return known.field;
  let milli: Int32Array;
  if (known && known.width === width && known.height === height) {
    milli = Int32Array.from(known.milli);
    if (!updateIncrementally(width, height, milli, known.sources, sources)) milli = buildMilli(width, height, sources);
  } else {
    milli = buildMilli(width, height, sources);
  }
  const field = new Float64Array(milli.length);
  for (let i = 0; i < milli.length; i++) field[i] = milli[i]! / SCALE;
  cache.set(state, { width, height, sources: Float64Array.from(sources), milli, field });
  return field;
}

/** The milli-unit field of `sources` from scratch. */
function buildMilli(width: number, height: number, sources: Float64Array): Int32Array {
  const milli = new Int32Array(width * height);
  for (let k = 0; k < sources.length; k += STRIDE) stampPacked(width, height, milli, sources, k, 1);
  return milli;
}

/** The field now with `extra` sources added (a placement preview): a copy, the cached field stays as it is. */
export function withWaterSources(state: GameState, extra: readonly WaterPollutionSource[]): Float64Array {
  const { width, height } = state.world;
  const field = Float64Array.from(waterPollutionField(state));
  for (const s of extra) stampEdgeSourceTo(width, height, field, s, s.strength, s.edge, s.radius);
  return field;
}

/** The signed water pollution of tile (x, y) now; 0 off the map. */
export function waterPollutionAt(state: GameState, x: number, y: number): number {
  const { width, height } = state.world;
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  return waterPollutionField(state)[y * width + x] ?? 0;
}

/** The most water pollution on a footprint's tiles (what a pump or tower draws from). */
export function footprintWaterPollution(field: Float64Array, width: number, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): number {
  let most = Number.NEGATIVE_INFINITY;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) most = Math.max(most, field[y * width + x] ?? 0);
  }
  return most;
}

/** A water pump or tower stops when the water under it is too dirty: more than `pumpStopsAbove` (512) on any tile. */
export function pumpPolluted(field: Float64Array, width: number, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  return footprintWaterPollution(field, width, b) > WP.pumpStopsAbove;
}

/** The health term of a home's water (AP-32): `healthPer` (−0.1) a unit of the positive part, 0 for clean water. */
export function waterHealthTerm(pollution: number): number {
  return pollution > 0 ? WP.healthPer * pollution : 0;
}
