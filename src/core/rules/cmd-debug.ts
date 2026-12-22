// debugSpawnBuilding (T12): puts any building — a zone building of any stage on a lot up to 8×8 with a developer type (proto-5), utility, civic building (proto-3 P3-12:
// the showcase of every kind for screenshots), construction site or abandoned — on free tiles, so the renderer can be checked without waiting for growth. A debug-only
// command (`devOnly`): the session accepts it only with `devCommands: true` (dev builds, `?debug=1`).
// It is an ordinary command otherwise — validate → apply at a tick boundary, logged, deterministic
// (the variant is drawn from the simulation RNG unless given) — so replays and hashes stay honest.
// Never used by the main e2e scenario or the autoplayer.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { nextInt, nextU32 } from '../rng.ts';
import { initialFunding } from '../sim/funding.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import { wearEnd, wearTableOf } from '../sim/wear.ts';
import {
  isCivicKind,
  isUtilityKind,
  isZoneKey,
  RoadType,
  ZoneType,
  zoneTypeOf,
  isDeveloperType,
  MAX_FOOTPRINT_SIDE,
  type BuildingKind,
  type BuildingStage,
  type BuildingState,
  type Developer,
  type Facing,
  type TileIndex,
} from '../types.ts';
import { addBuilding, defaultDeveloperOf, footprintTiles } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { inBounds } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList } from './area.ts';
import { isHeldLandfill } from './cmd-landfill.ts';
import { accepted, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

const STATES: readonly BuildingState[] = ['construction', 'active', 'abandoned'];

/** The building a `debugSpawnBuilding` command describes, with defaults filled in. */
export interface DebugSpawnSpec {
  kind: BuildingKind;
  x: number;
  y: number;
  /** Footprint: the lot of a zone building (up to 8×8), the catalog size for a utility or a civic building. */
  w: number;
  h: number;
  stage: BuildingStage;
  state: BuildingState;
  /** `null`: drawn from the simulation RNG on apply. */
  variant: number | null;
  /** Proto-5 (P5-00): a type of the building's zone (the bridge type by default, P5-D17); `none` for other kinds. */
  developer: Developer;
  /** Proto-5 (P5-00): the side facing the road, 0 by default. */
  facing: Facing;
}

/**
 * Checks the arguments and fills the defaults: zone buildings are 1×1 stage 1 unless told otherwise, on a lot up to
 * 8×8 at any stage of their zone (P5-02: R, C 1–8, I 1–3, a farm 1), utilities take their size from the catalog.
 */
export function debugSpawnSpec(cmd: CommandOf<'debugSpawnBuilding'>): DebugSpawnSpec | string {
  const { kind, x, y } = cmd;
  const zone = isZoneKey(kind);
  if (!zone && !isUtilityKind(kind) && !isCivicKind(kind)) return 'kind must be R, C, I, a utility or a civic building';
  if (!Number.isInteger(x) || !Number.isInteger(y)) return 'x and y must be integers';
  const size = zone ? (cmd.w ?? 1) : placeableSpec(kind).w;
  const depth = zone ? (cmd.h ?? size) : placeableSpec(kind).h;
  const side = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= MAX_FOOTPRINT_SIDE;
  if (zone && (!side(size) || !side(depth))) return `w and h must be 1..${MAX_FOOTPRINT_SIDE}`;
  if (!zone && cmd.w !== undefined && cmd.w !== size) return `a ${kind} is ${size}×${depth}`;
  const stage = cmd.stage ?? 1;
  const top = zone ? BALANCE.stages.max[kind] : 1;
  if (!Number.isInteger(stage) || stage < 1 || stage > top) return zone ? `stage must be 1..${top}` : 'utilities and civic buildings have stage 1';
  const developer = cmd.developer ?? defaultDeveloperOf(kind);
  if (zone ? !isDeveloperType(developer) || BALANCE.developers.types[developer].zone !== kind : developer !== 'none') {
    return zone ? `developer must be a type of zone ${kind}` : `a ${kind} has no developer`;
  }
  if (developer === 'IA' && stage !== 1) return 'a farm has stage 1';
  const facing = cmd.facing ?? 0;
  if (facing !== 0 && facing !== 1 && facing !== 2 && facing !== 3) return 'facing must be 0, 1, 2 or 3';
  const state = cmd.state ?? 'active';
  if (!STATES.includes(state)) return 'state must be construction, active or abandoned';
  // A placed kind is abandoned only as a ruin (proto-4, P4-00): exploded if it explodes, sunk otherwise (`apply`).
  const variant = cmd.variant ?? null;
  if (variant !== null) {
    const max = zone ? BALANCE.buildings.variants : 2 ** 32;
    if (!Number.isInteger(variant) || variant < 0 || variant >= max) return `variant must be an integer in [0, ${max})`;
  }
  return { kind, x, y, w: size, h: depth, stage: stage as BuildingStage, state, variant, developer, facing };
}

export const debugSpawnBuilding: CommandHandler<CommandOf<'debugSpawnBuilding'>> = {
  devOnly: true,

  validate(state, cmd) {
    const spec = debugSpawnSpec(cmd);
    if (typeof spec === 'string') return rejected('invalid_value', spec);
    const { world } = state;
    const { x, y, w, h } = spec;
    if (!inBounds(world, x, y) || !inBounds(world, x + w - 1, y + h - 1)) {
      return rejected('out_of_bounds', `a ${w}×${h} footprint at (${x}, ${y}) leaves the map`);
    }
    const tiles = footprintTiles(world, { x, y, w, h });
    const issues = new IssueList();
    for (const i of tiles) {
      if (world.road[i] !== RoadType.None || world.building[i] !== 0) issues.tile('occupied', i);
      else if (isHeldLandfill(state, i)) issues.tile('landfill_not_empty', i);
    }
    const found = issues.toArray();
    if (found.length > 0) return { ok: false, cost: 0, affected: [], issues: found };
    return accepted(0, tiles);
  },

  apply(state, cmd, validation, ctx) {
    const spec = debugSpawnSpec(cmd);
    if (typeof spec === 'string') throw new Error(`debugSpawnBuilding: ${spec} after validation`);
    const { world } = state;
    const { dirty } = ctx.changes;
    const zone = isZoneKey(spec.kind) ? zoneTypeOf(spec.kind) : ZoneType.None;
    const tiles: TileIndex[] = validation.affected;
    for (const i of tiles) {
      // Zone buildings stand on their zone (growth evaluates them as grown ones); utilities clear it.
      // `high` density: any stage is within the limit of its lot (P2-01, P5-02); a farm stands on I low density.
      if (setZone(world, i, zone, spec.developer === 'IA' ? 'low' : 'high')) markTileDirty(dirty, world, 'ground', i);
      if (world.tree[i] !== 0) {
        world.tree[i] = 0;
        markTileDirty(dirty, world, 'decor', i);
      }
      markTileDirty(dirty, world, 'buildings', i);
    }
    const variant = spec.variant ?? (isZoneKey(spec.kind) ? nextInt(state.rng, BALANCE.buildings.variants) : nextU32(state.rng));
    const days = isZoneKey(spec.kind) && spec.w * spec.h > 1 ? BALANCE.zoneStages.rebuildDays : BALANCE.buildings.constructionDays;
    const building = addBuilding(state, {
      kind: spec.kind,
      x: spec.x,
      y: spec.y,
      w: spec.w,
      h: spec.h,
      stage: spec.stage,
      developer: spec.developer,
      facing: spec.facing,
      variant,
      state: spec.state,
      readyAt: spec.state === 'construction' ? state.tick + days : state.tick,
      bornAt: state.tick,
      troubleMonths: 0,
      ...initialFunding(state.economy.funding, spec.kind),
      ...(spec.state === 'abandoned' && !isZoneKey(spec.kind) ? { abandonCause: placeableSpec(spec.kind).explodes ? ('explosion' as const) : ('sinkhole' as const) } : {}),
    });
    ctx.changes.buildingsAdded.push(building.id);
    afterMapEdit(state, ctx, { tiles, roads: false, buildings: true });
  },
};

/**
 * debugSetWear (P4-03): the share of life of one plant or water building, in millionths, 0..the end of its kind
 * (`wearEnd`). Its output and upkeep follow at once (the networks are recomputed); a power plant set to its end
 * explodes at the next month close (`wearMonthly`). Debug only, like `debugSpawnBuilding`.
 */
export const debugSetWear: CommandHandler<CommandOf<'debugSetWear'>> = {
  devOnly: true,

  validate(state, cmd) {
    const b = state.buildingIndex.get(cmd.id);
    if (!b) return rejected('invalid_value', `no building ${cmd.id}`);
    if (wearTableOf(b.kind) === null) return rejected('invalid_value', `a ${b.kind} does not wear`);
    if (b.state !== 'active') return rejected('invalid_value', 'only an active building wears');
    const end = wearEnd(b.kind);
    if (!Number.isInteger(cmd.wear) || cmd.wear < 0 || cmd.wear > end) return rejected('invalid_value', `wear must be an integer in [0, ${end}]`);
    return accepted(0, footprintTiles(state.world, b));
  },

  apply(state, cmd, validation, ctx) {
    const b = state.buildingIndex.get(cmd.id)!;
    b.wear = cmd.wear;
    for (const i of validation.affected) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
    ctx.changes.buildingsChanged.push(b.id);
    recomputeUtilities(state, ctx.changes.dirty);
  },
};
