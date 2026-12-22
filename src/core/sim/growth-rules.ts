// Growth rules (GAME_DESIGN §6.2–6.3; proto-3 §7, P3-08; proto-5 §2–§4): what an empty lot needs to get a building,
// what a building needs to keep its stage and to grow, and the chances of the random steps. Checks return the reasons
// that block growth — an empty list means nothing does — so the simulation and the "why isn't it
// growing?" inspector (T15) share one set of rules. Everything here only reads the state.
// Proto-3 (SC4, BALANCE §10): power from stage 1 — an empty lot gets no building without it; a lot needs desirability
// ≥ 50; a building that lost what its stage needs lasts 6 months without power or water, 2 without a road
// (`troubleLimit`). Proto-5 (P5-02): stages 1–8 (I 1–3) up to what the lot's density allows, water from the stage its
// developer type needs it (`stageNeedsWater`, X38), a building grows onto a larger lot (`lots.ts`) — there is no 2×2
// merge any more —, and a steep lot holds lower stages (AP-43). P5-03 (`developers.ts`): a new building's type is
// drawn by demand among the types its zone and density allow that want to come and like the lot (desirability ≥ 50);
// a stage opens by the population of its own type and keeps the target shares; a building may grow into a richer type
// that displaces its own; one its type no longer likes passes to a poorer type or empties.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { DensityCode, densityOf, isZoneKey, RoadType, zoneKeyOf, type BuildingStage, type DeveloperType, type TileIndex, type TileRect, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { footprintRise } from '../world/terrain.ts';
import type { World } from '../world/world.ts';
import {
  allowedTypes,
  buildingDesirability,
  censusOf,
  displacersOf,
  isNew,
  poorerType,
  stageGate,
  stageThreshold,
  tooEmpty,
  typeDesirability,
  type TypeCandidate,
  type TypeCensus,
} from './developers.ts';
import { growthLot, isFarmLot, spawnLot, type GrowthLot, type Lot } from './lots.ts';
import { densityAllows, densityFor, isFarm, maxStageOf, slopeStageCap, stageNeedsWater, topStage } from './stages.ts';
import { joinedGrid, sourceGrids } from './power-grid.ts';
import { waterNetworkOf, waterNetworkWorks } from './water-grid.ts';
import { consumptionFactor, consumptionOf, spareCapacity, type Resource } from './utilities.ts';

const G = BALANCE.growth;
const ZG = BALANCE.zoneGrowth;
const TD = BALANCE.typeDemand;
const OCC = BALANCE.occupancy;
/** Points of a type's demand (±1 000) per point of proto-3's demand bounds (±100). */
const PER_BAR = TD.zoneBarDivisor;
export const RESOURCES: readonly Resource[] = ['power', 'water'];

/**
 * Why a lot or a building does not appear, keep its stage or grow. T15 maps the codes to texts and may
 * refine them (e.g. `no_road_access` → "the road nearby is not connected to the highway").
 */
