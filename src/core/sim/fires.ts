// Fires of proto-3 (GAME_DESIGN proto-3 §11, ARCHITECTURE proto-3 §3, §5 step 6; P3-06): flammability,
// hotspots, random fires and putting them out by the fire field. Replaces the proto-2 draw (one fire a
// month from the sum of fire risk with the population ramp, P2-D56).
//
// - Flammability 0–255 of every finished building (BALANCE §19): R/C/I by zone and stage
//   (`fire.flammability`, AP-10), civic and utility kinds from the catalog; plus the street backlog's fire
//   term (proto-2 P2-05, in flammability points); × 1.25 without water, × 1.5 abandoned, × the Smoke
//   Detectors ordinance (0.95); at most 255. A construction site has none.
// - Hotspots: tiles of buildings at flammability ≥ 54 are hot; a disc of radius 8 around a tile holding at
//   least 40 hot tiles is a hotspot with a monthly fire chance by its count (7 / 15 / 20 / 25 % at 40 / 50 /
//   70 / 100, linear between). Discs are picked greedily by count (then tile index), their centres more
//   than two radii apart: no tile belongs to two. Rebuilt only when the hot tiles change (`fireHazard`
//   keeps the last per state, PLAN §8), not every tick.
// - The month (step 6 of the close): only active R/C/I burn, each at most once a month. Each hotspot, in
//   its order, draws its chance and, on a hit, one of the active R/C/I with a footprint tile in its disc,
//   weighted by flammability; then every active R/C/I not yet on fire, in id order, draws its random chance
//   (`random.chance` per `random.per` points of flammability). At most `maxPerMonth` fires: the draws stop
//   once there are.
// - Each fire draws once more: it goes out without damage with `extinguishChance` of the fire strength on
//   the building's footprint (none beyond every station's radius); otherwise the building burns out —
//   abandoned with cause `fire`, its street backlog left as a pile on its anchor tile (`burnBuilding`).
//
// Every draw comes from the city's own incident stream (`state.incidents.rng`, saved), never from the growth
// RNG; with fires off (`options.localFires`) nothing is drawn and the stream stays. A fire comes at the end
// of the month: the services, the waste and the taxes of the month stand, the stats after the close show
// the loss (fields.ts recomputes utilities and stats after a damaging fire). Pure but for the month step.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { LocalFireReport } from '../contracts.ts';
import { nextFloat } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { stageFlammability } from './stages.ts';
import { coverageField, footprintStrength, type CoverageField } from './coverage-field.ts';
import { burnBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { ordinanceFactor } from './ordinances.ts';
import { hasResource } from './utilities.ts';
import { streetWastePressure } from './waste-effects.ts';

const F = BALANCE.fire;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------- flammability

/** Flammability of a building before modifiers: R/C/I by developer type (P5-02, research 05), other kinds from the catalog. */
export function baseFlammability(b: Pick<Building, 'kind' | 'stage' | 'w' | 'h'> & Partial<Pick<Building, 'developer'>>): number {
  if (isZoneKey(b.kind)) return stageFlammability(b);
  return catalogSpec(b.kind)?.flammability ?? 0;
}

/** What changes a building's flammability (BALANCE §19, §7). */
export interface FlammabilityModifiers {
  /** It gets water now (`hasResource`); without it × `noWater`. */
  water: boolean;
  abandoned: boolean;
  /** The street backlog's fire term in proto-2 fire-risk points (`streetWastePressure(units).fireRisk`), 0 without. */
  wastePoints: number;
  /** `ordinanceFactor(state, 'flammability')`. */
  ordinance: number;
}

/**
 * Flammability from the base and the modifiers: `(base + wastePoints · wastePerPoint) × noWater? ×
 * abandoned? × ordinance`, 0..`fire.max` (unrounded: the hotspot threshold and the chance read it whole).
 */
export function flammability(base: number, m: FlammabilityModifiers): number {
  return flammabilityFrom(base, m.water, m.abandoned, m.wastePoints, m.ordinance);
}

/** `flammability` with plain arguments (the per-building loops: no object a building). */
function flammabilityFrom(base: number, water: boolean, abandoned: boolean, wastePoints: number, ordinance: number): number {
  let f = base + wastePoints * F.wastePerPoint;
  if (!water) f *= F.noWater;
  if (abandoned) f *= F.abandoned;
  return clamp(f * ordinance, 0, F.max);
}

const FREE_WASTE = BALANCE.waste.street.freePerBuilding;

/**
 * Flammability of a building now (0 while it is being built). `waste: false` leaves the street backlog out
 * (desirability: street waste has a term of its own there, P2-D21); `ordinance` — the caller's
 * `ordinanceFactor(state, 'flammability')`, computed when absent.
 */
export function flammabilityOf(state: GameState, b: Building, options: { waste?: boolean; ordinance?: number } = {}): number {
  if (b.state === 'construction') return 0;
  const waste = options.waste !== false && b.waste > FREE_WASTE && isZoneKey(b.kind) ? streetWastePressure(b.waste).fireRisk : 0;
  return flammabilityFrom(
    baseFlammability(b),
    hasResource(state.world, b, 'water'),
    b.state === 'abandoned',
    waste,
    options.ordinance ?? ordinanceFactor(state, 'flammability'),
  );
}

// ---------------------------------------------------------------- chances

/** Monthly chance of a random fire in an active R/C/I building of flammability `f` (AP-10): proportional to it. */
export function randomFireChance(f: number): number {
  return f > 0 ? (F.random.chance * f) / F.random.per : 0;
}

/**
 * Monthly fire chance of a hotspot with `tiles` hot tiles in its disc (BALANCE §19 P, RH): 0 below the
 * first point (40), the points' chances at 40 / 50 / 70 / 100, linear between them (AP-10), the last one above.
 */
export function hotspotChance(tiles: number): number {
  const xs = F.hotspot.tiles;
  const ys = F.hotspot.chance;
  if (!(tiles >= xs[0])) return 0;
  for (let k = 1; k < xs.length; k++) {
    const x1 = xs[k]!;
    if (tiles <= x1) {
      const x0 = xs[k - 1]!;
      return ys[k - 1]! + ((ys[k]! - ys[k - 1]!) * (tiles - x0)) / (x1 - x0);
    }
  }
  return ys[ys.length - 1]!;
}

/**
 * Chance that a fire in a building with fire strength `strength` on its footprint goes out without damage
 * (AP-10): `max · min(1, strength / full)` — 0 beyond every station's radius, 50 % at the edge of a station
 * at 100 %, 95 % from strength 100.
 */
export function extinguishChance(strength: number): number {
  if (!(strength > 0)) return 0;
  return F.extinguish.max * Math.min(1, strength / F.extinguish.full);
}

/**
 * Fire risk 0..100 of a building (the inspector, the maps, the fire term of desirability, the alerts): its
 * flammability on the 0–255 scale as a percentage, times the share of fires the fire strength on it would
 * not put out — whole points.
 */
export function fireRiskOf(f: number, strength: number): number {
  return clamp(Math.round(((100 * f) / F.max) * (1 - extinguishChance(strength))), 0, 100);
}

// ---------------------------------------------------------------- hotspots

/** One hotspot: the centre of its disc and how many hot tiles the disc holds. */
export interface Hotspot {
  tile: number;
  x: number;
  y: number;
  /** Hot tiles (flammability ≥ the threshold) within the radius of the centre. */
  tiles: number;
  /** Its fire chance a month (`hotspotChance`). */
  chance: number;
}

/** Offsets of the tiles within `radius` of a tile (tile centres, Euclidean), the tile itself included. */
function discOffsets(radius: number): readonly (readonly [number, number])[] {
  const out: [number, number][] = [];
  const r = Math.floor(radius);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= radius * radius) out.push([dx, dy]);
  return out;
}

