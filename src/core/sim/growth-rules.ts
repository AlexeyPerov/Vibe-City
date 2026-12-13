// Growth rules (GAME_DESIGN §6.2–6.3; proto-3 §7, P3-08): what an empty lot needs to get a building, what a
// building needs to keep its stage and to grow, and the chances of the random steps. Checks return the reasons
// that block growth — an empty list means nothing does — so the simulation and the "why isn't it
// growing?" inspector (T15) share one set of rules. Everything here only reads the state.
// Proto-3 (SC4, BALANCE §10): power from stage 1 — an empty lot gets no building without it; a lot needs desirability
// ≥ 50; a building that lost what its stage needs lasts 6 months without power or water, 2 without a road
// (`troubleLimit`). Proto-5 (P5-02): stages 1–8 (I 1–3) up to what the lot's density allows (the bridge of P5-D17),
// water from the stage its developer type needs it (`stageNeedsWater`, X38), a building grows onto a larger lot
// (`lots.ts`) — there is no 2×2 merge any more —, and a steep lot holds lower stages (AP-43).

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { DensityCode, densityOf, isZoneKey, RoadType, zoneKeyOf, type BuildingStage, type Developer, type TileIndex, type TileRect, type ZoneKey } from '../types.ts';
import { bridgeDeveloperOf, type Building } from '../world/buildings.ts';
import { footprintRise } from '../world/terrain.ts';
import type { World } from '../world/world.ts';
import { growthLot, isFarmLot, spawnLot, type GrowthLot, type Lot } from './lots.ts';
import { densityAllows, densityFor, isFarm, maxStageOf, slopeStageCap, stageDesirability, stageMinAge, stageNeedsWater, topStage } from './stages.ts';
import { joinedGrid, sourceGrids } from './power-grid.ts';
import { waterNetworkOf, waterNetworkWorks } from './water-grid.ts';
import { consumptionFactor, consumptionOf, spareCapacity, type Resource } from './utilities.ts';

const G = BALANCE.growth;
const ZG = BALANCE.zoneGrowth;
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
  /** Upgrades need demand of at least `required`. */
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
  /** Current value of the checked quantity: demand, desirability, age in months, spare capacity. */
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
export function checkRequirements(state: GameState, b: Building, stage: number = b.stage): GrowthBlock[] {
  const { world } = state;
  const out: GrowthBlock[] = [];
  if (!hasRoadAccess(state, b)) out.push({ code: 'no_road_access' });
  const i = b.y * world.width + b.x;
  for (const r of RESOURCES) {
    if (stageRequires({ ...b, stage: stage as BuildingStage }, r) && world[r][i] !== 1) out.push({ code: missingResource(state, b, r) });
  }
  return out;
}

/** The demand of `zone` and the bound a new building needs it above (`spawnMinDemand`, strictly). */
export function spawnDemand(state: GameState, zone: ZoneKey): GrowthBound {
  return { value: state.economy.demand[zone], required: G.spawnMinDemand };
}

/** The desirability of lot `i` and the least a new building needs there (`zoneGrowth.minDesirability`). */
export function spawnDesirability(state: GameState, i: TileIndex): GrowthBound {
  return { value: state.world.desirability[i] ?? 0, required: ZG.minDesirability };
}

/** The developer a new building of `zone` on tile `i` gets: a farm on I low density (IA), else the bridge type (P5-D17). */
export function spawnDeveloper(state: GameState, zone: ZoneKey, i: TileIndex): Developer {
  return isFarmLot(state, zone, i) ? 'IA' : bridgeDeveloperOf(zone);
}

/** A stage-1 building of `zone` as it would stand on `lot`: what the lot's checks price. */
function firstBuilding(zone: ZoneKey, developer: Developer, lot: TileRect): Pick<Building, 'kind' | 'stage' | 'x' | 'y' | 'w' | 'h' | 'developer'> {
  return { kind: zone, stage: 1, developer, x: lot.x, y: lot.y, w: lot.w, h: lot.h };
}

/**
 * Reasons an empty lot gets no building (GAME_DESIGN proto-3 §7): road access, the resources of stage 1 — power
 * on the lot (its layer: the lot's grid has a working plant and power to spare, P4-01) and spare capacity for a stage-1 building —
 * demand above `spawnMinDemand`, desirability of at least `zoneGrowth.minDesirability` (BALANCE §10, §13 P);
 * desirability above it only raises the chance. Once those hold, a lot of the stage's sizes around the tile
 * (`spawnLot`, P5-02: `no_lot` without one); its spare capacity is priced for that lot.
 */
export function canSpawn(state: GameState, i: TileIndex): GrowthBlock[] {
  return planSpawn(state, i).blocks;
}

/** The reasons of `canSpawn` and, when there are none, the lot the new building takes. */
export function planSpawn(state: GameState, i: TileIndex): { blocks: GrowthBlock[]; lot: Lot | null } {
  const blocks = spawnChecks(state, i);
  return blocks.lot ? { blocks: blocks.out, lot: blocks.lot } : { blocks: blocks.out, lot: null };
}

