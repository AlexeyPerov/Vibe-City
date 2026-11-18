// stepTick: the only way the world advances (ARCHITECTURE §5).

import type { LocalFireReport, WasteMassReport } from '../contracts.ts';
import { createWorldChange, type SimEvent, type WorldChange } from '../events.ts';
import { applyCommandRecorded } from '../rules/apply.ts';
import type { Command, UndoRecord, ValidationResult } from '../rules/commands.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { CityStats, GameState } from '../state.ts';
import { isMonthStart } from './clock.ts';
import { computeStats, economySystem } from './economy.ts';
import { fieldsSystem } from './fields.ts';
import { growthSystem } from './growth.ts';
import { incidentsSystem } from './incidents.ts';
import { notificationsSystem } from './notifications.ts';
import type { CityServices } from './services.ts';
import { servicesSystem, socialSystem, type BuildingRisk } from './social.ts';
import { strikesSystem } from './strikes.ts';
import { utilitiesSystem } from './utilities.ts';
import { wasteSystem } from './waste.ts';

/**
 * What the steps of one month close hand to each other (ARCHITECTURE proto-2 §4). Created by
 * `stepTick` on the last day of a month, before the first monthly step; never saved (the close runs
 * within one tick). A step that finds its input missing — a test running a subset of `SYSTEMS` —
 * computes it from the state.
 */
export interface MonthClose {
  /**
   * Step 1: the city as the month closes, before any fire — taxes and `populationForTaxes` of the
   * report; power and water figures are those of the last recompute.
   */
  readonly snapshot: CityStats;
  /** Step 3: the four allocations (re-allocated in step 7 when a fire changed the buildings). */
  services: CityServices | null;
  /** Step 4: the waste mass report of the month. */
  waste: WasteMassReport | null;
  /** Step 5: crime and fire risk of the active R/C/I, street waste included. */
  risks: BuildingRisk[] | null;
  /** Step 6: the month's local fire, if any. */
  fire: LocalFireReport | null;
}

export function openMonthClose(state: GameState): MonthClose {
  return { snapshot: computeStats(state), services: null, waste: null, risks: null, fire: null };
}

/** Systems see the tick being processed through `state.tick` and report through `ctx`. */
export type SystemStep = (state: GameState, ctx: ApplyContext) => void;

/** A monthly step also gets what the earlier steps of the same close produced (absent when called directly). */
export type MonthlyStep = (state: GameState, ctx: ApplyContext, month?: MonthClose) => void;

export interface SimSystem {
  name: string;
  /** Every tick. */
  daily?: SystemStep;
  /** On the last day of every month, in list order. */
  monthly?: MonthlyStep;
}

/**
 * Fixed order of systems; a new system is one line here. Monthly, ARCHITECTURE proto-2 §4:
 * 1. growth — the month's summary (the snapshot is taken by `stepTick` before it);
 * 2. utilities — power and water with civic consumption;
 * 3. services — allocation, education; then strikes start and end by this month's funding and load
 *    (proto-3 P3-02), acting from the next allocation;
 * 4. waste — decomposition, generation, recycling, burning, landfills, the mass report;
 * 5. social — health with this month's waste, crime and fire risk;
 * 6. incidents — at most one local fire;
 * 7. fields — utilities again after a fire, stats, pollution and desirability for the next month;
 * 8. economy — taxes of the snapshot, upkeep, loan, demand, history;
 * 9. notifications.
 * Growth also runs daily (construction and one slice of the map).
 */
export const SYSTEMS: readonly SimSystem[] = [
  growthSystem,
  utilitiesSystem,
  servicesSystem,
  strikesSystem,
  wasteSystem,
  socialSystem,
  incidentsSystem,
  fieldsSystem,
  economySystem,
  notificationsSystem,
];

export interface CommandOutcome {
  cmd: Command;
  result: ValidationResult;
  /** What an accepted build command did, for a later `undo` (P2-D52); `null` otherwise. */
  undo: UndoRecord | null;
}

export interface TickResult {
  changes: WorldChange;
  events: SimEvent[];
  /** Results of the commands passed to this tick, in order. */
  commands: CommandOutcome[];
}

/**
 * Advances `state` by one day:
 * 1. applies `commands` in order (handlers update derived layers right away);
 * 2. runs daily systems;
 * 3. on the last day of a month takes the month's snapshot and runs monthly systems, so once `tick`
 *    reaches the 1st of a month the previous month is closed (after `step(30)` from Jan 1 the date is Feb 1, January done);
 * 4. increments `tick`.
 */
export function stepTick(
  state: GameState,
  commands: readonly Command[] = [],
  systems: readonly SimSystem[] = SYSTEMS,
): TickResult {
  const ctx: ApplyContext = { changes: createWorldChange(), events: [] };
  const outcomes: CommandOutcome[] = [];

  for (const cmd of commands) {
    const { result, undo } = applyCommandRecorded(state, cmd, ctx);
    outcomes.push({ cmd, result, undo });
    if (!result.ok) ctx.events.push({ kind: 'commandRejected', cmd, issues: result.issues });
  }

  for (const system of systems) system.daily?.(state, ctx);

  const nextTick = state.tick + 1;
  if (isMonthStart(nextTick)) {
    const month = openMonthClose(state);
    for (const system of systems) system.monthly?.(state, ctx, month);
    ctx.events.push({ kind: 'monthStarted', tick: nextTick });
  }

  state.tick = nextTick;
  return { changes: ctx.changes, events: ctx.events, commands: outcomes };
}