export type GrowthBlockCode =
  /** Lot checks (`canSpawn`). */
  | 'no_zone'
  | 'on_road'
  | 'occupied'
  /** No road connected to the highway within the access radius of any footprint tile. */
  | 'no_road_access'
  /**
   * P5-03: no developer type the lot's zone and density allow wants to come (value: the highest demand among them, ±1 000;
   * required: 0, which a type's demand must exceed).
   */
  | 'zone_demand_negative'
  /** Upgrades need the demand of the building's type (or a richer one that may displace it) of at least `required` (±1 000). */
  | 'low_demand'
  /** No working producer in the network (or the building is not in it). */
  | 'no_power'
  | 'no_water'
  /** Producers exist but the building is not served, or spare capacity (value) is below the extra need (required). */
  | 'power_shortage'
  | 'water_shortage'
  | 'low_desirability'
  /**
   * P5-03 (GAME_DESIGN proto-5 §4): the population of the building's own type (value) has not reached the threshold of the
   * next stage (required).
   */
  | 'stage_threshold'
  /** P5-03 (AP-48): the next stage already has its target share of the type's buildings (value, required: percent). */
  | 'stage_share'
  /**
   * P5-03 (AP-55): the building's type likes its lot so little that it is under 30 % full (value: desirability, required:
   * the 50 it needs) — after 90 days it passes to a poorer type or is abandoned.
   */
  | 'too_empty'
  | 'under_construction'
  | 'abandoned'
  | 'max_level'
  /**
   * P5-02: no lot of the stage's sizes fits — for a new building around the empty tile (free tiles of its zone at a
   * density that allows it, a road along the front), for a growing one around its lot (free tiles and lower buildings
   * of its zone wholly inside).
   */
  | 'no_lot'
  /** P5-02 (AP-43): the lot rises too much for the stage (value: the rise in metres, required: the stage it allows). */
  | 'too_steep'
  /**
   * The lot's density (proto-2, GAME_DESIGN §1) does not allow the next stage. Value: the lowest `DensityCode` of the
   * lot, required: the code the stage needs. The simulation's one reason (`canUpgrade`); the inspector's checklist
   * lists it with the other conditions of the step (`upgradeBlocks`, P2-D51).
   */
  | 'density_limit';

export interface GrowthBlock {
  code: GrowthBlockCode;
  /** Current value of the checked quantity: demand, desirability, population of the type, a share, spare capacity. */
  value?: number;
  /** What the rule needs. */
  required?: number;
}

/** A measured condition of a growth step: the quantity now and the bound the rule compares it with. */
export interface GrowthBound {
  value: number;
  required: number;
}

/** The block `code` with the bound's numbers when the quantity falls short of it (`value < required`), else null. */
export function boundBlock(code: GrowthBlockCode, bound: GrowthBound): GrowthBlock | null {
  return bound.value < bound.required ? { code, ...bound } : null;
}

/** R/C/I building (utilities never grow). */
export type ZoneBuilding = Building & { kind: ZoneKey };

export function isZoneBuilding(b: Building): b is ZoneBuilding {
  return isZoneKey(b.kind);
}

/**
 * `density_limit` when a lot of `rect` of `zone` is zoned below what `stage` needs, else null. The one density check
 * of upgrades and the inspector (GAME_DESIGN §1): a building above its density keeps its stage, it only cannot grow.
 */
export function densityBlock(world: World, zone: ZoneKey, rect: TileRect, stage: number): GrowthBlock | null {
  const lowest = lowestDensity(world, rect);
  if (densityAllows(zone, densityOf(lowest) ?? 'none', stage)) return null;
  return { code: 'density_limit', value: lowest, required: DensityCode[densityFor(zone, stage)] };
}

/** The lowest `DensityCode` of the lots of `rect` (a footprint): what `densityBlock` checks. */
export function lowestDensity(world: World, rect: TileRect): number {
  let lowest: number = DensityCode.high;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) lowest = Math.min(lowest, world.density[y * world.width + x] ?? 0);
  }
  return lowest;
}

/**
 * Whether a building at `stage` needs the resource: power from stage 1 (GAME_DESIGN proto-3 §7), water from the stage
 * its developer type needs it (P5-02, X38: `stageNeedsWater`; a farm never).
 */
export function stageRequires(b: Pick<Building, 'kind' | 'stage'> & Partial<Pick<Building, 'developer'>>, resource: Resource): boolean {
  return resource === 'power' ? b.stage >= ZG.requiresFromStage.power : stageNeedsWater(b);
}

/**
 * Months in a row a building may fail its stage before it drops a stage or is abandoned (GAME_DESIGN proto-3
 * §7, BALANCE §10): by the cause now — 2 without a road (`no_road_access` among `blocks`), 6 without power or
 * water. The counter (`troubleMonths`) is one; only the limit follows the cause.
 */
export function troubleLimit(blocks: readonly GrowthBlock[]): number {
  return blocks.some((b) => b.code === 'no_road_access') ? ZG.troubleMonths.road : ZG.troubleMonths.resource;
}