function spawnChecks(state: GameState, i: TileIndex): { out: GrowthBlock[]; lot: Lot | null } {
  const plain = (out: GrowthBlock[]): { out: GrowthBlock[]; lot: Lot | null } => ({ out, lot: null });
  const { world } = state;
  const zone = zoneKeyOf(world.zone[i] ?? 0);
  if (!zone) return plain([{ code: 'no_zone' }]);
  if (world.road[i] !== RoadType.None) return plain([{ code: 'on_road' }]);
  if (world.building[i] !== 0) return plain([{ code: 'occupied' }]);
  const out: GrowthBlock[] = [];
  const access = world.access[i] === 1;
  if (!access) out.push({ code: 'no_road_access' });
  const x = i % world.width;
  const tile = { x, y: (i - x) / world.width, w: 1, h: 1 };
  const developer = spawnDeveloper(state, zone, i);
  for (const r of RESOURCES) {
    if (!stageRequires({ kind: zone, stage: 1, developer }, r) || world[r][i] === 1) continue;
    out.push({ code: hasSource(state, tile, r) ? shortageCode(r) : r === 'power' ? 'no_power' : 'no_water' });
  }
  const demand = spawnDemand(state, zone);
  if (!(demand.value > demand.required)) out.push({ code: 'zone_demand_negative', ...demand });
  const desirability = boundBlock('low_desirability', spawnDesirability(state, i));
  if (desirability) out.push(desirability);
  const lot = spawnLot(state, zone, i);
  if (!lot) out.push({ code: 'no_lot' });
  checkCapacity(state, [], firstBuilding(zone, developer, lot ?? tile), out);
  return { out, lot: out.length === 0 ? lot : null };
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

/** The measured conditions of a building's next stage: demand, age in whole months, desirability. */
export interface UpgradeBounds {
  demand: GrowthBound;
  age: GrowthBound;
  desirability: GrowthBound;
}

/** Demand of its zone, its age (whole months) and the desirability of its lot, each with the bound of stage `next`. */
export function upgradeBounds(state: GameState, b: ZoneBuilding, next: number): UpgradeBounds {
  return {
    demand: { value: state.economy.demand[b.kind], required: G.upgradeMinDemand },
    age: { value: Math.floor((state.tick - b.bornAt) / DAYS), required: stageMinAge(b.kind, next) },
    desirability: { value: state.world.desirability[b.y * state.world.width + b.x] ?? 0, required: stageDesirability(b.kind, next) },
  };
}

/**
 * Every condition of stage `next` of a building but its density and lot (GAME_DESIGN §6.3, item 3): demand, age,
 * desirability and the requirements of the next stage. `canUpgrade` runs it once the density allows the stage; the
 * inspector's checklist also when it does not.
 */
export function upgradeBlocks(state: GameState, b: ZoneBuilding, next: number): GrowthBlock[] {
  const m = upgradeBounds(state, b, next);
  const out: GrowthBlock[] = [];
  const demand = boundBlock('low_demand', m.demand);
  if (demand) out.push(demand);
  // Age in ticks: the bound is in whole months.
  if (state.tick - b.bornAt < m.age.required * DAYS) out.push({ code: 'too_young', ...m.age });
  const desirability = boundBlock('low_desirability', m.desirability);
  if (desirability) out.push(desirability);
  out.push(...checkRequirements(state, b, next));
  return out;
}

/** The highest stage a building may reach where it stands: its zone's top, its lot's density and slope (AP-43). */
export function stageCeiling(state: GameState, b: ZoneBuilding): number {
  if (isFarm(b)) return 1;
  const density = densityOf(lowestDensity(state.world, b)) ?? 'none';
  return Math.min(topStage(b.kind), maxStageOf(b.kind, density), slopeStageCap(b.kind, footprintRise(state.world, b)));
}

/** What `canUpgrade` found: the reasons, and when there are none the next stage and the lot it takes. */
export interface UpgradePlan {
  blocks: GrowthBlock[];
  next: number;
  lot: GrowthLot | null;
}

/**
 * Reasons a building does not go up a stage (GAME_DESIGN §6.3, item 3): the density of its lot (alone, proto-2 §1)
 * and its slope (AP-43), then `upgradeBlocks`, then a lot of the next stage's sizes (`growthLot`, P5-02: in place or
 * larger, absorbing lower neighbours) and spare capacity for what the larger building draws. The chance
 * (`upgradeChance`) is not a reason.
 */
export function planUpgrade(state: GameState, b: Building): UpgradePlan {
  const blocked = stateBlock(b);
  if (blocked) return { blocks: [blocked], next: b.stage, lot: null };
  if (!isZoneBuilding(b) || isFarm(b) || b.stage >= topStage(b.kind)) return { blocks: [{ code: 'max_level' }], next: b.stage, lot: null };
  const next = b.stage + 1;
  const limit = densityBlock(state.world, b.kind, b, next);
  if (limit) return { blocks: [limit], next, lot: null };
  const rise = footprintRise(state.world, b);
  if (slopeStageCap(b.kind, rise) < next) return { blocks: [{ code: 'too_steep', value: rise, required: slopeStageCap(b.kind, rise) }], next, lot: null };
  const out = upgradeBlocks(state, b, next);
  if (out.length > 0) return { blocks: out, next, lot: null };
  const lot = growthLot(state, b, next);
  if (!lot) return { blocks: [{ code: 'no_lot' }], next, lot: null };
  const absorbed = lot.absorbed.map((id) => state.buildingIndex.get(id)).filter((o): o is Building => o !== undefined);
  checkCapacity(state, [b, ...absorbed], { ...b, ...lot.lot, stage: next as BuildingStage }, out);
  return { blocks: out, next, lot: out.length === 0 ? lot : null };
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
