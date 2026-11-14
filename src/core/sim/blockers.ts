// "Why isn't it growing?" (T15, GAME_DESIGN §6.3–6.4): the reasons a tile gets no building, or its
// building does not keep its stage or grow, for the inspector. Every reason comes from the growth
// rules the simulation itself runs (T08: `canSpawn`, `checkRequirements`, `canUpgrade`,
// `checkMergeSquare`, the chance helpers); this module only picks the checks that apply to the tile,
// orders them (losing a stage first) and refines `no_road_access` into `road_not_connected`.

import { BALANCE } from '../config/balance.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { GameState } from '../state.ts';
import { RoadType, zoneKeyOf, type StageKey, type TileRect } from '../types.ts';
import { getBuildingAt, stageKeyOf } from '../world/buildings.ts';
import { idx, inBounds, type World } from '../world/world.ts';
import { noPowerCap } from './economy.ts';
import { desirabilityTermsAt, type DesirabilityTerms } from './fields.ts';
import { checkMergeSquare, mergeSquares } from './growth-merge.ts';
import {
  abandonChance,
  canSpawn,
  canUpgrade,
  checkRequirements,
  densityBlock,
  isZoneBuilding,
  spawnChance,
  upgradeChance,
  type GrowthBlock,
  type GrowthBlockCode,
  type ZoneBuilding,
} from './growth-rules.ts';

const G = BALANCE.growth;
const DAYS = BALANCE.time.daysPerMonth;
const RADIUS = BALANCE.roads.accessRadius;

/** Growth codes plus the inspector's refinement of `no_road_access`. */
export type BlockerCode = GrowthBlockCode | 'road_not_connected';

export interface Blocker {
  code: BlockerCode;
  /**
   * The checked quantity: demand, desirability (a 2×2 square: the average), age in whole months,
   * spare capacity; days left for `under_construction`, demand for `abandoned`, the lot's lowest
   * `DensityCode` for `density_limit`.
   */
  value?: number;
  /** What the rule needs (`too_young`: the minimum age in months, `density_limit`: the `DensityCode`). */
  required?: number;
  /** `too_young`: days until the building is old enough. */
  daysLeft?: number;
  /** The stage the reason holds back: the next stage, `big` for a merge; the current one with `decline`. */
  stage?: StageKey;
  /**
   * The building fails its current stage (or its zone is so unwanted that buildings are abandoned):
   * after `troubleMonthsLimit` months it drops a stage or is abandoned.
   */
  decline?: true;
  /**
   * Housing demand (`zone_demand_negative`, `low_demand` of R) is held down because the town has no
   * working power plant: nobody moves in beyond a few hundred residents (`noPowerCap`, D-43).
   */
  noPower?: true;
}

/** R demand reasons get `noPower` while the no-power cap is in force (GAME_DESIGN §9.2). */
function markNoPower(state: GameState, zone: string, blockers: Blocker[]): Blocker[] {
  const { stats } = state;
  if (zone !== 'R' || stats.powerSupply !== 0 || noPowerCap(stats.population) >= BALANCE.demand.max) return blockers;
  return blockers.map((b) => (b.code === 'zone_demand_negative' || b.code === 'low_demand' ? { ...b, noPower: true } : b));
}

/**
 * Whether a road outside the highway's network lies within the access radius (Manhattan) of the
 * rectangle: then a tile without access has a road nearby that is simply not connected.
 */
export function unconnectedRoadNear(world: World, rect: TileRect): boolean {
  const { width, height, road, roadNet } = world;
  const right = rect.x + rect.w - 1;
  const bottom = rect.y + rect.h - 1;
  for (let y = Math.max(0, rect.y - RADIUS); y <= Math.min(height - 1, bottom + RADIUS); y++) {
    const dy = y < rect.y ? rect.y - y : y > bottom ? y - bottom : 0;
    for (let x = Math.max(0, rect.x - RADIUS); x <= Math.min(width - 1, right + RADIUS); x++) {
      const dx = x < rect.x ? rect.x - x : x > right ? x - right : 0;
      const j = y * width + x;
      if (dx + dy <= RADIUS && road[j] !== RoadType.None && roadNet[j] !== HIGHWAY_NET) return true;
    }
  }
  return false;
}

/** `no_road_access` → `road_not_connected` when the road nearby exists but does not reach the highway. */
function refine(state: GameState, block: GrowthBlock, rect: TileRect): Blocker {
  const out: Blocker = { code: block.code };
  if (block.code === 'no_road_access' && unconnectedRoadNear(state.world, rect)) out.code = 'road_not_connected';
  if (block.value !== undefined) out.value = block.value;
  if (block.required !== undefined) out.required = block.required;
  return out;
}

/** Appends the blocks to `out` (tagged with `stage`), skipping codes already listed. */
function append(state: GameState, out: Blocker[], blocks: readonly GrowthBlock[], b: ZoneBuilding, stage: StageKey): void {
  for (const block of blocks) {
    const blocker = refine(state, block, b);
    if (out.some((o) => o.code === blocker.code)) continue;
    // The rule counts whole months of age; the inspector says how long is really left.
    if (blocker.code === 'too_young' && blocker.required !== undefined) {
      blocker.daysLeft = Math.max(1, blocker.required * DAYS - (state.tick - b.bornAt));
    }
    out.push({ ...blocker, stage });
  }
}

/**
 * Stage 3 (1×1): the reasons of the merge square closest to qualifying, or none if one may merge. A lot
 * below `high` itself can be in no qualifying square: its density is the one reason (proto-2 §1).
 */
