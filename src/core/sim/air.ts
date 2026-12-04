// Air pollution of proto-3 (GAME_DESIGN proto-3 §8, ARCHITECTURE proto-3 §3, P3-08; BALANCE §17, AP-12): a signed
// value per tile on the SC4 scale. Every source puts its full strength on every tile of its footprint and falls
// linearly to 0 at its radius from the footprint's edge — Euclidean between tile centres, so the tile next to
// the footprint is 1 away and the tile `radius` away gets nothing; sources add up and nothing crosses the map
// edge. Sources, in this order:
// - buildings in id order: active R/C/I by zone and stage (`air.zones`), active catalog kinds with SC4 `air` —
//   power plants, the pump, and finished parks, which clean (negative strength) whatever their road or funding;
// - waste handling (`wastePollutionSources`, waste-effects.ts): recycling and the waste-to-energy plant while
//   they work; landfills emit nothing (X39, P3-09);
// - trees: −2 a tree tile within `air.trees.radius` of a tile, at most −7 (BALANCE §17 P).
// The ordinances multiply the positive sources: `airPollution` all of them, `landfillAir` (Landfill Gas Recovery,
// ×0.97) those of waste handling — landfills have no air (X39, P3-09), so it scales the waste plants', the other
// half of GAME_DESIGN §6's «воздух от свалок и мусорных объектов» (P3-10, DECISIONS P3-D22).
//
// Derived, never saved: the `pollution` layer (map, health, inspector) keeps the month close's sum rounded and
// clamped to 0..`air.layerMax`; desirability reads the signed value (clean air from trees and parks is a plus).
// The field of a city is kept per state and rebuilt only when what it is made of changes — a source, its
// strength, an ordinance, a tree (`airField` compares them exactly) — not every tick (PLAN §8). Pure.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type ZoneKey } from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import { squareSum, summedArea } from '../world/summed-area.ts';
import { stampEdgeSource } from './edge-field.ts';
import { ordinanceFactor } from './ordinances.ts';
import { wastePollutionSources } from './waste-effects.ts';

const A = BALANCE.air;

/** One source of air: a footprint, its strength there (negative: it cleans) and its radius from the edge. */
export interface AirSource {
  x: number;
  y: number;
  w: number;
  h: number;
  strength: number;
  /** Tiles from the footprint's edge where it reaches 0; 0: the footprint only. */
  radius: number;
}

/** What an active R/C/I building of `kind` and stage emits (AP-12); `null` for anything else. */
export function zoneAirOf(b: Pick<Building, 'kind' | 'stage' | 'w' | 'h' | 'state'>): { strength: number; radius: number } | null {
  if (b.state !== 'active' || !isZoneKey(b.kind)) return null;
  const table = A.zones[b.kind as ZoneKey];
  const stage = stageKeyOf(b);
  return { strength: table.strength[stage], radius: table.radius[stage] };
}

/**
 * What a building emits by itself as of now: an active R/C/I by stage, an active catalog kind its SC4 `air`
 * (a finished park cleans). Waste plants are not here: they emit only while they work (`wastePollutionSources`).
 */
export function buildingAirOf(b: Pick<Building, 'kind' | 'stage' | 'w' | 'h' | 'state'>): { strength: number; radius: number } | null {
  if (b.state !== 'active') return null;
  if (isZoneKey(b.kind)) return zoneAirOf(b);
  const spec = catalogSpec(b.kind);
  if (!spec || !spec.air || spec.role === 'waste') return null;
  return { strength: spec.air.strength, radius: spec.air.radius };
}

/** What `ordinanceFactor` gives the positive sources now: every source, and waste plants once more (landfills have none, X39). */
export interface AirFactors {
  all: number;
  /** × `all` for the waste plants' air (`landfillAir`, P3-10). */
  waste: number;
}

export function airFactors(state: GameState): AirFactors {
  return { all: ordinanceFactor(state, 'airPollution'), waste: ordinanceFactor(state, 'landfillAir') };
}

/** A source scaled by the ordinances: a positive one × `factor`, a cleaning one as it is. */
function scaled(strength: number, factor: number): number {
  return strength > 0 ? strength * factor : strength;
}

/**
 * Every source of the city now with the ordinances applied, in the order the field sums them: buildings in id
 * order, then the working waste plants. Trees are not sources: `airField` adds them per tile.
 */
export function airSources(state: GameState, factors: AirFactors = airFactors(state)): AirSource[] {
  const out: AirSource[] = [];
  for (const b of state.buildings) {
    const own = buildingAirOf(b);
    if (!own || own.strength === 0) continue;
    out.push({ x: b.x, y: b.y, w: b.w, h: b.h, strength: scaled(own.strength, factors.all), radius: own.radius });
  }
  for (const s of wastePollutionSources(state)) {
    out.push({ x: s.x, y: s.y, w: s.w, h: s.h, strength: scaled(s.strength, factors.all * factors.waste), radius: s.radius });
  }
  return out;
}

