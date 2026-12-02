// stepTick: the only way the world advances (ARCHITECTURE §5).

import type { LoanState, LocalFireReport, WasteMassReport } from '../contracts.ts';
import { createWorldChange, type SimEvent, type WorldChange } from '../events.ts';
import { applyCommandRecorded } from '../rules/apply.ts';
import type { Command, UndoRecord, ValidationResult } from '../rules/commands.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { CityStats, GameState } from '../state.ts';
import { isMonthStart } from './clock.ts';
import { computeStats, economySystem } from './economy.ts';
import { fieldsSystem } from './fields.ts';
import type { Hotspot } from './fires.ts';
import { growthSystem } from './growth.ts';
import { incidentsSystem } from './incidents.ts';
import { notificationsSystem } from './notifications.ts';
import type { CityServices } from './services.ts';
import { servicesSystem, socialSystem } from './social.ts';
import { strikesSystem, type StrikeChange } from './strikes.ts';
import { utilitiesSystem } from './utilities.ts';
import { wasteSystem } from './waste.ts';
import { wearSystem } from './wear.ts';

/**
 * What the steps of one month close hand to each other (ARCHITECTURE proto-3 §5). Created by `stepTick` on
 * the last day of a month, before the first monthly step; never saved (the close runs within one tick). A
 * step that finds its input missing — a test running a subset of `SYSTEMS` — computes it from the state;
 * the notifications of step 9 then have nothing to report for it.
 */
export interface MonthClose {
  /**
   * Step 1: the city as the month closes, before any fire — taxes and `populationForTaxes` of the
   * report; power and water figures are those of the last recompute.
   */
  readonly snapshot: CityStats;
  /** Step 3: the allocations of schools and health (re-allocated in step 7 when a fire changed the buildings). */
  services: CityServices | null;
  /** Step 3b: strikes that started or ended at this close, in service order (P3-02; notified in step 9). */
  strikes: StrikeChange[];
  /** Step 4: the waste mass report of the month. */
  waste: WasteMassReport | null;
  /** Step 6: the hotspots the month's fires drew from (none while fires are off; notified in step 9). */
  hotspots: readonly Hotspot[];
  /** Step 6: the month's local fires (none while fires are off), `fires.ts`. */
  fires: LocalFireReport[];
  /** Step 7: the stats after the fires (`state.stats`), which the economy step reads without counting again. */
  stats: CityStats | null;
  /** Step 8: the loans this close's payment paid off, as they stood before it (notified in step 9). */
  repaidLoans: LoanState[];
}

export function openMonthClose(state: GameState): MonthClose {
  return { snapshot: computeStats(state), services: null, strikes: [], waste: null, hotspots: [], fires: [], stats: null, repaidLoans: [] };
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
 * Fixed order of systems; a new system is one line here. Monthly, ARCHITECTURE proto-3 §5 (P3-11):
 * 1. growth — the month's summary (the snapshot is taken by `stepTick` before it);
 * 1b. wear — plants and water buildings age by their funding and the load of the last recompute (P4-03, DECISIONS
 *    P4-D16); one at the end of its life explodes or stops; step 2 then shares the networks out at the new wear;
 * 2. utilities — plants at their funding and wear, the waste-to-energy plant at the `output` of last month's burning,
 *    the rolling blackout of this month's number; its own shortage notifications;
 * 3. services — allocation of schools and health, education; then strikes start and end by this month's
 *    funding and load (P3-02, DECISIONS P3-D14): a strike scales the police and fire fields at once (crime and
 *    the fires of this close read them) and the places of schools and health from the next allocation;
 * 4. waste — generation × ordinances × recycling, landfills (decay before intake), burning (`output` for next
 *    month), the collected units for the fee of step 8;
 * 5. social — health with this month's waste and the health ordinances; crime is derived from the police
 *    field and the crime ordinances whenever it is read (`cityCrime`);
 * 6. incidents — local fires: hotspots and random fires, put out by the fire field (P3-06);
 * 7. fields — utilities again after a fire, stats, pollution and desirability for the next month;
 * 8. economy — demand (taxes and the demand ordinances), the budget: taxes of the snapshot, upkeep at funding,
 *    ordinances, the collection fee, every loan's payment, history; the last step that changes the city;
 * 9. notifications — the economy checks and what the close changed: strikes, hotspots, loans repaid.
 * Growth also runs daily (construction and one slice of the map).
 */
export const SYSTEMS: readonly SimSystem[] = [
  growthSystem,
  wearSystem,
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