const DISC = discOffsets(F.hotspot.radius);
/** Half-width of the disc on the row `dy` away from its centre (index `dy + R`): `|dx| ≤ ⌊√(r² − dy²)⌋`. */
const DISC_R = Math.floor(F.hotspot.radius);
const DISC_HALF = Array.from({ length: 2 * DISC_R + 1 }, (_, k) => Math.floor(Math.sqrt(F.hotspot.radius ** 2 - (k - DISC_R) ** 2)));

/**
 * Hot tiles within the hotspot radius of every tile of a `width × height` map with hot tiles `hot`: per
 * row prefix sums, then the disc as `2r + 1` row segments — O(tiles · (2r + 1)) whatever the hot tiles.
 */
export function hotCounts(width: number, height: number, hot: Uint8Array): Uint16Array {
  const stride = width + 1;
  const pre = new Uint16Array(height * stride);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      sum += hot[y * width + x] === 1 ? 1 : 0;
      pre[y * stride + x + 1] = sum;
    }
  }
  const counts = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    const dy0 = Math.max(-DISC_R, -y);
    const dy1 = Math.min(DISC_R, height - 1 - y);
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let dy = dy0; dy <= dy1; dy++) {
        const half = DISC_HALF[dy + DISC_R]!;
        const row = (y + dy) * stride;
        n += pre[row + Math.min(width, x + half + 1)]! - pre[row + Math.max(0, x - half)]!;
      }
      counts[y * width + x] = n;
    }
  }
  return counts;
}

