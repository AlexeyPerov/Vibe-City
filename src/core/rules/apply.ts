import type { GameState } from '../state.ts';
import type { Command, ValidationResult } from './commands.ts';
import { getCommandHandler, type ApplyContext } from './registry.ts';
import { validateCommand } from './validate.ts';

/** Validates and, if valid, applies `cmd` and charges its cost. Returns the validation result. */
export function applyCommand(state: GameState, cmd: Command, ctx: ApplyContext): ValidationResult {
  const result = validateCommand(state, cmd);
  if (!result.ok) return result;
  const handler = getCommandHandler(cmd.type);
  if (!handler) throw new Error(`Handler for "${cmd.type}" disappeared after validation`);
  handler.apply(state, cmd, result, ctx);
  state.economy.funds -= result.cost;
  return result;
}
