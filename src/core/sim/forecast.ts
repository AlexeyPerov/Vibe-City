// The conditional 12-month forecast (GAME_DESIGN proto-2 §4.2, P2-03; proto-3 §3, §4, §6): the city as it is now,
// run forward through the same money functions as the month close (taxIncome, ordinanceIncome, operatingExpenses —
// upkeep at department and building funding, the ordinances in force, the collection fee) and the schedule of every
// loan (`loansSchedule`, which the budget window shows too); for an unchanged city it equals the next 12 closes
// (P3-11). It assumes no growth, no demolition and no new loan, the current taxes and funding;
// buildings under construction already cost upkeep, unfinished housing pays no tax; the collection fee of every
// month is what the coming close would collect now (`plannedCollection`, P3-09). Read-only: the
// state and the RNG are left exactly as they were.

import { BALANCE } from '../config/balance.ts';
import type { Forecast, ForecastAssumption, ForecastMonth } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { monthIndexOf } from './clock.ts';
import { computeStats } from './economy.ts';
import { loansSchedule, operatingExpenses, sumExpenses, taxIncome } from './finance.ts';
import { ordinanceIncome } from './ordinances.ts';

export const FORECAST_ASSUMPTIONS: readonly ForecastAssumption[] = [
  'no_growth',
  'no_demolition',
  'no_new_loans',
  'current_taxes_and_funding',
  'construction_upkeep_included',
];

/**
 * The next `months` month closes, starting with the open month: its closing funds continue from the
 * funds of now (what the month already spent or borrowed is in them). `firstNegative` is the first
 * month that would close below zero.
 */
export function forecast(state: GameState, months: number = BALANCE.finance.forecastMonths): Forecast {
  const { economy } = state;
  const income = taxIncome(computeStats(state), economy.taxRates);
  const taxes = income.R + income.C + income.I;
  const gambling = ordinanceIncome(state);
  const upkeep = sumExpenses(operatingExpenses(state));
  const start = monthIndexOf(state.tick) * BALANCE.time.daysPerMonth;
  const rows: ForecastMonth[] = [];
  let funds = economy.funds;
  const loans = loansSchedule(economy.loans, months).rows;
  for (let k = 0; k < months; k++) {
    const { interest, principal } = loans[k] ?? { interest: 0, principal: 0 };
    const operatingExpensesTotal = upkeep + interest;
    funds += taxes + gambling - operatingExpensesTotal - principal;
    rows.push({
      monthStartTick: start + k * BALANCE.time.daysPerMonth,
      taxes,
      gambling,
      operatingExpenses: operatingExpensesTotal,
      interest,
      principal,
      closingFunds: funds,
    });
  }
  const negative = rows.findIndex((m) => m.closingFunds < 0);
  return { months: rows, firstNegative: negative < 0 ? null : negative, assumptions: [...FORECAST_ASSUMPTIONS] };
}