/**
 * The hotspots of a map with hot tiles `hot`: every tile whose disc holds at least the minimum of hot tiles
 * is a candidate; candidates are taken by count (most first, then tile index), each one more than two radii
 * from every centre already taken, so the discs share no tile.
 */
export function findHotspots(width: number, height: number, hot: Uint8Array): Hotspot[] {
  const counts = hotCounts(width, height, hot);
  const min = F.hotspot.tiles[0];
  // Candidates by count, most first, then by tile index: buckets of the count (at most the disc's tiles).
  const buckets: number[][] = [];
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i]!;
    if (n >= min) (buckets[n] ??= []).push(i);
  }
  // A taken centre blocks every tile within two radii of it: a candidate there would share tiles with it.
  const apart = 2 * F.hotspot.radius;
  const reach = Math.floor(apart);
  const blocked = new Uint8Array(width * height);
  const out: Hotspot[] = [];
  for (let n = buckets.length - 1; n >= min; n--) {
    for (const i of buckets[n] ?? []) {
      if (blocked[i] === 1) continue;
      const x = i % width;
      const y = (i - x) / width;
      out.push({ tile: i, x, y, tiles: n, chance: hotspotChance(n) });
      for (let ty = Math.max(0, y - reach); ty <= Math.min(height - 1, y + reach); ty++) {
        const dy2 = (ty - y) * (ty - y);
        for (let tx = Math.max(0, x - reach); tx <= Math.min(width - 1, x + reach); tx++) {
          if ((tx - x) * (tx - x) + dy2 <= apart * apart) blocked[ty * width + tx] = 1;
        }
      }
    }
  }
  return out;
}

/** The fire hazard of one moment: flammability of every finished building, hot tiles and hotspots. */
export interface FireHazard {
  /** Flammability (street backlog included) by building id; construction sites are not listed. */
  flammability: Map<number, number>;
  /** 1 on the footprint tiles of buildings at or above the hotspot threshold (kept for the next call: do not write). */
  hot: Uint8Array;
  hotspots: readonly Hotspot[];
}

/** Hotspots already found, per state, with the hot tiles they came from. */
const hotspotCache = new WeakMap<GameState, { width: number; hot: Uint8Array; hotspots: readonly Hotspot[] }>();

function sameTiles(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The fire hazard of the city now. Flammability is computed for every building (O(buildings)); the
 * hotspots are kept per state and found again only when the hot tiles changed (compared tile by tile).
 */
export function fireHazard(state: GameState): FireHazard {
  const { width, height } = state.world;
  const ordinance = ordinanceFactor(state, 'flammability');
  const flammable = new Map<number, number>();
  const hot = new Uint8Array(width * height);
  let hotTiles = 0;
  for (const b of state.buildings) {
    if (b.state === 'construction') continue;
    const f = flammabilityOf(state, b, { ordinance });
    flammable.set(b.id, f);
    if (f < F.hotspot.threshold) continue;
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) hot[y * width + x] = 1;
    }
    hotTiles += b.w * b.h;
  }
  const known = hotspotCache.get(state);
  let hotspots: readonly Hotspot[];
  if (known && known.width === width && sameTiles(known.hot, hot)) hotspots = known.hotspots;
  else {
    hotspots = hotTiles < F.hotspot.tiles[0] ? [] : findHotspots(width, height, hot);
    hotspotCache.set(state, { width, hot, hotspots });
  }
  return { flammability: flammable, hot, hotspots };
}

