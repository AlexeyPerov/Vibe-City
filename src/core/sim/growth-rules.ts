// Growth rules (GAME_DESIGN §6.2–6.3): what an empty lot needs to get a building, what a building
// needs to keep its stage and to grow, and the chances of the random steps. Checks return the reasons
// that block growth — an empty list means nothing does — so the simulation and the "why isn't it
// growing?" inspector (T15) share one set of rules. Everything here only reads the state.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import {
  DensityCode,
  densityOf,
  isZoneKey,
  RoadType,
  ZONE_DENSITIES,
  zoneKeyOf,
  type Density,
  type StageKey,
  type TileIndex,
  type TileRect,
  type ZoneDensity,
  type ZoneKey,
} from '../types.ts';
import { stageKeyOf, type Building } from '../world/buildings.ts';
import type { World } from '../world/world.ts';
import { consumptionOf, spareCapacity, type Resource } from './utilities.ts';

const G = BALANCE.growth;
const D = BALANCE.density;
const DAYS = BALANCE.time.daysPerMonth;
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
  /** Spawning needs demand above `spawnMinDemand` (value: demand, required: the bound). */
  | 'zone_demand_negative'
  /** Upgrades and merges need demand of at least `required`. */
  | 'low_demand'
  /** No working producer in the network (or the building is not in it). */
  | 'no_power'
  | 'no_water'
  /** Producers exist but the building is not served, or spare capacity (value) is below the extra need (required). */
  | 'power_shortage'
  | 'water_shortage'
  | 'low_desirability'
  /** Value: age in whole months, required: the minimum age of the next stage. */
  | 'too_young'
  | 'under_construction'
  | 'abandoned'
  | 'max_level'
  /** The 2×2 square is not four active stage-3 buildings of this zone. */
  | 'no_merge_partners'
  /**
   * The lot's density (proto-2, GAME_DESIGN §1) does not allow the next stage, or a tile of the merge
   * square is not `high`. Value: the lowest `DensityCode` of the lots, required: the code the stage needs.
   * The only reason given: no other condition matters until the density is raised.
   */
  | 'density_limit';

export interface GrowthBlock {
  code: GrowthBlockCode;
  /** Current value of the checked quantity: demand, desirability, age in months, spare capacity. */
  value?: number;
  /** What the rule needs. */
  required?: number;
}

/** R/C/I building (utilities never grow). */
export type ZoneBuilding = Building & { kind: ZoneKey };

export function isZoneBuilding(b: Building): b is ZoneBuilding {
  return isZoneKey(b.kind);
}

/** Density a 2×2 merge needs on all four lots (GAME_DESIGN §1). */
export const MERGE_DENSITY: ZoneDensity = 'high';

/** Lowest density that allows `stage` (`density.maxStage`); a 2×2 merge needs `MERGE_DENSITY`. */
export function densityFor(stage: StageKey): ZoneDensity {
  if (stage === 'big') return MERGE_DENSITY;
  const density = ZONE_DENSITIES.find((d) => D.maxStage[d] >= stage);
  if (!density) throw new Error(`No density allows stage ${stage}`);
  return density;
}

/** Whether a lot of `density` may hold (or grow) a building of `stage`; `none` allows nothing. */
export function densityAllows(density: Density, stage: StageKey): boolean {
  if (density === 'none') return false;
  return stage === 'big' ? density === MERGE_DENSITY : D.maxStage[density] >= stage;
}

/**
 * `density_limit` when a lot of `rect` (a footprint or a merge square) is zoned below what `stage`
 * needs, else null. The one density check of upgrades, merges and the inspector (GAME_DESIGN §1):
 * a building above its density keeps its stage, it only cannot grow further.
 */
export function densityBlock(world: World, rect: TileRect, stage: StageKey): GrowthBlock | null {
  let lowest: number = DensityCode.high;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) lowest = Math.min(lowest, world.density[y * world.width + x] ?? 0);
  }
  if (densityAllows(densityOf(lowest) ?? 'none', stage)) return null;
  return { code: 'density_limit', value: lowest, required: DensityCode[densityFor(stage)] };
}