/** Any footprint tile has road access (a road connected to the highway within the radius). */
export function hasRoadAccess(state: GameState, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): boolean {
  const { width, access } = state.world;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) if (access[y * width + x] === 1) return true;
  }
  return false;
}

function shortageCode(resource: Resource): GrowthBlockCode {
  return resource === 'power' ? 'power_shortage' : 'water_shortage';
}

/**
 * Whether a building or lot at `at` has a source of `resource` at all: power — its grid has a working plant (P4-01;
 * every building and zone lot is a conductor, so it has a grid); water — the network that waters it has a working
 * pump or tower (P4-02).
 */
function hasSource(state: GameState, at: Pick<Building, 'x' | 'y' | 'w' | 'h'>, resource: Resource): boolean {
  if (resource === 'power') return joinedGrid(state, sourceGrids(state, at)).supply > 0;
  return waterNetworkWorks(state, waterNetworkOf(state, at));
}

/** `no_*` when nothing supplies the building (`hasSource`), else `*_shortage`. */
function missingResource(state: GameState, b: Building, resource: Resource): GrowthBlockCode {
  if (!hasSource(state, b, resource)) return resource === 'power' ? 'no_power' : 'no_water';
  return shortageCode(resource);
}

/**
 * Requirements of `stage` (default: the building's own) for building `b` (GAME_DESIGN §6.2): road
 * access, then power and water by the layers — a consumer's tiles show whether it is served, other
 * tiles whether the network reaches them with capacity to spare (D-34). A lot shows one value.
 */
export function checkRequirements(state: GameState, b: Building, stage: number = b.stage, developer: Building['developer'] = b.developer): GrowthBlock[] {
  const { world } = state;
  const out: GrowthBlock[] = [];
  if (!hasRoadAccess(state, b)) out.push({ code: 'no_road_access' });
  const i = b.y * world.width + b.x;
  for (const r of RESOURCES) {
    if (stageRequires({ ...b, developer, stage: stage as BuildingStage }, r) && world[r][i] !== 1) out.push({ code: missingResource(state, b, r) });
  }
  return out;
}

/** The demand of a developer type now (±1 000). */
export function typeDemandOf(state: GameState, type: DeveloperType): number {
  return state.economy.typeDemand[type];
}

/**
 * The demand of the types a new building on tile `i` may be and the bound one of them must exceed (P5-03: a type is
 * chosen only with positive demand, research 03 «Порядок застройки»): value — the highest demand among the types the
 * tile's zone and density allow.
 */
export function spawnDemand(state: GameState, zone: ZoneKey, i?: TileIndex): GrowthBound {
  const types = i === undefined ? [] : allowedTypes(zone, densityOf(state.world.density[i] ?? 0) ?? 'none');
  const value = types.length === 0 ? 0 : Math.max(...types.map((t) => typeDemandOf(state, t)));
  return { value, required: 0 };
}

/** The desirability of lot `i` for the type that likes it most among `types` (bridge: its zone's) and the least a new building needs there. */
export function spawnDesirability(state: GameState, i: TileIndex, types: readonly DeveloperType[] = []): GrowthBound {
  const value = types.length === 0 ? (state.world.desirability[i] ?? 0) : Math.max(...types.map((t) => typeDesirability(state, i, t)));
  return { value, required: ZG.minDesirability };
}

/** A stage-1 building of `type` as it would stand on `lot`: what the lot's checks price. */
function firstBuilding(zone: ZoneKey, developer: DeveloperType, lot: TileRect): Pick<Building, 'kind' | 'stage' | 'x' | 'y' | 'w' | 'h' | 'developer'> {
  return { kind: zone, stage: 1, developer, x: lot.x, y: lot.y, w: lot.w, h: lot.h };
}

/**
 * Reasons an empty lot gets no building (GAME_DESIGN proto-3 §7, proto-5 §2): road access, power for stage 1 (its layer:
 * the lot's grid has a working plant and power to spare, P4-01), a developer type the zone and density allow with
 * positive demand (P5-03), desirability of at least `zoneGrowth.minDesirability` for one of them (BALANCE §10, §13 P;
 * above it desirability only raises the chance), water for the types that need it from stage 1 (R§§§, Cs§§§, Co§§§,
 * IHT: X38), a lot of the stage's sizes around the tile (`spawnLot`, P5-02) and spare capacity for its first building.
 */
