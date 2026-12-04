import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { ledgerClosing, monthReportIssue, openLedger } from '../contracts.ts';
import { isMonthStart } from '../sim/clock.ts';
import { forecast } from '../sim/forecast.ts';
import { ordinanceCost } from '../sim/ordinances.ts';
import { stepTick } from '../sim/tick.ts';
import { stateIssue } from '../state-check.ts';
import type { GameState, MonthReport } from '../state.ts';
import type { Command } from './commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

/** Steps to the next month close with the real systems; returns the closed report. */
function closeMonth(state: GameState, commands: Command[] = []): MonthReport {
  stepTick(state, commands);
  while (!isMonthStart(state.tick)) stepTick(state);
  return state.economy.lastMonth!;
}

/** A blank town with 240 residents (30 stage-1 houses) after its first month closed. */
function town(): GameState {
  const state = blankGame();
  for (let x = 0; x < 30; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, stage: 1 });
  closeMonth(state);
  return state;
}

describe('enactOrdinance (P3-04)', () => {
  it('nothing in the first month of a city: ordinance_too_early', () => {
    const state = blankGame();
    const { result, spent } = run(state, { type: 'enactOrdinance', id: 'curfew' });
    expect(result).toMatchObject({ ok: false, issues: [{ code: 'ordinance_too_early' }] });
    expect(spent).toBe(0);
    expect(state.economy.ordinances).toEqual([]);
  });

  it('charges the one-off price as a capital outflow and keeps the list sorted', () => {
    const state = town();
    const capital = state.economy.ledger.capitalOutflows;
    expect(validateCommand(state, { type: 'enactOrdinance', id: 'tire_recycling' })).toEqual({ ok: true, cost: 20, affected: [], issues: [] });
    expect(run(state, { type: 'enactOrdinance', id: 'tire_recycling' }).spent).toBe(20);
    expect(run(state, { type: 'enactOrdinance', id: 'curfew' }).spent).toBe(10);
    expect(state.economy.ordinances).toEqual(['curfew', 'tire_recycling']);
    expect(state.economy.ledger.capitalOutflows).toBe(capital + 30);
    expect(ledgerClosing(state.economy.ledger)).toBe(state.economy.funds);
    expect(stateIssue(state)).toBeNull();
  });

  it('without police the watch is refused with the reason; with a police post it passes', () => {
    const state = town();
    const refused = run(state, { type: 'enactOrdinance', id: 'neighborhood_watch' });
    expect(refused.result).toMatchObject({ ok: false, issues: [{ code: 'ordinance_requires', detail: 'neighborhood_watch needs police' }] });
    expect(refused.spent).toBe(0);
    stampPlaceable(state, 'police_post', 2, HIGHWAY_ROW + 2);
    expect(run(state, { type: 'enactOrdinance', id: 'neighborhood_watch' }).result.ok).toBe(true);
  });

  it('enacting one in force again is an error and costs nothing', () => {
    const state = town();
    run(state, { type: 'enactOrdinance', id: 'curfew' });
    const again = run(state, { type: 'enactOrdinance', id: 'curfew' });
    expect(again.result).toMatchObject({ ok: false, issues: [{ code: 'ordinance_in_force' }] });
    expect(again.spent).toBe(0);
  });

  it('unknown ids are invalid_value; a price above the funds is insufficient_funds; gambling is free even in debt', () => {
    const state = town();
    expect(run(state, { type: 'enactOrdinance', id: 'nuclear_free' } as never).result.issues[0]!.code).toBe('invalid_value');
    state.economy.funds = 5;
    state.economy.ledger = openLedger(5);
    expect(run(state, { type: 'enactOrdinance', id: 'curfew' }).result.issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    state.economy.funds = -100;
    state.economy.ledger = openLedger(-100);
    expect(run(state, { type: 'enactOrdinance', id: 'gambling' }).result).toEqual({ ok: true, cost: 0, affected: [], issues: [] });
  });

  it('an ordinance stays in force when the building it needed is gone', () => {
    const state = town();
    const post = stampPlaceable(state, 'police_post', 2, HIGHWAY_ROW + 2);
    run(state, { type: 'enactOrdinance', id: 'neighborhood_watch' });
    expect(run(state, { type: 'bulldoze', rect: { x: post.x, y: post.y, w: 1, h: 1 } }).result.ok).toBe(true);
    closeMonth(state);
    expect(state.economy.ordinances).toEqual(['neighborhood_watch']);
    expect(state.economy.lastMonth!.expenses.ordinances).toBe(10); // 10 + 0.001 × 240
  });
});

describe('repealOrdinance (P3-04)', () => {
  it('only one in force; charges its repeal price', () => {
    const state = town();
    expect(run(state, { type: 'repealOrdinance', id: 'curfew' }).result).toMatchObject({ ok: false, issues: [{ code: 'ordinance_not_in_force' }] });
    run(state, { type: 'enactOrdinance', id: 'gambling' });
    const { result, spent } = run(state, { type: 'repealOrdinance', id: 'gambling' });
    expect(result.cost).toBe(20);
    expect(spent).toBe(20);
    expect(state.economy.ordinances).toEqual([]);
  });
});

describe('ordinances at the month close (GAME_DESIGN §6, P3-D04)', () => {
  it('the ordinances line charges what is in force at the close; a repeal removes it from the next close on', () => {
    const state = town();
    const enacted = closeMonth(state, [
      { type: 'enactOrdinance', id: 'tire_recycling' },
      { type: 'enactOrdinance', id: 'smoke_detectors' },
    ]);
    // 20 + 0.001 × 240 and 0.001 × 240: 20.48, one rounding.
    expect(enacted.expenses.ordinances).toBe(20);
    expect(enacted.cashflow.capitalOutflows).toBe(30);
    expect(monthReportIssue(enacted)).toBeNull();
    const kept = closeMonth(state);
    expect(kept.expenses.ordinances).toBe(20);
    const repealed = closeMonth(state, [{ type: 'repealOrdinance', id: 'tire_recycling' }]);
    expect(repealed.expenses.ordinances).toBe(0);
    expect(repealed.cashflow.capitalOutflows).toBe(10);
    expect(stateIssue(state)).toBeNull();
  });

  it('gambling: +100 a month on an income line of its own; the operating result and the ledger include it', () => {
    const state = town();
    const before = closeMonth(state);
    expect(before.gambling).toBe(0);
    const month = closeMonth(state, [{ type: 'enactOrdinance', id: 'gambling' }]);
    expect(month.gambling).toBe(BALANCE.ordinances.gambling.income);
    expect(month.cashflow.gambling).toBe(100);
    const taxes = month.income.R + month.income.C + month.income.I;
    let expenses = 0;
    for (const v of Object.values(month.expenses)) expenses += v;
    expect(month.operatingNet).toBe(taxes + 100 - expenses);
    expect(month.funds).toBe(month.cashflow.openingFunds + taxes + 100 - expenses);
    expect(monthReportIssue(month)).toBeNull();
    expect(monthReportIssue({ ...month, gambling: 0 })).toMatch(/operatingNet/);
    const after = closeMonth(state, [{ type: 'repealOrdinance', id: 'gambling' }]);
    expect(after.gambling).toBe(0);
  });

  it('the forecast carries the price and the income of what is in force', () => {
    const state = town();
    const base = forecast(state).months[0]!;
    run(state, { type: 'enactOrdinance', id: 'gambling' });
    run(state, { type: 'enactOrdinance', id: 'water_saving' }); // 50 + 0.005 × 240 = 51.2 → 51
    expect(ordinanceCost(state, 'water_saving')).toBe(51);
    const next = forecast(state).months[0]!;
    expect(next.gambling).toBe(100);
    expect(next.operatingExpenses - base.operatingExpenses).toBe(51);
    // One-offs (0 + 10) are already out of the funds the forecast starts from.
    expect(next.closingFunds - base.closingFunds).toBe(100 - 51 - 10);
    const report = closeMonth(state);
    expect(report.funds).toBe(next.closingFunds);
  });
});