/** Whether a stage needs the resource (GAME_DESIGN §6.2): power from stage 2, water from 3, a 2×2 both. */
export function stageRequires(stage: StageKey, resource: Resource): boolean {
  return stage === 'big' || stage >= G.requiresFromStage[resource];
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

/** `no_*` when the network has no working producer or the building is not in it, else `*_shortage`. */
function missingResource(state: GameState, b: Building, resource: Resource): GrowthBlockCode {
  const supply = resource === 'power' ? state.stats.powerSupply : state.stats.waterSupply;
  if (supply === 0 || !hasRoadAccess(state, b)) return resource === 'power' ? 'no_power' : 'no_water';
  return shortageCode(resource);
}

/**
 * Requirements of `stage` (default: the building's own) for building `b` (GAME_DESIGN §6.2): road
 * access, then power and water by the layers — a consumer's tiles show whether it is served, other
 * tiles whether the network reaches them with capacity to spare (D-34). A 2×2 shows one value.
 */
export function checkRequirements(state: GameState, b: Building, stage: StageKey = stageKeyOf(b)): GrowthBlock[] {
  const { world } = state;
  const out: GrowthBlock[] = [];
  if (!hasRoadAccess(state, b)) out.push({ code: 'no_road_access' });
  const i = b.y * world.width + b.x;
  for (const r of RESOURCES) {
    if (stageRequires(stage, r) && world[r][i] !== 1) out.push({ code: missingResource(state, b, r) });
  }
  return out;
}

/** Reasons an empty lot gets no building (GAME_DESIGN §6.3); desirability only changes the chance. */
export function canSpawn(state: GameState, i: TileIndex): GrowthBlock[] {
  const { world } = state;
  const zone = zoneKeyOf(world.zone[i] ?? 0);
  if (!zone) return [{ code: 'no_zone' }];
  if (world.road[i] !== RoadType.None) return [{ code: 'on_road' }];
  if (world.building[i] !== 0) return [{ code: 'occupied' }];
  const out: GrowthBlock[] = [];
  if (world.access[i] !== 1) out.push({ code: 'no_road_access' });
  const demand = state.economy.demand[zone];
  if (!(demand > G.spawnMinDemand)) out.push({ code: 'zone_demand_negative', value: demand, required: G.spawnMinDemand });
  return out;
}

/** The state that stops a building from being evaluated at all, if any. */
export function stateBlock(b: Building): GrowthBlock | null {
  if (b.state === 'construction') return { code: 'under_construction' };
  if (b.state === 'abandoned') return { code: 'abandoned' };
  return null;
}

/** Extra consumption of `resource` when the active buildings `from` become one active `to`. */
export function extraConsumption(
  from: readonly Building[],
  to: Pick<Building, 'kind' | 'level' | 'w' | 'h'>,
  resource: Resource,
): number {
  let now = 0;
  for (const b of from) now += consumptionOf(b, resource);
  return consumptionOf({ ...to, state: 'active' }, resource) - now;
}

/**
 * `*_shortage` for every resource whose spare capacity (stats plus this month's reservations) is
 * below the extra consumption, skipping resources already blocked in `out`. Appends to `out`.
 */
export function checkCapacity(
  state: GameState,
  from: readonly Building[],
  to: Pick<Building, 'kind' | 'level' | 'w' | 'h'>,
  out: GrowthBlock[],
): GrowthBlock[] {
  for (const r of RESOURCES) {
    const code = shortageCode(r);
    if (out.some((x) => x.code === code || x.code === (r === 'power' ? 'no_power' : 'no_water'))) continue;
    const extra = extraConsumption(from, to, r);
    const spare = spareCapacity(state, r);
    if (extra > 0 && spare < extra) out.push({ code, value: spare, required: extra });
  }
  return out;
}

/**
 * Reasons a 1×1 building does not go up a stage (GAME_DESIGN §6.3, item 3): the density of its lot
 * (alone, proto-2 §1), then demand, age, desirability, the requirements of the next stage and spare
 * capacity for the extra consumption. The chance (`upgradeChance`) is not a reason.
 */
export function canUpgrade(state: GameState, b: Building): GrowthBlock[] {
  const blocked = stateBlock(b);
  if (blocked) return [blocked];
  if (!isZoneBuilding(b) || stageKeyOf(b) === 'big' || b.level === 3) return [{ code: 'max_level' }];
  const next = b.level === 1 ? 2 : 3;
  const limit = densityBlock(state.world, b, next);
  if (limit) return [limit];
  const out: GrowthBlock[] = [];
  const demand = state.economy.demand[b.kind];
  if (demand < G.upgradeMinDemand) out.push({ code: 'low_demand', value: demand, required: G.upgradeMinDemand });
  const age = state.tick - b.bornAt;
  const minAge = G.minAgeMonths[next];
  if (age < minAge * DAYS) out.push({ code: 'too_young', value: Math.floor(age / DAYS), required: minAge });
  const desirability = state.world.desirability[b.y * state.world.width + b.x] ?? 0;
  const threshold = G.levelThreshold[b.kind][next];
  if (desirability < threshold) out.push({ code: 'low_desirability', value: desirability, required: threshold });
  out.push(...checkRequirements(state, b, next));
  return checkCapacity(state, [b], { ...b, level: next }, out);
}

/**
 * The resource an upgrade waits for alone (`canUpgrade` blocks): stage 1 held back only by power, stage 2
 * only by water, else `null`. The monthly `power_needed` / `water_needed` hints count these buildings, and
 * the city summary lists them (P2-D43).
 */
export function waitingOnlyFor(b: Pick<Building, 'level'>, blocks: readonly GrowthBlock[]): Resource | null {
  const only = (codes: readonly GrowthBlockCode[]): boolean => blocks.length > 0 && blocks.every((x) => codes.includes(x.code));
  if (b.level === 1 && only(['no_power', 'power_shortage'])) return 'power';
  if (b.level === 2 && only(['no_water', 'water_shortage'])) return 'water';
  return null;
}

function clamp01(p: number): number {
  return Math.min(1, Math.max(0, p));
}

/**
 * Monthly chance that an empty lot that passes `canSpawn` gets a building: the pull of positive demand
 * plus speculative building ahead of demand (D-43), both scaled by the lot's desirability.
 */
export function spawnChance(state: GameState, zone: ZoneKey, desirability: number): number {
  const pull = G.spawnBase * (Math.max(0, state.economy.demand[zone]) / 100);
  return clamp01((pull + G.speculativeChance) * (G.spawnDesirabilityBias + desirability / 100));
}

/** Monthly chance of an upgrade once `canUpgrade` is empty. */
export function upgradeChance(state: GameState, zone: ZoneKey): number {
  return clamp01(G.upgradeBase * (state.economy.demand[zone] / 100));
}

/** Monthly chance that an active building is abandoned for lack of demand (0 above `abandon.demandBelow`). */
export function abandonChance(state: GameState, zone: ZoneKey): number {
  const { demandBelow, base, span } = G.abandon;
  const demand = state.economy.demand[zone];
  return demand < demandBelow ? clamp01((base * (demandBelow - demand)) / span) : 0;
}

/** Monthly chance that an abandoned building is torn down so the lot can grow again. */
export function clearChance(state: GameState, zone: ZoneKey): number {
  const { demandAbove, chance } = G.abandonedSelfClear;
  return state.economy.demand[zone] > demandAbove ? chance : 0;
}
