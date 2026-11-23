// Growth of zone buildings (GAME_DESIGN §6, D-07, D-36). Every day the system finishes the
// construction that is due and evaluates one slice of the map's growth order (D-29), so every tile is
// evaluated once a month: empty lots may get a building, buildings keep, gain or lose a stage, stage 3
// may merge into a 2×2, buildings decline when their zone is not wanted, abandoned ones get cleared.
// Rules live in growth-rules.ts (shared with the T15 inspector), transitions in growth-actions.ts.
// Random decisions are single `nextFloat(state.rng)` draws, made only once every rule allows the step.

import { BALANCE } from '../config/balance.ts';
import { nextFloat } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { zoneKeyOf, type TileIndex } from '../types.ts';
import { growthOrder, growthSlice } from '../world/mapgen.ts';
import { completeCivicConstruction } from './civic-sites.ts';
import { refreshParkEffect } from './fields.ts';
import {
  abandonBuilding,
  clearBuilding,
  completeConstruction,
  downgradeBuilding,
  spawnBuilding,
  upgradeBuilding,
} from './growth-actions.ts';
import { tryMerge } from './growth-merge.ts';
import {
  abandonChance,
  canSpawn,
  canUpgrade,
  checkRequirements,
  clearChance,
  isZoneBuilding,
  spawnChance,
  troubleLimit,
  upgradeChance,
  waitingOnlyFor,
  type GrowthBlock,
  type ZoneBuilding,
} from './growth-rules.ts';
import { emitNotification } from './notifications.ts';
import { isParkBuilding, parkStatus } from './parks.ts';
import type { SimSystem } from './tick.ts';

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

/** Empty lot: a stage-1 construction site with `spawnChance` once `canSpawn` has no objections. */
function evaluateLot(state: GameState, ctx: ApplyContext, i: TileIndex): void {
  const zone = zoneKeyOf(state.world.zone[i] ?? 0);
  if (!zone) return;
  const blocks = canSpawn(state, i);
  if (blocks.length > 0) {
    countWaiting(state, blocks);
    return;
  }
  if (nextFloat(state.rng) < spawnChance(state, zone, state.world.desirability[i] ?? 0)) {
    spawnBuilding(state, ctx, i, zone);
  }
}

/**
 * An active building, in the order of GAME_DESIGN §6.3: requirements of its stage (`troubleMonths`),
 * a drop once they count the limit of the cause now (`troubleLimit`: 2 months without a road, 6 without power
 * or water, proto-3 §7), an upgrade (1×1 stage 1–2) or a merge (stage 3), and decline when demand for its zone
 * is low. At most one change per building per month.
 */
export function evaluateBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  const big = b.w > 1;
  const failing = checkRequirements(state, b);
  b.troubleMonths = failing.length === 0 ? 0 : b.troubleMonths + 1;
  if (failing.length > 0 && b.troubleMonths >= troubleLimit(failing)) {
    // A 2×2 is not downgraded, and stage 1 has no stage below: both are abandoned (D-07).
    if (!big && b.level > 1) downgradeBuilding(state, ctx, b);
    else abandonBuilding(state, ctx, b);
    return;
  }
  if (!big && b.level < 3) {
    const blocks = canUpgrade(state, b);
    if (blocks.length === 0) {
      if (nextFloat(state.rng) < upgradeChance(state, b.kind)) return upgradeBuilding(state, ctx, b);
    } else {
      countWaiting(state, blocks);
    }
  } else if (!big && tryMerge(state, ctx, b)) {
    return;
  }
  const p = abandonChance(state, b.kind);
  if (p > 0 && nextFloat(state.rng) < p) abandonBuilding(state, ctx, b);
}

/** One tile of the daily slice. A building is evaluated at its top-left tile only; utilities never grow. */
export function evaluateTile(state: GameState, ctx: ApplyContext, i: TileIndex): void {
  const { world } = state;
  const id = world.building[i] ?? 0;
  if (id === 0) return evaluateLot(state, ctx, i);
  const b = state.buildingIndex.get(id);
  if (!b || !isZoneBuilding(b) || b.y * world.width + b.x !== i) return;
  if (b.state === 'active') return evaluateBuilding(state, ctx, b);
  if (b.state === 'abandoned') {
    const p = clearChance(state, b.kind);
    if (p > 0 && nextFloat(state.rng) < p) clearBuilding(state, ctx, b);
  }
}

/** The daily step (ARCHITECTURE §5, 2): due construction, then the tiles of day `tick % daysPerMonth`. */
export function growthDaily(state: GameState, ctx: ApplyContext): void {
  completeConstructions(state, ctx);
  const { world } = state;
  const slice = growthSlice(growthOrder(state.meta.seed, world.width, world.height), state.tick);
  for (let k = 0; k < slice.length; k++) evaluateTile(state, ctx, slice[k] ?? 0);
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