export function canSpawn(state: GameState, i: TileIndex): GrowthBlock[] {
  return planSpawn(state, i).blocks;
}

/** What `planSpawn` found: the reasons and, when there are none, the lot and the types a draw chooses from (by demand). */
export interface SpawnPlan {
  blocks: GrowthBlock[];
  lot: Lot | null;
  candidates: TypeCandidate[];
}

/** The reasons of `canSpawn` and, when there are none, the lot the new building takes and its candidate types. */
export function planSpawn(state: GameState, i: TileIndex): SpawnPlan {
  const none = (blocks: GrowthBlock[]): SpawnPlan => ({ blocks, lot: null, candidates: [] });
  const { world } = state;
  const zone = zoneKeyOf(world.zone[i] ?? 0);
  if (!zone) return none([{ code: 'no_zone' }]);
  if (world.road[i] !== RoadType.None) return none([{ code: 'on_road' }]);
  if (world.building[i] !== 0) return none([{ code: 'occupied' }]);
  const out: GrowthBlock[] = [];
  if (world.access[i] !== 1) out.push({ code: 'no_road_access' });
  const x = i % world.width;
  const tile = { x, y: (i - x) / world.width, w: 1, h: 1 };
  if (world.power[i] !== 1) out.push({ code: hasSource(state, tile, 'power') ? 'power_shortage' : 'no_power' });
  const allowed = allowedTypes(zone, densityOf(world.density[i] ?? 0) ?? 'none');
  const wanted = allowed.filter((t) => typeDemandOf(state, t) > 0);
  if (wanted.length === 0) out.push({ code: 'zone_demand_negative', ...spawnDemand(state, zone, i) });
  const liked = wanted.filter((t) => typeDesirability(state, i, t) >= ZG.minDesirability);
  if (wanted.length > 0 && liked.length === 0) {
    const low = boundBlock('low_desirability', spawnDesirability(state, i, wanted));
    if (low) out.push(low);
  }
  // Types that need water from stage 1 come only where it is.
  const watered = liked.filter((t) => !stageRequires({ kind: zone, stage: 1, developer: t }, 'water') || world.water[i] === 1);
  if (liked.length > 0 && watered.length === 0) out.push({ code: hasSource(state, tile, 'water') ? 'water_shortage' : 'no_water' });
  const lot = spawnLot(state, zone, i);
  if (!lot) out.push({ code: 'no_lot' });
  const priced = watered.length > 0 ? watered : allowed;
  const first = priced[0];
  if (first !== undefined) checkCapacity(state, [], firstBuilding(zone, first, lot ?? tile), out);
  if (out.length > 0 || !lot) return none(out);
  const fits = watered.filter((t) => checkCapacity(state, [], firstBuilding(zone, t, lot), []).length === 0);
  return { blocks: [], lot, candidates: fits.map((t) => ({ type: t, weight: typeDemandOf(state, t) })) };
}

/** The state that stops a building from being evaluated at all, if any. */
export function stateBlock(b: Building): GrowthBlock | null {
  if (b.state === 'construction') return { code: 'under_construction' };
  if (b.state === 'abandoned') return { code: 'abandoned' };
  return null;
}

/** Extra consumption of `resource` when the active buildings `from` become one active `to`, × the ordinances' `factor`. */
export function extraConsumption(
  from: readonly Building[],
  to: Pick<Building, 'kind' | 'stage' | 'w' | 'h'> & Partial<Pick<Building, 'developer'>>,
  resource: Resource,
  factor = 1,
): number {
  let now = 0;
  for (const b of from) now += consumptionOf(b, resource, factor);
  return consumptionOf({ ...to, state: 'active' }, resource, factor) - now;
}

/**
 * `*_shortage` for every resource whose spare capacity at `to` (power: its grid's, P4-01; stats plus this month's
 * reservations) is below the extra consumption, skipping resources already blocked in `out`. Appends to `out`.
 */