/** The air of the trees on every tile: −`per` a tree tile within `radius`, at least `max` (both negative). */
export function treeAir(state: GameState): Float64Array {
  const { width, height, tree } = state.world;
  const size = width * height;
  const out = new Float64Array(size);
  let any = false;
  const cells = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    if (tree[i] !== 0) {
      cells[i] = 1;
      any = true;
    }
  }
  if (!any) return out;
  const table = summedArea(width, height, cells);
  const { per, max, radius } = A.trees;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = squareSum(table, x, y, radius);
      if (n > 0) out[y * width + x] = Math.max(max, per * n);
    }
  }
  return out;
}

/** What a field was made of: the sources as numbers (x, y, w, h, strength, radius each) and the tree layer. */
interface AirCache {
  width: number;
  height: number;
  sources: Float64Array;
  trees: Uint8Array;
  field: Float64Array;
}

const cache = new WeakMap<GameState, AirCache>();

/**
 * `airSources` packed as numbers (x, y, w, h, strength, radius each), the same sources in the same order, written
 * without an object per building: even a cache hit of `airField` lists every source, once or twice a month close
 * on thousands of buildings (P3-11).
 */
function packedSources(state: GameState): Float64Array {
  const factors = airFactors(state);
  let out = new Float64Array(6 * 64);
  let n = 0;
  const push = (x: number, y: number, w: number, h: number, strength: number, radius: number): void => {
    if (n + 6 > out.length) {
      const grown = new Float64Array(out.length * 2);
      grown.set(out);
      out = grown;
    }
    out[n] = x;
    out[n + 1] = y;
    out[n + 2] = w;
    out[n + 3] = h;
    out[n + 4] = strength;
    out[n + 5] = radius;
    n += 6;
  };
  for (const b of state.buildings) {
    if (b.state !== 'active') continue;
    let strength: number;
    let radius: number;
    if (isZoneKey(b.kind)) {
      const table = A.zones[b.kind];
      const stage = stageKeyOf(b);
      strength = table.strength[stage];
      radius = table.radius[stage];
    } else {
      const spec = catalogSpec(b.kind);
      if (!spec || !spec.air || spec.role === 'waste') continue;
      strength = spec.air.strength;
      radius = spec.air.radius;
    }
    if (strength === 0) continue;
    push(b.x, b.y, b.w, b.h, scaled(strength, factors.all), radius);
  }
  for (const w of wastePollutionSources(state)) push(w.x, w.y, w.w, w.h, scaled(w.strength, factors.all * factors.waste), w.radius);
  return out.subarray(0, n);
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The signed air of every tile of the city now (row-major). Kept per state: rebuilt only when a source, its
 * strength, an ordinance, a tree or the map size changed; otherwise the array of the last call is returned
 * (it must not be written).
 */
export function airField(state: GameState): Float64Array {
  const { width, height, tree } = state.world;
  const sources = packedSources(state);
  const known = cache.get(state);
  if (known && known.width === width && known.height === height && sameNumbers(known.sources, sources) && sameNumbers(known.trees, tree)) {
    return known.field;
  }
  const field = new Float64Array(width * height);
  field.set(treeAir(state));
  for (let k = 0; k < sources.length / 6; k++) {
    const b = { x: sources[6 * k]!, y: sources[6 * k + 1]!, w: sources[6 * k + 2]!, h: sources[6 * k + 3]! };
    stampEdgeSource(width, height, field, b, sources[6 * k + 4]!, sources[6 * k + 5]!);
  }
  cache.set(state, { width, height, sources, trees: Uint8Array.from(tree), field });
  return field;
}

/**
 * The air of the city now with `extra` sources added (a placement preview): a copy, the cached field stays as it is.
 * The extra sources are taken as given (the caller applies the ordinances, `airFactors`).
 */
export function withAirSources(state: GameState, extra: readonly AirSource[]): Float64Array {
  const { width, height } = state.world;
  const field = Float64Array.from(airField(state));
  for (const s of extra) stampEdgeSource(width, height, field, s, s.strength, s.radius);
  return field;
}

/** The signed air of tile (x, y) now; 0 off the map. */
export function airAt(state: GameState, x: number, y: number): number {
  const { width, height } = state.world;
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  return airField(state)[y * width + x] ?? 0;
}

/** The pollution layer's value of a signed air sum: rounded, 0 below clean, at most `air.layerMax`. */
export function layerValue(air: number): number {
  return Math.round(Math.min(A.layerMax, Math.max(0, air)));
}
