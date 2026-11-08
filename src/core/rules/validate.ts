// The single validation entry point (D-16): tool previews and command application use the same call.

import type { GameState } from '../state.ts';
import { isCommandType, rejected, type Command, type ValidationResult } from './commands.ts';
import { getCommandHandler } from './registry.ts';

export function validateCommand(state: GameState, cmd: Command): ValidationResult {
  // Commands may come from the debug console as arbitrary JSON.
  const type: unknown = (cmd as { type?: unknown } | null)?.type;
  if (!isCommandType(type)) return rejected('unknown_command', `unknown command type: ${String(type)}`);

  const handler = getCommandHandler(type);
  if (!handler) return rejected('not_implemented', `"${type}" has no handler yet`);

  const result = handler.validate(state, cmd);
  if (result.ok && result.cost > 0 && result.cost > state.economy.funds) {
    // The whole operation is rejected when it is unaffordable (D-20: no building while in debt).
    return { ...result, ok: false, issues: [...result.issues, { code: 'insufficient_funds' }] };
  }
  return result;
}