export function checkCapacity(
  state: GameState,
  from: readonly Building[],
  to: Pick<Building, 'kind' | 'stage' | 'x' | 'y' | 'w' | 'h'> & Partial<Pick<Building, 'developer'>>,
  out: GrowthBlock[],
): GrowthBlock[] {
  for (const r of RESOURCES) {
    const code = shortageCode(r);
    if (out.some((x) => x.code === code || x.code === (r === 'power' ? 'no_power' : 'no_water'))) continue;
    const extra = extraConsumption(from, to, r, consumptionFactor(state, r));
    const spare = spareCapacity(state, r, to);
    if (extra > 0 && spare < extra) out.push({ code, value: spare, required: extra });
  }
  return out;
}

/** The measured conditions of a building's next stage for a type: its demand, its population and the stage's threshold, the lot's desirability. */
export interface UpgradeBounds {
  demand: GrowthBound;
  stage: GrowthBound;
  desirability: GrowthBound;
}

/**
 * Demand of `type` (default: the building's own), the population of that type with the threshold of stage `next`
 * (GAME_DESIGN proto-5 §4), and the desirability of the lot for it (bridge: its zone's) with the 50 it needs.
 */
export function upgradeBounds(state: GameState, b: ZoneBuilding, next: number, type: DeveloperType = b.developer as DeveloperType): UpgradeBounds {
  return {
    demand: { value: typeDemandOf(state, type), required: G.upgradeMinDemand * PER_BAR },
    stage: { value: state.stats.typePopulation[type], required: stageThreshold(type, next) },
    desirability: { value: buildingDesirability(state, b, type), required: ZG.minDesirability },
  };
}

/**
 * Every condition of stage `next` of a building for `type` (default: its own) but its density and lot (GAME_DESIGN
 * §6.3, item 3; proto-5 §4): the type's demand, the threshold and share of the stage for the type (`stageGate`), the
 * lot's desirability for it and the requirements of the next stage. `planUpgrade` runs it for its own type and the
 * richer types that may displace it; the inspector's checklist for its own type.
 */
export function upgradeBlocks(state: GameState, b: ZoneBuilding, next: number, type: DeveloperType = b.developer as DeveloperType, census: TypeCensus = censusOf(state)): GrowthBlock[] {
  const m = upgradeBounds(state, b, next, type);
  const out: GrowthBlock[] = [];
  const demand = boundBlock('low_demand', m.demand);
  if (demand) out.push(demand);
  const gate = stageGate(type, next, state.stats.typePopulation[type], census);
  if (gate) out.push(gate);
  const desirability = boundBlock('low_desirability', m.desirability);
  if (desirability) out.push(desirability);
  out.push(...checkRequirements(state, b, next, type));
  return out;
}

/** The highest stage a building may reach where it stands: its zone's top, its lot's density and slope (AP-43). */
export function stageCeiling(state: GameState, b: ZoneBuilding): number {
  if (isFarm(b)) return 1;
  const density = densityOf(lowestDensity(state.world, b)) ?? 'none';
  return Math.min(topStage(b.kind), maxStageOf(b.kind, density), slopeStageCap(b.kind, footprintRise(state.world, b)));
}

/** What `canUpgrade` found: the reasons, and when there are none the next stage, the lot it takes and the types to draw from. */
export interface UpgradePlan {
  blocks: GrowthBlock[];
  next: number;
  lot: GrowthLot | null;
  /** The building's own type and the richer ones that may displace it (P5-03), each passing `upgradeBlocks`, weighted by demand. */
  candidates: TypeCandidate[];
}

/**
 * The types that may own the building at its next stage (research 03, C01 p. 117–119: a rebuild only for a higher
 * stage or a richer type): its own and the richer types that displace it (`developers.displaces`), those its lot's
 * density allows, in the canonical order.
 */
export function upgradeTypes(state: GameState, b: ZoneBuilding): DeveloperType[] {
  const own = b.developer as DeveloperType;
  const density = densityOf(lowestDensity(state.world, b)) ?? 'none';
  const allowed = allowedTypes(b.kind, density);
  return [own, ...displacersOf(own)].filter((t) => t === own || allowed.includes(t));
}

