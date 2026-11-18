// Department funding and the loan (GAME_DESIGN proto-2 §4.1, §4.3). Both are free commands, so they work
// with negative funds too (only a cost is refused then, D-20). Funding changes what facilities can do
// and the variable part of their upkeep from now on; the month's expense is taken at its close, the
// history is never rewritten. The loan is paid out at once and repaid at every month close.

import { BALANCE } from '../config/balance.ts';
import { refreshParkEffect } from '../sim/fields.ts';
import { newLoan, receiveLoan } from '../sim/finance.ts';
import { fundingMovesParks } from '../sim/parks.ts';
import { isFundingLevel } from '../state.ts';
import { isDepartment } from '../types.ts';
import { accepted, rejected, type CommandOf } from './commands.ts';
import type { CommandHandler } from './registry.ts';

const F = BALANCE.funding;

export const setFunding: CommandHandler<CommandOf<'setFunding'>> = {
  validate(_state, cmd) {
    if (!isDepartment(cmd.department)) return rejected('invalid_value', 'department must be one of DEPARTMENTS');
    if (!isFundingLevel(cmd.level)) {
      return rejected('invalid_value', `level must be a whole percent ${F.min}..${F.max} in steps of ${F.step}`);
    }
    return accepted();
  },
  apply(state, cmd, _validation, ctx) {
    const { funding } = state.economy;
    if (funding[cmd.department] === cmd.level) return;
    funding[cmd.department] = cmd.level;
    // The park effect follows funding at once (P2-02 keeps it in desirability, which growth reads).
    if (cmd.department === 'parks' && fundingMovesParks(state)) refreshParkEffect(state, ctx);
  },
};

export const takeLoan: CommandHandler<CommandOf<'takeLoan'>> = {
  validate(state) {
    // The proto-2 rule until P3-03: one loan at a time.
    if (state.economy.loans.length > 0) return rejected('loan_outstanding', 'one loan at a time: repay the current one first');
    return accepted();
  },
  apply(state) {
    const loan = newLoan(state.tick);
    state.economy.loans.push(loan);
    receiveLoan(state.economy, loan.principal);
  },
};
