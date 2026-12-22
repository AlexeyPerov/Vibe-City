// Growth of zone buildings (GAME_DESIGN §6, D-07, D-36; proto-5 §2–§4). Every day the system finishes the
// construction that is due and evaluates one slice of the map's growth order (D-29), so every tile is
// evaluated once a month: empty tiles may get a building of a developer type drawn by demand on a lot around them
// (`lots.ts`, `developers.ts`), buildings keep, gain or lose a stage — growing in place or onto a larger lot that
// absorbs lower or poorer neighbours, possibly as a richer type that displaces theirs (P5-03) —, pass to a poorer type
// or empty when their type no longer likes the lot, decline when their type is not wanted; abandoned ones find
// occupants again or get cleared.
// Rules live in growth-rules.ts (shared with the T15 inspector), transitions in growth-actions.ts.
// Random decisions are `nextFloat(state.rng)` draws, made only once every rule allows the step.

import { nextFloat } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { zoneKeyOf, type BuildingStage, type DeveloperType, type TileIndex } from '../types.ts';
import { growthOrder, growthSlice } from '../world/mapgen.ts';
import { completeCivicConstruction } from './civic-sites.ts';
import { censusOf, moveInCensus, pickType, type TypeCensus } from './developers.ts';
import { refreshParkEffect } from './fields.ts';
import {
  abandonBuilding,
  clearBuilding,
  completeConstruction,
  declineBuilding,
  downgradeBuilding,
  rebuildBuilding,
  reoccupyBuilding,
  spawnBuilding,
  upgradeBuilding,
} from './growth-actions.ts';
import {
  abandonChance,
  checkRequirements,
  clearChance,
  declineType,
  emptyBlock,
  extraConsumption,
  isZoneBuilding,
  planSpawn,
  planUpgrade,
  reoccupyBlocks,
  spawnChance,
  staysNew,
  troubleLimit,
  upgradeChance,
  waitingOnlyFor,
  type GrowthBlock,
  type UpgradePlan,
  type ZoneBuilding,
} from './growth-rules.ts';
import type { Building } from '../world/buildings.ts';
import { consumptionFactor } from './utilities.ts';
import { emitNotification } from './notifications.ts';
import { isParkBuilding, parkStatus } from './parks.ts';
import type { SimSystem } from './tick.ts';
import { BALANCE } from '../config/balance.ts';

const N = BALANCE.notifications;

/**
 * Finishes every construction site whose `readyAt` has come: zone buildings and civic ones (proto-2).
 * A pass over the building table: a cheap check per building (~5 µs for 5 000 buildings), and nothing
 * to keep in sync on load (D-36). A park that starts working refreshes desirability the same day.
 */
export function completeConstructions(state: GameState, ctx: ApplyContext): void {
  const { tick } = state;
  let parks = false;
  for (const b of state.buildings) {
    if (b.state !== 'construction' || b.readyAt > tick) continue;
    if (isZoneBuilding(b)) {
      completeConstruction(state, ctx, b);
      continue;
    }
    completeCivicConstruction(state, ctx, b);
    if (isParkBuilding(b) && parkStatus(state, b) === 'working') parks = true;
  }
  if (parks) refreshParkEffect(state, ctx);
}

/** Counts lots and buildings whose next step waits for power or water alone, for the monthly hints. */
function countWaiting(state: GameState, blocks: readonly GrowthBlock[]): void {
  const resource = waitingOnlyFor(blocks);
  if (resource === 'power') state.growth.waitingForPower += 1;
  else if (resource === 'water') state.growth.waitingForWater += 1;
}

/**
 * Empty tile: a stage-1 construction site on the lot `planSpawn` found around it, with `spawnChance`, of a type drawn
 * among its candidates by demand (P5-03, research 03 C01 p. 117: the larger the demand, the larger the chance).
 */
