import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { openLedger } from '../contracts.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { isMonthStart } from './clock.ts';
import { economySystem } from './economy.ts';
import { fieldsSystem } from './fields.ts';
import { loanAfterPayment } from './finance.ts';
import { forecast, FORECAST_ASSUMPTIONS } from './forecast.ts';
import { notificationsSystem } from './notifications.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { utilitiesSystem } from './utilities.ts';

/** The month close without growth: the city stays as it is, the money moves for real. */
const FROZEN: readonly SimSystem[] = [utilitiesSystem, fieldsSystem, economySystem, notificationsSystem];

/** Houses, shops and industry next to the highway, utilities, a school, a park site and roads. */
function town(): GameState {
  const state = blankGame();
  for (let x = 2; x < 10; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, kind: 'R', level: 2 });
  for (let x = 10; x < 13; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, kind: 'C', level: 2 });
  stampBuilding(state, { x: 13, y: HIGHWAY_ROW + 1, kind: 'I', level: 1 });
  stampBuilding(state, { x: 14, y: HIGHWAY_ROW + 1, kind: 'power_plant', w: 2, h: 2 });
  stampBuilding(state, { x: 16, y: HIGHWAY_ROW + 1, kind: 'water_pump' });
  stampBuilding(state, { x: 18, y: HIGHWAY_ROW + 1, kind: 'school', w: 2, h: 2 });
  run(state, { type: 'placeBuilding', kind: 'park', x: 20, y: HIGHWAY_ROW + 1 }); // a site: upkeep already
  run(state, { type: 'buildRoad', path: [5, 6, 7, 8].map((y) => ({ x: 22, y })) });
  run(state, { type: 'setFunding', department: 'education', level: 55 });
  run(state, { type: 'setTaxRate', zone: 'C', rate: 9 });
  return state;
}

function stepToClose(state: GameState): void {
  stepTick(state, [], FROZEN);
  while (!isMonthStart(state.tick)) stepTick(state, [], FROZEN);
}

describe('12-month forecast (P2-03)', () => {
  it('for an unchanged city it equals the next 12 closes, including the end of the loan', () => {
    const state = town();
    run(state, { type: 'takeLoan' });
    // Close to its end: 8 payments left, the last one inside the window.
    let loan = state.economy.loan!;
    for (let k = 0; k < 52; k++) loan = loanAfterPayment(loan)!;
    state.economy.loan = loan;
    for (let d = 0; d < 10; d++) stepTick(state, [], FROZEN); // mid-month: some days already gone
    const f = forecast(state);
    expect(f.months).toHaveLength(BALANCE.finance.forecastMonths);
    expect(f.assumptions).toEqual([...FORECAST_ASSUMPTIONS]);

    for (const [k, month] of f.months.entries()) {
      stepToClose(state);
      const report = state.economy.lastMonth!;
      expect(report.monthStartTick, `month ${k}`).toBe(month.monthStartTick);
      expect(report.cashflow!.taxes, `taxes ${k}`).toBe(month.taxes);
      expect(report.cashflow!.operatingExpenses, `operating ${k}`).toBe(month.operatingExpenses);
      expect(report.expenses.loanInterest, `interest ${k}`).toBe(month.interest);
      expect(report.cashflow!.principalPaid, `principal ${k}`).toBe(month.principal);
      expect(report.funds, `closing ${k}`).toBe(month.closingFunds);
    }
    expect(state.economy.loan).toBeNull();
    expect(f.months.slice(8).every((m) => m.principal === 0 && m.interest === 0)).toBe(true);
    expect(f.months[7]!.principal).toBe(206);
    expect(f.months[0]!.taxes).toBeGreaterThan(0);
    // Upkeep of the park site and the school at 55% are in it.
    const upkeep = f.months[11]!.operatingExpenses;
    expect(upkeep).toBe(state.economy.lastMonth!.cashflow!.operatingExpenses);
    expect(state.economy.lastMonth!.expenses.parks).toBe(placeableSpec('park').upkeep);
  });

  it('changes nothing: the state, its hash and the RNG are as before', () => {
    const state = town();
    run(state, { type: 'takeLoan' });
    const hash = hashState(state);
    const rng = [...state.rng];
    forecast(state);
    forecast(state, 36);
    expect(hashState(state)).toBe(hash);
    expect(state.rng).toEqual(rng);
  });

  it('names the first month that would close below zero, or none', () => {
    const rich = town();
    expect(forecast(rich).firstNegative).toBeNull();
    const poor = blankGame();
    stampBuilding(poor, { kind: 'hospital', x: 10, y: 20, w: 2, h: 2 }); // upkeep, no income
    poor.economy.funds = 1_000;
    poor.economy.ledger = openLedger(1_000);
    const upkeep = placeableSpec('hospital').upkeep;
    const f = forecast(poor);
    const first = Math.floor(1_000 / upkeep); // the month whose close goes below zero
    expect(f.firstNegative).toBe(first);
    expect(f.months[first]!.closingFunds).toBeLessThan(0);
    expect(f.months[first - 1]!.closingFunds).toBeGreaterThanOrEqual(0);
  });
});
