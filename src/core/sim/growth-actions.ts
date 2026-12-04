// State transitions of zone buildings (GAME_DESIGN §6.3–6.4). Each one changes the building table,
// marks the footprint on the `buildings` channel, lists the id in `WorldChange` and emits one growth
// event; the caller has already decided (rules and chance). Only `drawVariant` touches the RNG.
// Proto-2 carries the social indicators and the waste backlog over (P2-D19, P2-D20): an upgrade brings
// neutral newcomers (`grownIndicators`), a downgrade or abandonment keeps the values, a merge takes the
// residents-weighted mean and sums the backlogs, clearing leaves the backlog on the street. Nothing is
// created: no mass, no indicator above what the parts had or neutral newcomers bring.

import { BALANCE } from '../config/balance.ts';
import type { BuildingRef, GrowthEvent } from '../events.ts';
import { nextInt } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import type { BuildingLevel, TileIndex, ZoneKey } from '../types.ts';
import { addBuilding, footprintTiles, removeBuilding, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { capacityOf } from './economy.ts';
import { emitNotification } from './notifications.ts';
import { grownIndicators, mergedIndicators } from './social.ts';
import { mergedWaste, releaseBacklog } from './waste.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { consumptionFactor, consumptionOf, reserveCapacity } from './utilities.ts';

const B = BALANCE.buildings;

export function buildingRef(b: ZoneBuilding): BuildingRef {
  return { id: b.id, kind: b.kind, x: b.x, y: b.y, w: b.w, h: b.h, stage: b.stage };
}

/** Appearance of a new or rebuilt building: a bounded range keeps the mesh cache small (D-36). */
export function drawVariant(state: GameState): number {
  return nextInt(state.rng, B.variants);
}

function markFootprint(state: GameState, ctx: ApplyContext, b: Building): void {
  for (const i of footprintTiles(state.world, b)) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
}

/** The record changed in place: redraw it and tell listeners. */
function touch(state: GameState, ctx: ApplyContext, b: ZoneBuilding, event: GrowthEvent): void {
  markFootprint(state, ctx, b);
  ctx.changes.buildingsChanged.push(b.id);
  ctx.events.push(event);
}

/** Books what the building draws now, so later upgrades this month see the capacity as taken (D-34). */
function reserveConsumption(state: GameState, b: Building): void {
  for (const r of ['power', 'water'] as const) {
    const use = consumptionOf(b, r, consumptionFactor(state, r));
    if (use > 0) reserveCapacity(state, r, use, b);
  }
}

/**
 * A stage-1 construction site on the empty lot `i` (ready in `constructionDays`); a tree on the lot goes.
 * The first building of each zone is announced once (`first_building`).
 */
export function spawnBuilding(state: GameState, ctx: ApplyContext, i: TileIndex, zone: ZoneKey): ZoneBuilding {
  const { world } = state;
  const x = i % world.width;
  const y = Math.floor(i / world.width);
  const b = addBuilding(state, {
    kind: zone,
    x,
    y,
    w: 1,
    h: 1,
    stage: 1,
    variant: drawVariant(state),
    state: 'construction',
    readyAt: state.tick + B.constructionDays,
    bornAt: state.tick,
    troubleMonths: 0,
  }) as ZoneBuilding;
  if (world.tree[i] !== 0) {
    world.tree[i] = 0;
    markTileDirty(ctx.changes.dirty, world, 'decor', i);
  }
  markFootprint(state, ctx, b);
  ctx.changes.buildingsAdded.push(b.id);
  ctx.events.push({ kind: 'buildingSpawned', building: buildingRef(b) });
  emitNotification(state, ctx, 'first_building', { zone }, { scope: zone, tile: i });
  return b;
}

/** Construction is over: the building houses, employs and consumes from now on. */
export function completeConstruction(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'active';
  reserveConsumption(state, b);
  touch(state, ctx, b, { kind: 'buildingCompleted', building: buildingRef(b) });
}

/** One stage up at once, with a new look; the extra consumption is reserved for the rest of the month. */
export function upgradeBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  const from = b.stage;
  const next = (from + 1) as BuildingLevel;
  for (const r of ['power', 'water'] as const) {
    const factor = consumptionFactor(state, r);
    const extra = consumptionOf({ ...b, stage: next }, r, factor) - consumptionOf(b, r, factor);
    if (extra > 0) reserveCapacity(state, r, extra, b);
  }
  if (b.kind === 'R') {
    Object.assign(b, grownIndicators(b, capacityOf('R', from), capacityOf('R', next)));
  }
  b.stage = next;
  b.variant = drawVariant(state);
  touch(state, ctx, b, { kind: 'buildingUpgraded', building: buildingRef(b), from });
}