function mergeBlocks(state: GameState, b: ZoneBuilding): GrowthBlock[] {
  const own = densityBlock(state.world, b, 'big');
  if (own) return [own];
  let best: GrowthBlock[] | null = null;
  for (const square of mergeSquares(b.x, b.y)) {
    const blocks = checkMergeSquare(state, b.kind, square.x, square.y);
    if (blocks.length === 0) return [];
    if (blocks.some((x) => x.code === 'no_merge_partners')) continue;
    if (!best || blocks.length < best.length) best = blocks;
  }
  return best ?? [{ code: 'no_merge_partners' }];
}

function buildingBlockers(state: GameState, b: ZoneBuilding): Blocker[] {
  if (b.state === 'construction') return [{ code: 'under_construction', value: Math.max(0, b.readyAt - state.tick) }];
  const demand = state.economy.demand[b.kind];
  if (b.state === 'abandoned') {
    // Cleared by the city once its zone is wanted again; without road access it would only decay again.
    const out: Blocker[] = [{ code: 'abandoned', value: demand, required: G.abandonedSelfClear.demandAbove }];
    append(state, out, checkRequirements(state, b, 1), b, 1);
    return out;
  }
  const stage = stageKeyOf(b);
  const out: Blocker[] = checkRequirements(state, b).map((block) => ({ ...refine(state, block, b), stage, decline: true }));
  const unwanted = abandonChance(state, b.kind) > 0;
  if (unwanted) out.push({ code: 'zone_demand_negative', value: demand, required: G.abandon.demandBelow, stage, decline: true });
  if (stage === 'big') {
    out.push({ code: 'max_level', stage });
  } else if (b.level < 3) {
    // Demand that low is already listed as the decline above.
    const blocks = canUpgrade(state, b).filter((x) => !(unwanted && x.code === 'low_demand'));
    append(state, out, blocks, b, b.level === 1 ? 2 : 3);
  } else {
    append(state, out, mergeBlocks(state, b), b, 'big');
  }
  return out;
}

/**
 * Why tile (x, y) does not develop (empty list: it does — the next step is only a matter of chance):
 * - empty tile: `on_road` for roads, else `canSpawn` (zone, road access, demand);
 * - zone building: construction or abandonment; requirements of its stage it no longer meets and
 *   demand low enough for abandonment (`decline`); then what holds back the next stage (`canUpgrade`),
 *   or a merge into 2×2 for stage 3 (the square closest to qualifying), or `max_level` for a 2×2;
 *   a density too low for the next stage is its one reason (`density_limit`, proto-2 §1);
 * - utilities and civic buildings never grow: empty.
 * `no_road_access` becomes `road_not_connected` when a road in reach exists but is cut off from the highway.
 */
export function getDevelopmentBlockers(state: GameState, x: number, y: number): Blocker[] {
  const { world } = state;
  if (!inBounds(world, x, y)) return [];
  const b = getBuildingAt(state, x, y);
  if (b) return isZoneBuilding(b) ? markNoPower(state, b.kind, buildingBlockers(state, b)) : [];
  const i = idx(world, x, y);
  if (world.road[i] !== RoadType.None) return [{ code: 'on_road' }];
  const lot = canSpawn(state, i).map((block) => refine(state, block, { x, y, w: 1, h: 1 }));
  return markNoPower(state, zoneKeyOf(world.zone[i] ?? 0) ?? '', lot);
}

/**
 * Monthly chance of the tile's next step once nothing blocks it: a building on an empty lot, an
 * upgrade, a merge of stage 3. `null` where no step is possible (blocked, top stage, not a zone).
 * Pass the tile's `blockers` when they are at hand.
 */
export function growthChance(
  state: GameState,
  x: number,
  y: number,
  blockers: readonly Blocker[] = getDevelopmentBlockers(state, x, y),
): number | null {
  const { world } = state;
  if (!inBounds(world, x, y) || blockers.length > 0) return null;
  const b = getBuildingAt(state, x, y);
  const i = idx(world, x, y);
  if (!b) {
    const zone = zoneKeyOf(world.zone[i] ?? 0);
    return zone ? spawnChance(state, zone, world.desirability[i] ?? 0) : null;
  }
  if (!isZoneBuilding(b) || b.state !== 'active') return null;
  return b.level < 3 && b.w === 1 ? upgradeChance(state, b.kind) : G.merge.base;
}

/**
 * Desirability terms that can pull a tile down (GAME_DESIGN §8; proto-2 §3.3, §5: crime, fire risk,
 * street waste, the landfill nuisance, education and health below neutral).
 */
export const DESIRABILITY_DRAGS = ['pollution', 'highwayNoise', 'abandoned', 'crime', 'fireRisk', 'waste', 'landfill', 'health', 'education'] as const;
export type DesirabilityDrag = (typeof DESIRABILITY_DRAGS)[number];

/**
 * What lowers the tile's desirability now, most first (`low_desirability` explained). Terms of the
 * current world: the layer holds last month's value, so they may differ after mid-month changes.
 * O(map size) unless the caller passes the tile's `terms` — for the inspector, not for loops over tiles.
 */
export function desirabilityDrags(
  state: GameState,
  x: number,
  y: number,
  terms: DesirabilityTerms | null = null,
): { term: DesirabilityDrag; value: number }[] {
  if (!inBounds(state.world, x, y)) return [];
  const t: DesirabilityTerms = terms ?? desirabilityTermsAt(state, x, y);
  return DESIRABILITY_DRAGS.map((term) => ({ term, value: Math.round(t[term]) }))
    .filter((d) => d.value < 0)
    .sort((a, b) => a.value - b.value);
}