/**
 * Reasons a building does not go up a stage (GAME_DESIGN §6.3, item 3; proto-5 §2, §4): the density of its lot (alone,
 * proto-2 §1) and its slope (AP-43); then the conditions of the next stage for its own type (`upgradeBlocks`) — unless a
 * richer type that may displace it passes them all —; then a lot of the next stage's sizes (`growthLot`, P5-02: in
 * place or larger, absorbing lower or poorer neighbours) and spare capacity for what the larger building draws. The
 * chance (`upgradeChance`) is not a reason.
 */
export function planUpgrade(state: GameState, b: Building, census: TypeCensus = censusOf(state)): UpgradePlan {
  const stop = (blocks: GrowthBlock[], next: number): UpgradePlan => ({ blocks, next, lot: null, candidates: [] });
  const blocked = stateBlock(b);
  if (blocked) return stop([blocked], b.stage);
  if (!isZoneBuilding(b) || isFarm(b) || b.stage >= topStage(b.kind) || b.developer === 'none') return stop([{ code: 'max_level' }], b.stage);
  const next = b.stage + 1;
  const limit = densityBlock(state.world, b.kind, b, next);
  if (limit) return stop([limit], next);
  const rise = footprintRise(state.world, b);
  if (slopeStageCap(b.kind, rise) < next) return stop([{ code: 'too_steep', value: rise, required: slopeStageCap(b.kind, rise) }], next);
  const own = upgradeBlocks(state, b, next, b.developer, census);
  const passing = upgradeTypes(state, b).filter((t) => (t === b.developer ? own.length === 0 : upgradeBlocks(state, b, next, t, census).length === 0));
  if (passing.length === 0) return stop(own, next);
  const lot = growthLot(state, b, next);
  if (!lot) return stop([{ code: 'no_lot' }], next);
  const absorbed = lot.absorbed.map((id) => state.buildingIndex.get(id)).filter((o): o is Building => o !== undefined);
  const priced = passing.filter((t) => checkCapacity(state, [b, ...absorbed], { ...b, ...lot.lot, stage: next as BuildingStage, developer: t }, []).length === 0);
  if (priced.length === 0) {
    const out = checkCapacity(state, [b, ...absorbed], { ...b, ...lot.lot, stage: next as BuildingStage, developer: passing[0]! }, []);
    return stop(out, next);
  }
  return { blocks: [], next, lot, candidates: priced.map((t) => ({ type: t, weight: typeDemandOf(state, t) })) };
}

/** The reasons of `planUpgrade` alone. */
export function canUpgrade(state: GameState, b: Building): GrowthBlock[] {
  return planUpgrade(state, b).blocks;
}

/**
 * The resource a step waits for alone: every block is one resource's (`no_power` / `power_shortage` or
 * `no_water` / `water_shortage`), else `null` — an empty lot held back only by power, stage 1 only by the water
 * of stage 2, stage 2 only by spare capacity. The monthly `power_needed` / `water_needed` hints count these lots
 * and buildings, and the city summary lists them (P2-D43).
 */
export function waitingOnlyFor(blocks: readonly GrowthBlock[]): Resource | null {
  const only = (codes: readonly GrowthBlockCode[]): boolean => blocks.length > 0 && blocks.every((x) => codes.includes(x.code));
  if (only(['no_power', 'power_shortage'])) return 'power';
  if (only(['no_water', 'water_shortage'])) return 'water';
  return null;
}

function clamp01(p: number): number {
  return Math.min(1, Math.max(0, p));
}

/** The strongest demand among `candidates` (±1 000), 0 without any. */
function topDemand(candidates: readonly TypeCandidate[]): number {
  return candidates.reduce((a, c) => Math.max(a, c.weight), 0);
}

/**
 * Monthly chance that an empty lot that passes `canSpawn` gets a building: the pull of the positive demand of its
 * candidate types (their strongest, on proto-3's scale) plus speculative building ahead of demand (D-43), both scaled
 * by the lot's desirability.
 */
