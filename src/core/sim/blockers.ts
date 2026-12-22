// "Why isn't it growing?" (T15, GAME_DESIGN §6.3–6.4; UX review High 3, P2-D51) for the inspector: what
// keeps a tile from its next step. The status — a building losing its stage, under construction,
// abandoned, fully grown, a tile that is no lot — and the checklist of every condition of the next
// step (a first building, the next stage 2…8), met or not, with the numbers. Every check comes
// from the growth rules the simulation itself runs (T08: `canSpawn` and `spawnDemand`,
// `checkRequirements`, `densityBlock` + the slope + `upgradeBlocks` + `growthLot` = `planUpgrade`, their bounds, the
// chance helpers); this module only picks the conditions of the step, orders them (what to fix first) and refines
// `no_road_access` into `road_not_connected`. Diagnostics only: the simulation still stops at the density (proto-2 §1).

import { powerDiagnosis, waterDiagnosis, type NetworkDiagnosis } from './network-diagnosis.ts';
import { BALANCE } from '../config/balance.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { GameState } from '../state.ts';
import { DensityCode, densityOf, RoadType, zoneKeyOf, type BuildingStage, type TileRect } from '../types.ts';
import { allowedTypes } from './developers.ts';
import { getBuildingAt } from '../world/buildings.ts';
import { footprintRise } from '../world/terrain.ts';
import { idx, inBounds, type World } from '../world/world.ts';
import { noPowerCap } from './economy.ts';
import { desirabilityTermsAt, type DesirabilityTerms } from './fields.ts';
import {
  abandonChance,
  canSpawn,
  checkCapacity,
  checkRequirements,
  densityBlock,
  emptyBlock,
  isZoneBuilding,
  lowestDensity,
  planSpawn,
  planUpgrade,
  RESOURCES,
  spawnChance,
  spawnDemand,
  spawnDesirability,
  stageCeiling,
  stageRequires,
  troubleLimit,
  upgradeBlocks,
  upgradeBounds,
  upgradeChance,
  type GrowthBlock,
  type GrowthBlockCode,
  type GrowthBound,
  type ZoneBuilding,
} from './growth-rules.ts';
import { growthLot, isFarmLot } from './lots.ts';
import { densityFor, isFarm, slopeStageCap, topStage } from './stages.ts';

const G = BALANCE.growth;
const DAYS = BALANCE.time.daysPerMonth;
const RADIUS = BALANCE.roads.accessRadius;

/** Growth codes plus the inspector's refinement of `no_road_access`. */
export type BlockerCode = GrowthBlockCode | 'road_not_connected';

export interface Blocker {
  code: BlockerCode;
  /**
   * The checked quantity: demand (±1 000, of a developer type), desirability, the population of the type
   * (`stage_threshold`), a share in percent (`stage_share`), spare capacity; days left for `under_construction`, the
   * type's demand for `abandoned`, the lot's lowest `DensityCode` for `density_limit`, its rise in metres for `too_steep`.
   */
  value?: number;
  /** What the rule needs (`stage_threshold`: the population, `stage_share`: the target share, `density_limit`: the `DensityCode`, `too_steep`: the stage the slope allows). */
  required?: number;
  /** The stage the reason holds back: the next stage; the current one with `decline`. */
  stage?: number;
  /**
   * The building fails its current stage (or its zone is so unwanted that buildings are abandoned):
   * after `troubleMonthsLimit` months it drops a stage or is abandoned.
   */
  decline?: true;
  /**
   * Housing demand (`zone_demand_negative`, `low_demand` of R types) is held down because the town has no
   * working power plant: nobody moves in beyond a few hundred residents (`noPowerCap`, D-43).
   */
  noPower?: true;
  /**
   * `no_power`, `power_shortage`, `no_water`, `water_shortage`: why in the networks (P4-07, network-diagnosis.ts), when
   * the tile has none now; absent when it has the resource but not enough of it to spare for the step.
   */
  network?: NetworkDiagnosis;
}

/** The step a tile's checklist is about: a first building on the lot, or the next stage 2…8 (P5-02). */
export type GrowthStep = 'lot' | number;

/**
 * The conditions of a growth step in the order the checklist lists them — the order to fix them: a road to the
 * highway, power and water (through power lines, buildings and zones, and pipes, since proto-4; a denser zone is no
 * use without them), the density, the slope of the lot (P5-02, AP-43), a lot of the stage's size around it (free
 * tiles of the zone at the front of a road, P5-02), then the city around — demand, desirability — and last the stage
 * of the type (P5-03: the population of its own type opens it, its share keeps it), which only takes the city's growth.
 */
