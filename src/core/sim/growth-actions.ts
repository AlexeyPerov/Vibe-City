// State transitions of zone buildings (GAME_DESIGN §6.3–6.4; proto-5 §3, §4). Each one changes the building table,
// marks the footprint on the `buildings` channel, lists the id in `WorldChange` and emits one growth
// event; the caller has already decided (rules and chance). Only `drawVariant` touches the RNG.
// Proto-2 carries the social indicators and the waste backlog over (P2-D19, P2-D20): an upgrade brings
// neutral newcomers (`grownIndicators`), a downgrade or abandonment keeps the values, a rebuild onto a larger lot
// (P5-02, it replaced the 2×2 merge) takes the residents-weighted mean of what it replaces and sums the backlogs,
// clearing leaves the backlog on the street. Nothing is created: no mass, no indicator above what the parts had or
// neutral newcomers bring.

import { BALANCE } from '../config/balance.ts';
import type { BuildingRef, GrowthEvent } from '../events.ts';
import { nextInt } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import type { BuildingStage, Developer, DeveloperType, ZoneKey } from '../types.ts';
import { addBuilding, footprintTiles, removeBuilding, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { capacityOf } from './economy.ts';
import { emitNotification } from './notifications.ts';
import { grownIndicators, mergedIndicators } from './social.ts';
import { mergedWaste, releaseBacklog } from './waste.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import type { GrowthLot, Lot } from './lots.ts';
import { consumptionFactor, consumptionOf, reserveCapacity } from './utilities.ts';

const B = BALANCE.buildings;

export function buildingRef(b: ZoneBuilding): BuildingRef {
  return { id: b.id, kind: b.kind, x: b.x, y: b.y, w: b.w, h: b.h, stage: b.stage, developer: b.developer as DeveloperType };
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

/** Takes the trees off the tiles of `lot` (the building's own lot slab covers them). */
function clearTrees(state: GameState, ctx: ApplyContext, lot: Pick<Building, 'x' | 'y' | 'w' | 'h'>): void {
  const { world } = state;
  for (const i of footprintTiles(world, lot)) {
    if (world.tree[i] === 0) continue;
    world.tree[i] = 0;
    markTileDirty(ctx.changes.dirty, world, 'decor', i);
  }
}

/**
 * A stage-1 construction site on `lot` (P5-02: a lot of the stage's sizes facing the road; ready in
 * `constructionDays`) of `developer` — the type growth drew by demand (P5-03: a farm, IA, on I low density); trees on
 * the lot go. The first building of each zone is announced once (`first_building`).
 */
export function spawnBuilding(state: GameState, ctx: ApplyContext, lot: Lot, zone: ZoneKey, developer: Developer): ZoneBuilding {
  const { world } = state;
  const b = addBuilding(state, {
    kind: zone,
    x: lot.x,
    y: lot.y,
    w: lot.w,
    h: lot.h,
    stage: 1,
    developer,
    facing: lot.facing,
    variant: drawVariant(state),
    state: 'construction',
    readyAt: state.tick + B.constructionDays,
    bornAt: state.tick,
    troubleMonths: 0,
  }) as ZoneBuilding;
  clearTrees(state, ctx, lot);
  markFootprint(state, ctx, b);
  ctx.changes.buildingsAdded.push(b.id);
  ctx.events.push({ kind: 'buildingSpawned', building: buildingRef(b) });
  emitNotification(state, ctx, 'first_building', { zone }, { scope: zone, tile: lot.y * world.width + lot.x });
  return b;
}

/** Construction is over: the building houses, employs and consumes from now on. */
export function completeConstruction(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'active';
  reserveConsumption(state, b);
  touch(state, ctx, b, { kind: 'buildingCompleted', building: buildingRef(b) });
}

/**
 * One stage up at once on its own lot, with a new look; the extra consumption is reserved for the rest of the month.
 * `developer` (default: its own) may be a richer type that displaces its own (P5-03): the building is then that type's,
 * as built — none of the wealth it dropped is kept.
 */
export function upgradeBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding, developer: Developer = b.developer): void {
  const from = b.stage;
  const next = (from + 1) as BuildingStage;
  const declined = developer === b.developer ? b.declined : 0;
  const after = { ...b, stage: next, developer, declined };
  for (const r of ['power', 'water'] as const) {
    const factor = consumptionFactor(state, r);
    const extra = consumptionOf(after, r, factor) - consumptionOf(b, r, factor);
    if (extra > 0) reserveCapacity(state, r, extra, b);
  }
  if (b.kind === 'R') {
    Object.assign(b, grownIndicators(b, capacityOf(b), capacityOf(after)));
  }
  b.stage = next;
  b.developer = developer;
  b.declined = declined;
  b.variant = drawVariant(state);
  touch(state, ctx, b, { kind: 'buildingUpgraded', building: buildingRef(b), from });
}

/**
 * Poorer occupants take the building over (P5-03, GAME_DESIGN proto-5 §2, BALANCE §9 P): its type one wealth level
 * down, one more level dropped (a home holds 40 % more, the building is worth 25 % less); stage, lot and look stay.
 */
export function declineBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding, poorer: DeveloperType): void {
  const from = b.developer as DeveloperType;
  b.developer = poorer;
  b.declined += 1;
  b.troubleMonths = 0;
  touch(state, ctx, b, { kind: 'buildingDeclined', building: buildingRef(b), from });
}

