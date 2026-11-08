// What a tick (or an immediately applied command) reports outward: world changes for the renderer
// and simulation events for UI and notifications. Both are plain data (D-12).

import type { Command, Issue } from './rules/commands.ts';
import type { NotificationKey } from './sim/notifications.ts';
import type { MonthReport } from './state.ts';
import type { TileIndex } from './types.ts';
import { createDirtySet, isDirtyEmpty, mergeDirty, type DirtySet } from './world/chunks.ts';

export interface WorldChange {
  /** Everything changed (new game or load): consumers rebuild from scratch. */
  full: boolean;
  dirty: DirtySet;
  buildingsAdded: number[];
  buildingsRemoved: number[];
}

export type NotificationSeverity = 'hint' | 'info' | 'warning' | 'critical';

/** Simulation events. Later tasks extend the union (budget, growth, ...). */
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
  | { kind: 'commandRejected'; cmd: Command; issues: Issue[] };

export function createWorldChange(): WorldChange {
  return { full: false, dirty: createDirtySet(), buildingsAdded: [], buildingsRemoved: [] };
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
  return into;
}

export function isEmptyChange(change: WorldChange): boolean {
  return (
    !change.full &&
    change.buildingsAdded.length === 0 &&
    change.buildingsRemoved.length === 0 &&
    isDirtyEmpty(change.dirty)
  );
}