export const GROWTH_CHECKS = ['road', 'power', 'water', 'density', 'slope', 'lot', 'demand', 'desirability', 'stage'] as const;
export type GrowthCheckCode = (typeof GROWTH_CHECKS)[number];

export interface GrowthCheck {
  code: GrowthCheckCode;
  /** Not met: the reason, with the numbers and the `stage` the list of reasons gives; met: `null`. */
  blocker: Blocker | null;
  /**
   * The checked quantity and the rule's bound, met or not: demand (a lot needs more than `required`, a
   * building at least `required`), desirability, the population of the type and the stage's threshold, the lowest and
   * the needed `DensityCode`, the lot's rise and the stage it allows. Absent for road, power, water and lot.
   */
  value?: number;
  required?: number;
}

export interface GrowthReport {
  /**
   * Reasons outside the checklist, most urgent first: the requirements of its own stage a building no
   * longer meets and demand low enough for abandonment (`decline`), construction, abandonment (with
   * the road a cleared lot would need), `max_level`; `no_zone` and `on_road` for tiles that are no lot.
   */
  status: Blocker[];
  /** The step the checks are for; `null` when there is none (construction, abandoned, the top stage, no lot). */
  next: GrowthStep | null;
  /** Every condition of `next`, in `GROWTH_CHECKS` order; all met: only chance stands before the step. */
  checks: GrowthCheck[];
  /**
   * A building failing its own stage: the months of trouble its cause allows before it drops a stage or is
   * abandoned (`troubleLimit`: 2 without a road, 6 without power or water); `null` otherwise.
   */
  troubleLimit: number | null;
}

/** The checklist line each growth block belongs to (`null`: the block is a status, not a condition). */
const CHECK_OF: Record<BlockerCode, GrowthCheckCode | null> = {
  no_zone: null,
  on_road: null,
  occupied: null,
  no_road_access: 'road',
  road_not_connected: 'road',
  zone_demand_negative: 'demand',
  low_demand: 'demand',
  no_power: 'power',
  no_water: 'water',
  power_shortage: 'power',
  water_shortage: 'water',
  low_desirability: 'desirability',
  stage_threshold: 'stage',
  stage_share: 'stage',
  too_empty: null,
  under_construction: null,
  abandoned: null,
  max_level: null,
  no_lot: 'lot',
  too_steep: 'slope',
  density_limit: 'density',
};

