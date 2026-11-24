// Ordinances (GAME_DESIGN proto-3 §6, P3-04): enact and repeal. Each has a one-off price (`enact`, `repeal`
// of `BALANCE.ordinances`) charged like any paid command — a capital outflow of the open month, refused when
// the funds do not cover it (D-20). The monthly price and the effects follow `economy.ordinances` at every
// month close (`core/sim/ordinances.ts`). Not undoable: undo is for build actions only (P2-D52).

import { isEnacted, ordinanceAvailability, ordinanceNumbers, withOrdinance, withoutOrdinance, type OrdinanceBlock } from '../sim/ordinances.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import type { GameState } from '../state.ts';
import { isOrdinanceId, type OrdinanceId } from '../types.ts';
import { accepted, rejected, type CommandOf, type IssueCode, type ValidationResult } from './commands.ts';
import type { ApplyContext, CommandHandler } from './registry.ts';

const BLOCK_ISSUES: Record<OrdinanceBlock, IssueCode> = {
  in_force: 'ordinance_in_force',
  first_month: 'ordinance_too_early',
  requires: 'ordinance_requires',
};

/** What `enactOrdinance { id }` may not do now (funds aside), or `null`; the budget window shares it. */
export function enactOrdinanceIssue(state: GameState, id: unknown): ValidationResult | null {
  if (!isOrdinanceId(id)) return rejected('invalid_value', `unknown ordinance ${String(id)}`);
  const { block, missing } = ordinanceAvailability(state, id);
  if (block === null) return null;
  const detail: Record<OrdinanceBlock, string> = {
    in_force: `${id} is already in force`,
    first_month: 'no ordinance in the first month of a city',
    requires: `${id} needs ${missing.join(' and ')}`,
  };
  return rejected(BLOCK_ISSUES[block], detail[block]);
}

export const enactOrdinance: CommandHandler<CommandOf<'enactOrdinance'>> = {
  validate(state, cmd) {
    return enactOrdinanceIssue(state, cmd.id) ?? accepted(ordinanceNumbers(cmd.id).enact);
  },
  apply(state, cmd, _validation, ctx) {
    state.economy.ordinances = withOrdinance(state.economy.ordinances, cmd.id);
    refreshNetworks(state, cmd.id, ctx);
  },
};

/**
 * Power and Water Conservation change what every consumer draws (P3-10): the networks are recomputed at once, so the
 * layers, spare capacity and the inspector follow the ordinance without waiting for the month close.
 */
function refreshNetworks(state: GameState, id: OrdinanceId, ctx: ApplyContext): void {
  const { effects } = ordinanceNumbers(id);
  if ('power' in effects || 'water' in effects) recomputeUtilities(state, ctx.changes.dirty);
}

/** What `repealOrdinance { id }` may not do (funds aside), or `null`. */
export function repealOrdinanceIssue(state: GameState, id: unknown): ValidationResult | null {
  if (!isOrdinanceId(id)) return rejected('invalid_value', `unknown ordinance ${String(id)}`);
  return isEnacted(state, id) ? null : rejected('ordinance_not_in_force', `${id} is not in force`);
}

export const repealOrdinance: CommandHandler<CommandOf<'repealOrdinance'>> = {
  validate(state, cmd) {
    return repealOrdinanceIssue(state, cmd.id) ?? accepted(ordinanceNumbers(cmd.id).repeal);
  },
  apply(state, cmd, _validation, ctx) {
    state.economy.ordinances = withoutOrdinance(state.economy.ordinances, cmd.id);
    refreshNetworks(state, cmd.id, ctx);
  },
};
