import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { openLedger, type LoanState } from '../contracts.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { financeIssue } from '../state-check.ts';
import type { GameState } from '../state.ts';
import { isMonthStart } from './clock.ts';
import { economySystem } from './economy.ts';
import { fieldsSystem, recomputeFields } from './fields.ts';
import { loanAfterPayment, loansSchedule } from './finance.ts';
import { forecast, FORECAST_ASSUMPTIONS } from './forecast.ts';
import { notificationsSystem } from './notifications.ts';
import { stepTick, SYSTEMS, type SimSystem } from './tick.ts';
import { utilitiesSystem } from './utilities.ts';
import { plannedCollection } from './waste.ts';
import { wearSystem } from './wear.ts';

/** The month close without growth: the city stays as it is, the money moves for real. */
const FROZEN: readonly SimSystem[] = [wearSystem, utilitiesSystem, fieldsSystem, economySystem, notificationsSystem];

/** Houses, shops and industry next to the highway, utilities, a school, a park site and roads. */
function town(): GameState {
  const state = blankGame();
  for (let x = 2; x < 10; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, kind: 'R', stage: 2 });
  for (let x = 10; x < 13; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, kind: 'C', stage: 2 });
  stampBuilding(state, { x: 13, y: HIGHWAY_ROW + 1, kind: 'I', stage: 1 });
  stampPlaceable(state, 'coal_plant', 14, HIGHWAY_ROW + 1); // 4×4: tiles 14..17
  stampPlaceable(state, 'water_pump', 18, HIGHWAY_ROW + 1);
  stampPlaceable(state, 'primary_school', 19, HIGHWAY_ROW + 1);
  run(state, { type: 'placeBuilding', kind: 'park', x: 21, y: HIGHWAY_ROW + 1 }); // a site: upkeep already
  run(state, { type: 'buildRoad', path: [5, 6, 7, 8].map((y) => ({ x: 22, y })) });
  run(state, { type: 'setFunding', department: 'education', level: 55 });
  run(state, { type: 'setTaxRate', zone: 'C', rate: 9 });
  // Desirability of the stamped town now, not at the first close: occupancy reads it (P5-03, AP-55).
  recomputeFields(state);
  return state;
}

function stepToClose(state: GameState): void {
  stepTick(state, [], FROZEN);
  while (!isMonthStart(state.tick)) stepTick(state, [], FROZEN);
}

describe('12-month forecast (P2-03, P3-03)', () => {
  it('for an unchanged city it equals the next 12 closes with three loans of different age, one ending inside', () => {
    const state = town();
    for (const amount of [10_000, 100_000, 200_000]) expect(run(state, { type: 'takeLoan', amount }).result.ok).toBe(true);
    // Ages: the first has 8 payments left (its last one inside the window), the second is 30 months in,
    // the third is new.
    const age = (loan: LoanState, months: number): LoanState => {
      let out = loan;
      for (let k = 0; k < months; k++) out = loanAfterPayment(out)!;
      return out;
    };
    const [a, b, c] = state.economy.loans;
    state.economy.loans = [age(a!, 112), age(b!, 30), c!];
    expect(financeIssue(state)).toBeNull();
    for (let d = 0; d < 10; d++) stepTick(state, [], FROZEN); // mid-month: some days already gone
    const f = forecast(state);
    expect(f.months).toHaveLength(BALANCE.finance.forecastMonths);
    expect(f.assumptions).toEqual([...FORECAST_ASSUMPTIONS]);
    // The forecast reads the schedule the budget window shows.
    expect(f.months.map((m) => [m.interest, m.principal])).toEqual(loansSchedule(state.economy.loans, 12).rows.map((r) => [r.interest, r.principal]));

    for (const [k, month] of f.months.entries()) {
      stepToClose(state);
      const report = state.economy.lastMonth!;
      expect(report.monthStartTick, `month ${k}`).toBe(month.monthStartTick);
      expect(report.cashflow.taxes, `taxes ${k}`).toBe(month.taxes);
      expect(report.cashflow.operatingExpenses, `operating ${k}`).toBe(month.operatingExpenses);
      expect(report.expenses.loanInterest, `interest ${k}`).toBe(month.interest);
      expect(report.cashflow.principalPaid, `principal ${k}`).toBe(month.principal);
      expect(report.funds, `closing ${k}`).toBe(month.closingFunds);
    }
    expect(state.economy.loans.map((l) => l.principal)).toEqual([100_000, 200_000]); // the first is repaid
    expect(state.economy.loans.map((l) => l.monthsPaid)).toEqual([42, 12]);
    expect(f.months[7]!.principal).toBeGreaterThan(f.months[8]!.principal); // the last payment of the first loan
    expect(f.months[0]!.taxes).toBeGreaterThan(0);
    // Upkeep of the park site and the school at 55% are in it.
    const upkeep = f.months[11]!.operatingExpenses - f.months[11]!.interest;
    expect(upkeep).toBe(state.economy.lastMonth!.cashflow.operatingExpenses - state.economy.lastMonth!.expenses.loanInterest);
    expect(state.economy.lastMonth!.expenses.parks).toBe(placeableSpec('park').upkeep);
  });

  it('changes nothing: the state, its hash and the RNG are as before', () => {
    const state = town();
    run(state, { type: 'takeLoan', amount: 10_000 });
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
    stampPlaceable(poor, 'clinic', 10, 20); // upkeep, no income
    poor.economy.funds = 1_000;
    poor.economy.ledger = openLedger(1_000);
    const upkeep = placeableSpec('clinic').upkeep;
    const f = forecast(poor);
    const first = Math.floor(1_000 / upkeep); // the month whose close goes below zero
    expect(f.firstNegative).toBe(first);
    expect(f.months[first]!.closingFunds).toBeLessThan(0);
    expect(f.months[first - 1]!.closingFunds).toBeGreaterThanOrEqual(0);
  });
});