function evaluateLot(state: GameState, ctx: ApplyContext, i: TileIndex, census: TypeCensus): void {
  const zone = zoneKeyOf(state.world.zone[i] ?? 0);
  if (!zone) return;
  const { blocks, lot, candidates } = planSpawn(state, i);
  if (blocks.length > 0 || !lot) {
    countWaiting(state, blocks);
    return;
  }
  if (nextFloat(state.rng) >= spawnChance(state, candidates, state.world.desirability[i] ?? 0)) return;
  const type = pickType(candidates, nextFloat(state.rng));
  if (type === null) return;
  spawnBuilding(state, ctx, lot, zone, type);
  moveInCensus(census, null, { type, stage: 1 });
}

/** One stage up (`planUpgrade` found the lot and the types): in place, or a rebuild onto the larger lot, as `type`. */
function growBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding, plan: UpgradePlan, type: DeveloperType, census: TypeCensus): void {
  const lot = plan.lot;
  if (!lot) return;
  const from = { type: b.developer as DeveloperType, stage: b.stage };
  const to = { type, stage: plan.next };
  if (lot.inPlace) {
    upgradeBuilding(state, ctx, b, type);
    moveInCensus(census, from, to);
    return;
  }
  const absorbed = lot.absorbed.map((id) => state.buildingIndex.get(id)).filter((o): o is Building => o !== undefined);
  const next = { kind: b.kind, stage: plan.next as BuildingStage, developer: type, w: lot.lot.w, h: lot.lot.h };
  const parts = [b, ...absorbed];
  const extra = {
    power: extraConsumption(parts, next, 'power', consumptionFactor(state, 'power')),
    water: extraConsumption(parts, next, 'water', consumptionFactor(state, 'water')),
  };
  for (const o of absorbed) if (o.state !== 'abandoned' && o.developer !== 'none') moveInCensus(census, { type: o.developer, stage: o.stage }, null);
  rebuildBuilding(state, ctx, b, lot, extra, type);
  moveInCensus(census, from, to);
}

/**
 * An active building, in the order of GAME_DESIGN §6.3 and proto-5 §2: requirements of its stage (`troubleMonths`), a
 * drop once they count the limit of the cause now (`troubleLimit`: 2 months without a road, 6 without power or water,
 * proto-3 §7); a building no longer new whose type likes its lot less than 50 passes to a poorer type that likes it,
 * and one under 30 % full is abandoned (P5-03, AP-55); an upgrade — in place or onto a larger lot (P5-02), possibly as a richer
 * type (P5-03) — and decline when demand for its type is low. At most one change per building per month.
 */
export function evaluateBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding, census: TypeCensus = censusOf(state)): void {
  const failing = checkRequirements(state, b);
  b.troubleMonths = failing.length === 0 ? 0 : b.troubleMonths + 1;
  const own = b.developer as DeveloperType;
  if (failing.length > 0 && b.troubleMonths >= troubleLimit(failing)) {
    // Stage 1 (a farm too) has no stage below: it is abandoned (D-07); any other drops a stage on its lot.
    if (b.stage > 1) {
      moveInCensus(census, { type: own, stage: b.stage }, { type: own, stage: b.stage - 1 });
      downgradeBuilding(state, ctx, b);
    } else {
      moveInCensus(census, { type: own, stage: b.stage }, null);
      abandonBuilding(state, ctx, b);
    }
    return;
  }
  if (!staysNew(state, b)) {
    const poorer = declineType(state, b);
    if (poorer) {
      moveInCensus(census, { type: own, stage: b.stage }, { type: poorer, stage: b.stage });
      declineBuilding(state, ctx, b, poorer);
      return;
    }
    if (emptyBlock(state, b)) {
      moveInCensus(census, { type: own, stage: b.stage }, null);
      abandonBuilding(state, ctx, b);
      return;
    }
  }
  const plan = planUpgrade(state, b, census);
  if (plan.blocks.length === 0) {
    if (nextFloat(state.rng) < upgradeChance(state, plan.candidates)) {
      const type = pickType(plan.candidates, nextFloat(state.rng));
      if (type !== null) return growBuilding(state, ctx, b, plan, type, census);
    }
  } else if (plan.blocks[0]?.code !== 'max_level') {
    countWaiting(state, plan.blocks);
  }
  const p = abandonChance(state, b);
  if (p > 0 && nextFloat(state.rng) < p) {
    moveInCensus(census, { type: own, stage: b.stage }, null);
    abandonBuilding(state, ctx, b);
  }
}

