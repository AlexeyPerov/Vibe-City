// stepTick: the only way the world advances (ARCHITECTURE §5).

import { createWorldChange, type SimEvent, type WorldChange } from '../events.ts';
import { applyCommand } from '../rules/apply.ts';
import type { Command, ValidationResult } from '../rules/commands.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isMonthStart } from './clock.ts';
import { economySystem } from './economy.ts';
import { fieldsSystem } from './fields.ts';
import { growthSystem } from './growth.ts';
import { notificationsSystem } from './notifications.ts';
import { utilitiesSystem } from './utilities.ts';

/** Systems see the tick being processed through `state.tick` and report through `ctx`. */
export type SystemStep = (state: GameState, ctx: ApplyContext) => void;

export interface SimSystem {
  name: string;
  /** Every tick. */
  daily?: SystemStep;
  /** On the last day of every month, in list order. */
  monthly?: SystemStep;
}

/**
 * Fixed order of systems; a new system is one line here:
 * growth (daily; its monthly summary first) → utilities → fields → economy → notifications (monthly).
 */
export const SYSTEMS: readonly SimSystem[] = [
  growthSystem,
  utilitiesSystem,
  fieldsSystem,
  economySystem,
  notificationsSystem,
];

export interface CommandOutcome {
  cmd: Command;
  result: ValidationResult;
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
 * 3. on the last day of a month runs monthly systems, so once `tick` reaches the 1st of a month
 *    the previous month is closed (after `step(30)` from Jan 1 the date is Feb 1, January done);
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
    const result = applyCommand(state, cmd, ctx);
    outcomes.push({ cmd, result });
    if (!result.ok) ctx.events.push({ kind: 'commandRejected', cmd, issues: result.issues });
  }

  for (const system of systems) system.daily?.(state, ctx);

  const nextTick = state.tick + 1;
  if (isMonthStart(nextTick)) {
    for (const system of systems) system.monthly?.(state, ctx);
    ctx.events.push({ kind: 'monthStarted', tick: nextTick });
  }

  state.tick = nextTick;
  return { changes: ctx.changes, events: ctx.events, commands: outcomes };
}
