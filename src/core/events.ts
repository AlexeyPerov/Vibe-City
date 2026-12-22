// What a tick (or an immediately applied command) reports outward: world changes for the renderer
// and simulation events for UI and notifications. Both are plain data (D-12).

import type { LocalFireReport, WasteMassReport } from './contracts.ts';
import type { Command, Issue } from './rules/commands.ts';
import type { NotificationKey } from './sim/notifications.ts';
import type { MonthReport } from './state.ts';
import type { BuildingStage, DeveloperType, ServiceKind, StrikeDepartment, TileIndex, TileRect, ZoneKey } from './types.ts';
import { createDirtySet, isDirtyEmpty, mergeDirty, type DirtySet } from './world/chunks.ts';

/**
 * Building ids are listed in order of the changes; a batch merged over several ticks may name one id
 * in more than one list (spawned, then completed; rebuilt away): consumers look the id up in the state.
 */
export interface WorldChange {
  /** Everything changed (new game or load): consumers rebuild from scratch. */
  full: boolean;
  dirty: DirtySet;
  buildingsAdded: number[];
  buildingsRemoved: number[];
  /** Buildings whose record changed in place: stage, state (construction → active → abandoned) or variant. */
  buildingsChanged: number[];
}

export type NotificationSeverity = 'hint' | 'info' | 'warning' | 'critical';

/**
 * A zone building as growth events name it; the footprint stays valid after the building is gone.
 * Civic buildings never grow, so they never appear here.
 */
export interface BuildingRef {
  id: number;
  kind: ZoneKey;
  x: number;
  y: number;
  /** The lot (P5-02: up to 8×8). */
  w: number;
  h: number;
  /** Stage after the change (proto-5 P5-00: was `level`). */
  stage: BuildingStage;
  /** Developer type after the change (P5-03). */
  developer: DeveloperType;
}

/** Growth of zone buildings (sim/growth.ts): one event per building state transition. */
export type GrowthEvent =
  /** An empty lot got a stage-1 construction site. */
  | { kind: 'buildingSpawned'; building: BuildingRef }
  /** Construction (a new building or a rebuild on a larger lot) finished: the building is `active`. */
  | { kind: 'buildingCompleted'; building: BuildingRef }
  | { kind: 'buildingUpgraded'; building: BuildingRef; from: BuildingStage }
  /** Lost the requirements of its stage for `troubleMonthsLimit` months. */
  | { kind: 'buildingDowngraded'; building: BuildingRef; from: BuildingStage }
  /** P5-02: a building grew onto a larger lot — `replaced` are it and the lower buildings the lot absorbed. */
  | { kind: 'buildingRebuilt'; building: BuildingRef; from: BuildingStage; replaced: number[] }
  | { kind: 'buildingAbandoned'; building: BuildingRef }
  /** P5-03: poorer occupants took the building over (its type one wealth level down, `from` the type it had). */
  | { kind: 'buildingDeclined'; building: BuildingRef; from: DeveloperType }
  /** P5-03: an abandoned building found occupants of its type again. */
  | { kind: 'buildingReoccupied'; building: BuildingRef }
  /** An abandoned building was torn down by the city itself; the lot is free again. */
  | { kind: 'buildingCleared'; building: BuildingRef };

/** Simulation events. Later tasks extend the union (budget, growth, ...); proto-2 owners are named per variant. */
export type SimEvent =
  /** A month has just ended; `tick` is the first day of the new month. */
  | { kind: 'monthStarted'; tick: number }
  /** The budget of the month that is ending has been closed (`report` is a copy of `economy.lastMonth`). */
  | { kind: 'monthlyBudget'; report: MonthReport }
  /** Emitted only through `emitNotification` (sim/notifications.ts), which applies cooldowns. */
  | {
      kind: 'notification';
      key: NotificationKey;
      severity: NotificationSeverity;
      params: Record<string, string | number>;
      /** Tile to focus the camera on. */
      tile?: TileIndex;
    }
  /** A queued command became invalid by the time it was applied. */
  | { kind: 'commandRejected'; cmd: Command; issues: Issue[] }
  /** P2-06: the month's local fire (at most one), emitted at the month close; P2-08 shows the effect. */
  | { kind: 'localFire'; fire: LocalFireReport }
  /** P2-06: the waste mass report of the month that is ending (step 4 of the close); P2-11 shows it. */
  | { kind: 'wasteReport'; report: WasteMassReport }
  /** P3-02: a department went on strike at this month close, until `untilTick` at most (sim/strikes.ts). */
  | { kind: 'strikeStarted'; service: StrikeDepartment; untilTick: number }
  /** P3-02: a strike ended at this month close: recovered, its term ran out, or no finished building is left. */
  | { kind: 'strikeEnded'; service: StrikeDepartment; reason: 'recovered' | 'expired' | 'no_buildings' }
  /**
   * P4-03 / P4-06: what the networks did at this close, one event per place, for the effects of the renderer (an
   * explosion over a plant's footprint, a spark at a power line tile, a fountain at a burst pipe tile). The rules
   * report through notifications; these only say where.
   */
  | { kind: 'plantExploded'; buildingId: number; rect: TileRect }
  | { kind: 'lineSparked'; tile: TileIndex }
  | { kind: 'pipeBurst'; tile: TileIndex }
  | GrowthEvent;

export function createWorldChange(): WorldChange {
  return { full: false, dirty: createDirtySet(), buildingsAdded: [], buildingsRemoved: [], buildingsChanged: [] };
}

export function fullWorldChange(): WorldChange {
  return { ...createWorldChange(), full: true };
}

/** Merges `from` into `into` and returns `into`. */
export function mergeChanges(into: WorldChange, from: WorldChange): WorldChange {
  into.full ||= from.full;
  mergeDirty(into.dirty, from.dirty);
  into.buildingsAdded.push(...from.buildingsAdded);
  into.buildingsRemoved.push(...from.buildingsRemoved);
  into.buildingsChanged.push(...from.buildingsChanged);
  return into;
}

export function isEmptyChange(change: WorldChange): boolean {
  return (
    !change.full &&
    change.buildingsAdded.length === 0 &&
    change.buildingsRemoved.length === 0 &&
    change.buildingsChanged.length === 0 &&
    isDirtyEmpty(change.dirty)
  );
}