/**
 * An abandoned building: occupants of its type come back first (research 03, C01 p. 119) — while it may hold them
 * again (`reoccupyBlocks`) it waits for them, with the chance of a new building, and is not cleared —, else the city
 * may clear it once its zone is wanted (`clearChance`).
 */
function evaluateAbandoned(state: GameState, ctx: ApplyContext, b: ZoneBuilding, census: TypeCensus): void {
  if (b.developer !== 'none' && reoccupyBlocks(state, b).length === 0) {
    const candidates = [{ type: b.developer, weight: state.economy.typeDemand[b.developer] }];
    if (nextFloat(state.rng) < spawnChance(state, candidates, state.world.desirability[b.y * state.world.width + b.x] ?? 0)) {
      reoccupyBuilding(state, ctx, b);
      moveInCensus(census, null, { type: b.developer, stage: b.stage });
    }
    return;
  }
  const p = clearChance(state, b.kind);
  if (p > 0 && nextFloat(state.rng) < p) clearBuilding(state, ctx, b);
}

/** One tile of the daily slice. A building is evaluated at its top-left tile only; utilities never grow. */
export function evaluateTile(state: GameState, ctx: ApplyContext, i: TileIndex, census: TypeCensus = censusOf(state)): void {
  const { world } = state;
  const id = world.building[i] ?? 0;
  if (id === 0) return evaluateLot(state, ctx, i, census);
  const b = state.buildingIndex.get(id);
  if (!b || !isZoneBuilding(b) || b.y * world.width + b.x !== i) return;
  if (b.state === 'active') return evaluateBuilding(state, ctx, b, census);
  if (b.state === 'abandoned') evaluateAbandoned(state, ctx, b, census);
}

/**
 * The daily step (ARCHITECTURE §5, 2): due construction, then the tiles of day `tick % daysPerMonth`. The census of
 * types by stage (the shares a stage keeps, AP-48) is counted once from the building table and kept up to date by the
 * day's own changes — nothing to save, the same on a loaded game.
 */
export function growthDaily(state: GameState, ctx: ApplyContext): void {
  completeConstructions(state, ctx);
  const { world } = state;
  const census = censusOf(state);
  const slice = growthSlice(growthOrder(state.meta.seed, world.width, world.height), state.tick);
  for (let k = 0; k < slice.length; k++) evaluateTile(state, ctx, slice[k] ?? 0, census);
}

/**
 * The monthly summary (GAME_DESIGN §11), first of the monthly steps: `buildings_abandoned` with the
 * month's count, `power_needed` / `water_needed` when enough lots and buildings wait only for that resource.
 */
export function growthMonthly(state: GameState, ctx: ApplyContext): void {
  const { abandonedThisMonth, waitingForPower, waitingForWater } = state.growth;
  state.growth.abandonedThisMonth = 0;
  state.growth.waitingForPower = 0;
  state.growth.waitingForWater = 0;
  if (abandonedThisMonth >= N.abandonedPerMonth) {
    emitNotification(state, ctx, 'buildings_abandoned', { count: abandonedThisMonth });
  }
  if (waitingForPower >= N.readyForUtilityCount) emitNotification(state, ctx, 'power_needed', { count: waitingForPower });
  if (waitingForWater >= N.readyForUtilityCount) emitNotification(state, ctx, 'water_needed', { count: waitingForWater });
}

export const growthSystem: SimSystem = { name: 'growth', daily: growthDaily, monthly: growthMonthly };