export function spawnChance(state: GameState, candidates: readonly TypeCandidate[], desirability: number): number {
  const pull = G.spawnBase * (Math.max(0, topDemand(candidates)) / TD.scale);
  return clamp01((pull + G.speculativeChance) * (G.spawnDesirabilityBias + desirability / 100));
}

/** Monthly chance of an upgrade once `canUpgrade` is empty: by the strongest demand among its candidate types. */
export function upgradeChance(_state: GameState, candidates: readonly TypeCandidate[]): number {
  return clamp01(G.upgradeBase * (topDemand(candidates) / TD.scale));
}

/** Monthly chance that an active building is abandoned for lack of demand for its type (0 above `abandon.demandBelow` × 10). */
export function abandonChance(state: GameState, b: Pick<Building, 'developer' | 'kind'>): number {
  if (b.developer === 'none') return 0;
  const { demandBelow, base, span } = G.abandon;
  const demand = typeDemandOf(state, b.developer) / PER_BAR;
  return demand < demandBelow ? clamp01((base * (demandBelow - demand)) / span) : 0;
}

/** Monthly chance that an abandoned building is torn down so the lot can grow again (by its zone's bar). */
export function clearChance(state: GameState, zone: ZoneKey): number {
  const { demandAbove, chance } = G.abandonedSelfClear;
  return state.economy.demand[zone] > demandAbove ? chance : 0;
}

/**
 * Whether a building empties (P5-03, AP-55): under 30 % full — its type likes the lot so little (desirability below 24
 * for its type) — and no longer new (90 days): it is abandoned.
 */
export function emptyBlock(state: GameState, b: ZoneBuilding): GrowthBlock | null {
  const d = buildingDesirability(state, b);
  return tooEmpty(d) ? { code: 'too_empty', value: d, required: Math.ceil(OCC.minShare * OCC.full) } : null;
}

/**
 * The type that takes a building over when its own type likes the lot less than it needs (GAME_DESIGN proto-5 §2,
 * BALANCE §9 P, C01 p. 59): desirability below 50 for its type, and one wealth level down (`developers.poorer`) its lot's
 * density allows a type that likes it (≥ 50); `null` — its type still likes it, or no poorer one does. Until P5-05 every
 * type of a zone reads the zone's desirability (the bridge of P5-D17), so none does.
 */
export function declineType(state: GameState, b: ZoneBuilding): DeveloperType | null {
  if (b.developer === 'none' || buildingDesirability(state, b) >= ZG.minDesirability) return null;
  const poorer = poorerType(b.developer);
  if (poorer === null) return null;
  const density = densityOf(lowestDensity(state.world, b)) ?? 'none';
  if (!allowedTypes(b.kind, density).includes(poorer)) return null;
  return buildingDesirability(state, b, poorer) >= ZG.minDesirability ? poorer : null;
}

/** Whether a building is new enough not to empty (90 days, AP-55). */
export function staysNew(state: GameState, b: Building): boolean {
  return isNew(state, b);
}

/**
 * Reasons an abandoned building does not find occupants of its type again (research 03, C01 p. 119: the developer fills
 * abandoned buildings first): it emptied in decline (a fire or a sinkhole leaves a wreck), its type has positive demand,
 * likes the lot (desirability ≥ 50) and the requirements of its stage hold (road, power, water).
 */
export function reoccupyBlocks(state: GameState, b: ZoneBuilding): GrowthBlock[] {
  if (b.state !== 'abandoned' || b.abandonCause !== 'decline' || b.developer === 'none') return [{ code: 'abandoned' }];
  const out: GrowthBlock[] = [];
  const demand = typeDemandOf(state, b.developer);
  if (!(demand > 0)) out.push({ code: 'zone_demand_negative', value: demand, required: 0 });
  const empty = emptyBlock(state, b);
  if (empty) out.push({ code: 'low_desirability', value: empty.value, required: empty.required });
  out.push(...checkRequirements(state, b));
  return out;
}
