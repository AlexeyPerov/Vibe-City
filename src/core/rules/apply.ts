import { chargeCapital, refundCapital } from '../sim/finance.ts';
import type { GameState } from '../state.ts';
import { captureUndo, finishUndo } from './cmd-undo.ts';
import type { Command, UndoRecord, ValidationResult } from './commands.ts';
import { getCommandHandler, type ApplyContext } from './registry.ts';
import { validateCommand } from './validate.ts';

/** A command applied with what an `undo` needs to reverse it (`null` when it cannot be undone or failed). */
export interface RecordedCommand {
  result: ValidationResult;
  undo: UndoRecord | null;
}

/**
 * Validates and, if valid, applies `cmd` and charges its cost as a capital outflow of the open month's
 * ledger (proto-2 §4.2); an `undo` refunds instead (P2-D52). Returns the validation result; a rejected
 * command or a preview books nothing.
 */
export function applyCommand(state: GameState, cmd: Command, ctx: ApplyContext): ValidationResult {
  return apply(state, cmd, ctx, false).result;
}

/**
 * `applyCommand` that also writes down what an accepted build command did (`captureUndo`, P2-D52): the
 * session keeps the records for the player's Undo. Ticks and the paused session apply through it.
 */
export function applyCommandRecorded(state: GameState, cmd: Command, ctx: ApplyContext): RecordedCommand {
  return apply(state, cmd, ctx, true);
}

function apply(state: GameState, cmd: Command, ctx: ApplyContext, record: boolean): RecordedCommand {
  const result = validateCommand(state, cmd);
  if (!result.ok) return { result, undo: null };
  const handler = getCommandHandler(cmd.type);
  if (!handler) throw new Error(`Handler for "${cmd.type}" disappeared after validation`);
  const undo = record ? captureUndo(state, cmd, result) : null;
  handler.apply(state, cmd, result, ctx);
  chargeCapital(state.economy, result.cost);
  if (result.refund) refundCapital(state.economy, result.refund);
  if (undo) finishUndo(state, undo);
  return { result, undo };
}