describe('12-month forecast of a proto-3 city (P3-11)', () => {
  /** Every step of the real close but growth: the forecast's city does not grow (`no_growth`). */
  const STILL: readonly SimSystem[] = SYSTEMS.filter((s) => s.name !== 'growth');

  it('with loans, ordinances, department and building funding and the collection fee it equals the next 12 real closes', () => {
    const state = town();
    state.options.localFires = false; // a fire is a change of the city the forecast cannot know
    stampPlaceable(state, 'clinic', 24, HIGHWAY_ROW + 1);
    stampPlaceable(state, 'police_station', 26, HIGHWAY_ROW + 1);
    stampPlaceable(state, 'recycling_center', 2, HIGHWAY_ROW + 2);
    stampPlaceable(state, 'park', 9, HIGHWAY_ROW + 2); // finished: youth sports needs one (the town's own is a site)
    // An office tower (stage 8, 200 jobs, AP-47) makes 12 units a month: waste to collect at every close (the town's
    // small houses and shops make a unit only every few months since P5-02).
    stampBuilding(state, { kind: 'C', stage: 8, x: 11, y: HIGHWAY_ROW + 2 });
    expect(run(state, { type: 'zoneLandfill', rect: { x: 6, y: HIGHWAY_ROW + 2, w: 2, h: 2 } }).result.ok).toBe(true);
    for (let d = 0; d < 35; d++) stepTick(state, [], STILL); // into month 2: ordinances are open, waste on the streets
    const school = state.buildings.find((b) => b.kind === 'primary_school')!;
    const clinic = state.buildings.find((b) => b.kind === 'clinic')!;
    const commands: Command[] = [
      { type: 'takeLoan', amount: 25_000 },
      { type: 'takeLoan', amount: 5_000 },
      { type: 'setFunding', department: 'parks', level: 80 },
      { type: 'setFunding', department: 'police', level: 115 },
      { type: 'setBuildingFunding', id: school.id, funding: 120, fleetFunding: 60 },
      { type: 'setBuildingFunding', id: clinic.id, funding: 110 },
      ...(['curfew', 'free_clinics', 'gambling', 'neighborhood_watch', 'trash_presort', 'youth_sports', 'paper_reduction'] as const).map(
        (id): Command => ({ type: 'enactOrdinance', id }),
      ),
    ];
    for (const cmd of commands) expect(run(state, cmd).result, JSON.stringify(cmd)).toMatchObject({ ok: true });
    // No taxes here: the ordinances move desirability and so occupancy (P5-03, AP-55) — a change of the city the forecast
    // does not know (`no_growth`); the first test covers taxes.
    for (const zone of ['R', 'C', 'I'] as const) run(state, { type: 'setTaxRate', zone, rate: 0 });
    // The 5 000 loan pays off inside the window.
    const short = state.economy.loans[1]!;
    state.economy.loans[1] = { ...short, monthsPaid: short.termMonths - 5, outstanding: 4 * short.payment };
    const f = forecast(state);
    for (const [k, month] of f.months.entries()) {
      do stepTick(state, [], STILL);
      while (!isMonthStart(state.tick));
      const report = state.economy.lastMonth!;
      expect(report.monthStartTick, `month ${k}`).toBe(month.monthStartTick);
      expect(report.cashflow.taxes, `taxes ${k}`).toBe(month.taxes);
      expect(report.gambling, `gambling ${k}`).toBe(month.gambling);
      expect(report.cashflow.operatingExpenses, `operating ${k}`).toBe(month.operatingExpenses);
      expect(report.expenses.loanInterest, `interest ${k}`).toBe(month.interest);
      expect(report.cashflow.principalPaid, `principal ${k}`).toBe(month.principal);
      expect(report.funds, `closing ${k}`).toBe(month.closingFunds);
    }
    const last = state.economy.lastMonth!;
    expect(state.economy.loans).toHaveLength(1);
    expect(last.gambling).toBe(100);
    expect(last.expenses.ordinances).toBeGreaterThan(0);
    expect(last.expenses.waste).toBeGreaterThan(0); // landfill, recycling and the collection fee
    expect(plannedCollection(state)).toBeGreaterThan(0); // the fee of every month: what the close collects
    expect(Object.values(state.economy.strikes).every((s) => s === null)).toBe(true);
  });
});