/** An abandoned building finds occupants of its type again (P5-03, research 03: abandoned buildings are filled first). */
export function reoccupyBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  b.state = 'active';
  b.abandonCause = 'none';
  b.troubleMonths = 0;
  b.bornAt = state.tick;
  reserveConsumption(state, b);
  touch(state, ctx, b, { kind: 'buildingReoccupied', building: buildingRef(b) });
}

/** One stage down after `troubleMonthsLimit` months without the requirements; the look is kept. */
export function downgradeBuilding(state: GameState, ctx: ApplyContext, b: ZoneBuilding): void {
  const from = b.stage;
  b.stage = (from - 1) as BuildingStage;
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
 * The building moves one stage up onto the larger `plan.lot` (P5-02, DECISIONS P5-D08): it and the buildings the lot
 * absorbs (`plan.absorbed`: its zone, below the new stage, of its type or a poorer one it displaces — their demolition is
 * free and immediate) give way to one construction site of the new stage (`zoneStages.rebuildDays`) of `developer`
 * (default: its own; a richer type that displaces it, P5-03), facing the lot's road, as old as the building it replaces
 * (`bornAt`). The extra consumption of the finished building is reserved for this month. Waste
 * backlogs move over (`mergedWaste`: no mass created or lost); education and health are the residents-weighted mean
 * (`mergedIndicators`).
 */
export function rebuildBuilding(
  state: GameState,
  ctx: ApplyContext,
  b: ZoneBuilding,
  plan: GrowthLot,
  extra: Readonly<Record<'power' | 'water', number>>,
  developer: Developer = b.developer,
): ZoneBuilding {
  const { lot } = plan;
  const parts: ZoneBuilding[] = [b];
  for (const id of plan.absorbed) {
    const o = state.buildingIndex.get(id);
    if (!o || o.kind !== b.kind) throw new Error(`rebuildBuilding: building ${id} is not a ${b.kind} to absorb`);
    parts.push(o as ZoneBuilding);
  }
  for (const r of ['power', 'water'] as const) if (extra[r] > 0) reserveCapacity(state, r, extra[r], lot);
  for (const p of parts) {
    removeBuilding(state, p.id);
    markFootprint(state, ctx, p);
    ctx.changes.buildingsRemoved.push(p.id);
  }
  const rebuilt = addBuilding(state, {
    kind: b.kind,
    x: lot.x,
    y: lot.y,
    w: lot.w,
    h: lot.h,
    stage: (b.stage + 1) as BuildingStage,
    developer,
    declined: developer === b.developer ? b.declined : 0,
    facing: lot.facing,
    variant: drawVariant(state),
    state: 'construction',
    readyAt: state.tick + BALANCE.zoneStages.rebuildDays,
    bornAt: b.bornAt,
    troubleMonths: 0,
    ...mergedWaste(parts),
    ...mergedIndicators(parts),
  }) as ZoneBuilding;
  clearTrees(state, ctx, lot);
  markFootprint(state, ctx, rebuilt);
  ctx.changes.buildingsAdded.push(rebuilt.id);
  ctx.events.push({ kind: 'buildingRebuilt', building: buildingRef(rebuilt), from: b.stage, replaced: parts.map((p) => p.id) });
  return rebuilt;
}