/** One stage down after `troubleMonthsLimit` months without the requirements; the look is kept. */
export function downgradeBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  const from = b.stage;
  b.stage = (from - 1) as BuildingLevel;
  b.troubleMonths = 0;
  touch(state, ctx, b, { kind: 'buildingDowngraded', building: buildingRef(b), from });
}

/** Houses and employs nobody, lowers desirability around; counted for the monthly summary. */
export function abandonBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'abandoned';
  b.abandonCause = 'decline';
  b.troubleMonths = 0;
  state.growth.abandonedThisMonth += 1;
  touch(state, ctx, b, { kind: 'buildingAbandoned', building: buildingRef(b) });
}

/**
 * A local fire damaged the building (P2-06): abandoned with cause `fire`, its street backlog left on
 * the ground as a pile on its anchor tile (`releaseBacklog`, mass unchanged). Not counted in the
 * monthly `buildings_abandoned` summary, which closed before the fire; growth clears the lot later.
 */
export function burnBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'abandoned';
  b.abandonCause = 'fire';
  b.troubleMonths = 0;
  releaseBacklog(state, b, ctx.changes.dirty);
  touch(state, ctx, b, { kind: 'buildingAbandoned', building: buildingRef(b) });
}

/**
 * A sinkhole under a burst pipe wrecked it (P4-05, answer B3 "в"): abandoned with cause `sinkhole`, its street backlog
 * left on the ground as a pile, as a fire leaves it; growth clears the lot later.
 */
export function sinkBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'abandoned';
  b.abandonCause = 'sinkhole';
  b.troubleMonths = 0;
  releaseBacklog(state, b, ctx.changes.dirty);
  touch(state, ctx, b, { kind: 'buildingAbandoned', building: buildingRef(b) });
}

/**
 * The city tears an abandoned building down; the zone stays and the lot can grow again. Its waste
 * backlog stays on the street (P2-05).
 */
export function clearBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  removeBuilding(state, b.id);
  releaseBacklog(state, b, ctx.changes.dirty);
  markFootprint(state, ctx, b);
  ctx.changes.buildingsRemoved.push(b.id);
  ctx.events.push({ kind: 'buildingCleared', building: buildingRef(b) });
}

/**
 * Replaces four stage-3 buildings (the square with top-left `x`, `y`) with one 2×2 construction site
 * of `mergeConstructionDays`. The extra consumption of the finished 2×2 is reserved for this month.
 * The parts' waste backlogs move to the 2×2 (`mergedWaste`, P2-05): no mass created or lost; its
 * education and health are the residents-weighted mean of the parts (`mergedIndicators`).
 */
export function mergeBuildings(
  state: GameState,
  ctx: ApplyContext,
  parts: readonly ZoneBuilding[],
  x: number,
  y: number,
  extra: Readonly<Record<'power' | 'water', number>>,
): ZoneBuilding {
  const kind = parts[0]?.kind;
  if (!kind || parts.length !== 4) throw new Error('mergeBuildings: needs four buildings of one zone');
  for (const r of ['power', 'water'] as const) if (extra[r] > 0) reserveCapacity(state, r, extra[r], { x, y });
  for (const p of parts) {
    removeBuilding(state, p.id);
    ctx.changes.buildingsRemoved.push(p.id);
  }
  const b = addBuilding(state, {
    kind,
    x,
    y,
    w: 2,
    h: 2,
    stage: 3,
    variant: drawVariant(state),
    state: 'construction',
    readyAt: state.tick + B.mergeConstructionDays,
    bornAt: state.tick,
    troubleMonths: 0,
    ...mergedWaste(parts),
    ...mergedIndicators(parts),
  }) as ZoneBuilding;
  markFootprint(state, ctx, b);
  ctx.changes.buildingsAdded.push(b.id);
  ctx.events.push({ kind: 'buildingMerged', building: buildingRef(b), merged: parts.map((p) => p.id) });
  return b;
}