/** R demand reasons get `noPower` while the no-power cap is in force (GAME_DESIGN §9.2). */
function markNoPower(state: GameState, zone: string, blocker: Blocker): Blocker {
  const { stats } = state;
  if (zone !== 'R' || stats.powerSupply !== 0 || noPowerCap(stats.population) >= BALANCE.demand.max) return blocker;
  return blocker.code === 'zone_demand_negative' || blocker.code === 'low_demand' ? { ...blocker, noPower: true } : blocker;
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

/**
 * `no_road_access` → `road_not_connected` when the road nearby exists but does not reach the highway; power and water
 * get the cause in the networks (`network`, P4-07): no line in reach, a grid without a plant, a blackout; no pipe in
 * reach, a shrunk radius, a polluted pump, a broken pipe.
 */
function refine(state: GameState, block: GrowthBlock, rect: TileRect): Blocker {
  const out: Blocker = { code: block.code };
  if (block.code === 'no_road_access' && unconnectedRoadNear(state.world, rect)) out.code = 'road_not_connected';
  if (block.value !== undefined) out.value = block.value;
  if (block.required !== undefined) out.required = block.required;
  if (block.code === 'no_power' || block.code === 'power_shortage') {
    const d = powerDiagnosis(state, rect);
    if (d) out.network = d;
  } else if (block.code === 'no_water' || block.code === 'water_shortage') {
    const d = waterDiagnosis(state, rect);
    if (d) out.network = d;
  }
  return out;
}

/** What the checklist of a step is made of: its blocks from the rule and the numbers of its measured conditions. */
interface StepInput {
  zone: string;
  /** The footprint the blocks are about (for `road_not_connected`). */
  rect: TileRect;
  /** The stage tag of the reasons (none for a lot, as before). */
  stage?: number;
  /** The conditions the step has, met or not; a condition a block names is listed even when missing here. */
  codes: readonly GrowthCheckCode[];
  blocks: readonly GrowthBlock[];
  bounds: Partial<Record<GrowthCheckCode, GrowthBound>>;
}

/** One line per condition, in `GROWTH_CHECKS` order: met unless a block names it (its first block is the reason). */
function checklist(state: GameState, input: StepInput): GrowthCheck[] {
  const reasons = new Map<GrowthCheckCode, Blocker>();
  for (const block of input.blocks) {
    let blocker = refine(state, block, input.rect);
    const code = CHECK_OF[blocker.code];
    if (code === null || reasons.has(code)) continue;
    if (input.stage !== undefined) blocker.stage = input.stage;
    blocker = markNoPower(state, input.zone, blocker);
    reasons.set(code, blocker);
  }
  return GROWTH_CHECKS.filter((c) => input.codes.includes(c) || reasons.has(c)).map((code) => {
    const check: GrowthCheck = { code, blocker: reasons.get(code) ?? null };
    const bound = input.bounds[code];
    if (bound) {
      check.value = bound.value;
      check.required = bound.required;
    }
    return check;
  });
}

/** The resources stage `stage` of `b` needs, as checklist lines. */
function resourceChecks(b: Parameters<typeof stageRequires>[0]): GrowthCheckCode[] {
  return RESOURCES.filter((r) => stageRequires(b, r));
}

/**
 * The next stage of a building for its own type: road, the resources of the stage, density, slope, a lot of the stage
 * (in place or larger, P5-02), demand, desirability, the stage's threshold and share (P5-03).
 */
function upgradeChecks(state: GameState, b: ZoneBuilding, next: number): GrowthCheck[] {
  const density = densityBlock(state.world, b.kind, b, next);
  const rise = footprintRise(state.world, b);
  const allowed = slopeStageCap(b.kind, rise);
  const steep: GrowthBlock | null = allowed < next ? { code: 'too_steep', value: rise, required: allowed } : null;
  const plan = !density && !steep ? growthLot(state, b, next) : null;
  const noLot: GrowthBlock | null = !density && !steep && !plan ? { code: 'no_lot' } : null;
  // Spare capacity for what the building draws at the next stage: on the lot it would take (absorbing its neighbours),
  // in place when there is none — as `planUpgrade` prices it.
  const blocks = upgradeBlocks(state, b, next);
  const absorbed = (plan?.absorbed ?? []).map((id) => state.buildingIndex.get(id)).filter((o): o is NonNullable<typeof o> => o !== undefined);
  checkCapacity(state, [b, ...absorbed], { ...b, ...(plan ? plan.lot : {}), stage: next as BuildingStage }, blocks);
  const m = upgradeBounds(state, b, next);
  return checklist(state, {
    zone: b.kind,
    rect: b,
    stage: next,
    codes: ['road', ...resourceChecks({ ...b, stage: next as BuildingStage }), 'density', 'slope', 'lot', 'demand', 'desirability', 'stage'],
    blocks: [...(density ? [density] : []), ...(steep ? [steep] : []), ...(noLot ? [noLot] : []), ...blocks],
    bounds: {
      density: { value: lowestDensity(state.world, b), required: DensityCode[densityFor(b.kind, next)] },
      slope: { value: rise, required: BALANCE.terrain.slope.lotStageFrom },
      demand: m.demand,
      desirability: m.desirability,
      stage: m.stage,
    },
  });
}

function buildingReport(state: GameState, b: ZoneBuilding): GrowthReport {
  const mark = (blocker: Blocker): Blocker => markNoPower(state, b.kind, blocker);
  if (b.state === 'construction') {
    return { status: [{ code: 'under_construction', value: Math.max(0, b.readyAt - state.tick) }], next: null, checks: [], troubleLimit: null };
  }
  const demand = b.developer === 'none' ? 0 : state.economy.typeDemand[b.developer];
  if (b.state === 'abandoned') {
    // Occupants of its type come back when they want to and like it (P5-03), else the city clears it once its zone is
    // wanted; without road access or power it would only decay again.
    const status: Blocker[] = [{ code: 'abandoned', value: demand, required: 0 }];
    for (const block of checkRequirements(state, b, 1)) status.push({ ...refine(state, block, b), stage: 1 });
    return { status, next: null, checks: [], troubleLimit: null };
  }
  const stage = b.stage;
  const failing = checkRequirements(state, b);
  const limit = failing.length > 0 ? troubleLimit(failing) : null;
  const status: Blocker[] = failing.map((block) => ({ ...refine(state, block, b), stage, decline: true }));
  const empty = emptyBlock(state, b);
  if (empty) status.push({ ...empty, stage, decline: true });
  if (abandonChance(state, b) > 0) status.push(mark({ code: 'zone_demand_negative', value: demand, required: G.abandon.demandBelow * BALANCE.typeDemand.zoneBarDivisor, stage, decline: true }));
  if (isFarm(b) || stage >= topStage(b.kind)) return { status: [...status, { code: 'max_level', stage }], next: null, checks: [], troubleLimit: limit };
  const next = stage + 1;
  return { status, next, checks: upgradeChecks(state, b, next), troubleLimit: limit };
}

/**
 * Why tile (x, y) does not develop:
 * - an empty lot: no zone (`no_zone`) or a road (`on_road`) as the status, else the checklist of a first
 *   building (`canSpawn`, proto-3 §7: road access, power with spare capacity, demand above `spawnMinDemand`,
 *   desirability of at least `zoneGrowth.minDesirability`; above it desirability only sets the chance);
 * - a zone building: construction or abandonment; the requirements of its stage it no longer meets and
 *   demand low enough for abandonment (`decline`); then the checklist of its next stage — road, the
 *   stage's power and water with spare capacity, density, demand, desirability, age (`upgradeBlocks`
 *   with `densityBlock`, the slope and a lot), or `max_level` at the top stage. A density too low no longer hides the rest (P2-D51): the simulation stops at
 *   it, the player sees every condition still missing;
 * - utilities and civic buildings never grow: nothing.
 */
export function growthReport(state: GameState, x: number, y: number): GrowthReport {
  const none: GrowthReport = { status: [], next: null, checks: [], troubleLimit: null };
  const { world } = state;
  if (!inBounds(world, x, y)) return none;
  const b = getBuildingAt(state, x, y);
  if (b) return isZoneBuilding(b) ? buildingReport(state, b) : none;
  const i = idx(world, x, y);
  if (world.road[i] !== RoadType.None) return { status: [{ code: 'on_road' }], next: null, checks: [], troubleLimit: null };
  const zone = zoneKeyOf(world.zone[i] ?? 0);
  const blocks = canSpawn(state, i);
  if (!zone || blocks.some((block) => CHECK_OF[block.code] === null)) {
    return { status: blocks.filter((block) => CHECK_OF[block.code] === null).map((block) => ({ code: block.code })), next: null, checks: [], troubleLimit: null };
  }
  const rect = { x, y, w: 1, h: 1 };
  const allowed = allowedTypes(zone, densityOf(world.density[i] ?? 0) ?? 'none');
  const developer = allowed[0] ?? (isFarmLot(state, zone, i) ? 'IA' : BALANCE.developers.defaults[zone]);
  const wanted = allowed.filter((t) => state.economy.typeDemand[t] > 0);
  const checks = checklist(state, {
    zone,
    rect,
    codes: ['road', ...resourceChecks({ kind: zone, stage: 1, developer }), 'lot', 'demand', 'desirability'],
    blocks,
    bounds: { demand: spawnDemand(state, zone, i), desirability: spawnDesirability(state, i, wanted) },
  });
  return { status: [], next: 'lot', checks, troubleLimit: null };
}

/**
 * Every reason tile (x, y) does not develop, in the inspector's order (empty list: it does — the next
 * step is only a matter of chance): the status, then the unmet conditions of the checklist.
 * `no_road_access` becomes `road_not_connected` when a road in reach exists but is cut off from the highway.
 */
export function getDevelopmentBlockers(state: GameState, x: number, y: number, report: GrowthReport = growthReport(state, x, y)): Blocker[] {
  return [...report.status, ...report.checks.flatMap((c) => (c.blocker ? [c.blocker] : []))];
}

/**
 * Monthly chance of the tile's next step once nothing blocks it: a building on an empty lot, an
 * upgrade. `null` where no step is possible (blocked, top stage, not a zone).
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
    return zone ? spawnChance(state, planSpawn(state, i).candidates, world.desirability[i] ?? 0) : null;
  }
  if (!isZoneBuilding(b) || b.state !== 'active') return null;
  return b.stage < stageCeiling(state, b) ? upgradeChance(state, planUpgrade(state, b).candidates) : null;
}

/**
 * Desirability terms that can pull a tile down (GAME_DESIGN proto-3 §8): air pollution, crime, street
 * garbage, the landfill nuisance, highway noise, education and health below neutral.
 */
export const DESIRABILITY_DRAGS = ['air', 'crime', 'garbage', 'landfill', 'noise', 'health', 'education'] as const;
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