/** Whether a footprint has a tile within the hotspot radius of `h`'s centre. */
export function inHotspot(h: Pick<Hotspot, 'x' | 'y'>, rect: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  const r2 = F.hotspot.radius * F.hotspot.radius;
  const dx = Math.max(rect.x - h.x, 0, h.x - (rect.x + rect.w - 1));
  const dy = Math.max(rect.y - h.y, 0, h.y - (rect.y + rect.h - 1));
  return dx * dx + dy * dy <= r2;
}

/** The hotspot a footprint lies in (it touches its disc), if any: discs share no tile, so at most one counts. */
export function hotspotOf(hazard: Pick<FireHazard, 'hotspots'>, rect: Pick<Building, 'x' | 'y' | 'w' | 'h'>): Hotspot | null {
  return hazard.hotspots.find((h) => inHotspot(h, rect)) ?? null;
}

/** Active R/C/I with a footprint tile in the disc of `h`, in id order: who may burn in its fire. */
export function hotspotBuildings(state: GameState, h: Hotspot): Building[] {
  const { width, height, building } = state.world;
  const ids = new Set<number>();
  for (const [dx, dy] of DISC) {
    const x = h.x + dx;
    const y = h.y + dy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const id = building[y * width + x] ?? 0;
    if (id !== 0) ids.add(id);
  }
  const out: Building[] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const b = state.buildingIndex.get(id);
    if (b && b.state === 'active' && isZoneKey(b.kind)) out.push(b);
  }
  return out;
}

// ---------------------------------------------------------------- the month

/** The fires of one month (see the header): applies the outcomes, emits a `localFire` event per fire. */
export function monthlyFires(
  state: GameState,
  ctx: ApplyContext,
  hazard: FireHazard = fireHazard(state),
  field: CoverageField = coverageField(state, 'fire'),
): LocalFireReport[] {
  if (!state.options.localFires) return [];
  const rng = state.incidents.rng;
  const out: LocalFireReport[] = [];
  const onFire = new Set<number>();
  const flammable = (b: Building): number => hazard.flammability.get(b.id) ?? 0;

  const ignite = (b: Building, cause: LocalFireReport['cause'], chance: number): void => {
    const strength = footprintStrength(field, b);
    const extinguish = extinguishChance(strength);
    onFire.add(b.id);
    const damaged = !(nextFloat(rng) < extinguish);
    if (damaged) burnBuilding(state, ctx, b as ZoneBuilding);
    const fire: LocalFireReport = {
      buildingId: b.id,
      tile: b.y * state.world.width + b.x,
      outcome: damaged ? 'damaged' : 'extinguished',
      cause,
      chance,
      flammability: flammable(b),
      strength,
      extinguishChance: extinguish,
    };
    out.push(fire);
    ctx.events.push({ kind: 'localFire', fire: { ...fire } });
  };

  for (const h of hazard.hotspots) {
    if (out.length >= F.maxPerMonth) return out;
    const candidates = hotspotBuildings(state, h).filter((b) => flammable(b) > 0 && !onFire.has(b.id));
    if (candidates.length === 0) continue;
    if (!(nextFloat(rng) < h.chance)) continue;
    let total = 0;
    for (const b of candidates) total += flammable(b);
    const target = nextFloat(rng) * total;
    let acc = 0;
    let picked = candidates[candidates.length - 1]!;
    for (const b of candidates) {
      acc += flammable(b);
      if (target < acc) {
        picked = b;
        break;
      }
    }
    ignite(picked, 'hotspot', h.chance);
  }
  for (const b of state.buildings) {
    if (out.length >= F.maxPerMonth) break;
    if (b.state !== 'active' || !isZoneKey(b.kind) || onFire.has(b.id)) continue;
    const chance = randomFireChance(flammable(b));
    if (!(chance > 0) || !(nextFloat(rng) < chance)) continue;
    ignite(b, 'random', chance);
  }
  return out;
}
