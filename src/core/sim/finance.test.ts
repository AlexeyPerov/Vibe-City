import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { EXPENSE_LINES, placeableSpec } from '../config/civic.ts';
import { loanIssue, type LoanState } from '../contracts.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import { fundingMax, type GameState } from '../state.ts';
import type { CivicKind } from '../types.ts';
import {
  buildingUpkeepOf,
  effectiveCapacity,
  kindUpkeepAt,
  loanAfterPayment,
  loanPaymentDue,
  loanSchedule,
  newLoan,
  operatingExpenses,
  sumExpenses,
  upkeepAtFunding,
  UPKEEP_SOURCES,
} from './finance.ts';

function civic(state: GameState, kind: CivicKind, x: number, y: number, buildState: 'active' | 'construction' = 'active'): void {
  const { w, h } = placeableSpec(kind);
  stampBuilding(state, { kind, x, y, w, h, state: buildState, readyAt: 50 });
}

describe('funding formulas (GAME_DESIGN proto-3 §3, P3-02)', () => {
  it('upkeep = round(full · funding / 100): proportional, nothing at 0 %, +20 % at 120 %', () => {
    expect('baseShare' in BALANCE.funding).toBe(false);
    expect([0, 5, 50, 95, 100, 120].map((f) => upkeepAtFunding(220, f))).toEqual([0, 11, 110, 209, 220, 264]);
    expect([0, 50, 100, 120].map((f) => upkeepAtFunding(15, f))).toEqual([0, 8, 15, 18]); // 7.5 → 8
    for (let f = 0; f <= 120; f += 5) {
      expect(upkeepAtFunding(300, f)).toBe(Math.round((300 * f) / 100));
      expect(Number.isInteger(upkeepAtFunding(37, f))).toBe(true);
    }
  });

  it('schools and health split upkeep into staff and buses or ambulances, each at its own funding (AP-21)', () => {
    const school = placeableSpec('primary_school');
    const fleet = school.upkeep * school.fleetShare;
    expect(fleet).toBeCloseTo(100, 9); // SC4 template: §100 of the school's upkeep pays the buses
    expect(kindUpkeepAt('primary_school', 100, 100)).toBeCloseTo(school.upkeep, 9);
    expect(kindUpkeepAt('primary_school', 50, 100)).toBeCloseTo((school.upkeep - fleet) / 2 + fleet, 9);
    expect(kindUpkeepAt('primary_school', 100, 0)).toBeCloseTo(school.upkeep - fleet, 9);
    expect(kindUpkeepAt('primary_school', 120, 120)).toBeCloseTo(school.upkeep * 1.2, 9);
    expect(kindUpkeepAt('medical_center', 0, 0)).toBe(0);
    // Kinds without a fleet: one part at the staff funding.
    expect(kindUpkeepAt('police_station', 50)).toBeCloseTo(placeableSpec('police_station').upkeep / 2, 9);
    expect(kindUpkeepAt('R', 100)).toBe(0);
  });

  it('effective capacity is nominal · funding / 100 in whole units, rounded down; 0% serves nobody', () => {
    expect([0, 5, 50, 55, 100].map((f) => effectiveCapacity(2500, f))).toEqual([0, 125, 1250, 1375, 2500]);
    expect(effectiveCapacity(333, 50)).toBe(166);
    expect(effectiveCapacity(1, 95)).toBe(0);
  });
});

describe('operating expenses', () => {
  it('one formula for every object at 0/50/100% funding, per department line', () => {
    const state = blankGame();
    civic(state, 'park', 2, HIGHWAY_ROW + 2);
    civic(state, 'plaza', 4, HIGHWAY_ROW + 2);
    civic(state, 'primary_school', 8, 20);
    civic(state, 'police_station', 12, 20, 'construction');
    civic(state, 'waste_to_energy', 16, 20);
    stampPlaceable(state, 'coal_plant', 22, 20);
    for (const level of [0, 50, 100, 120]) {
      for (const d of ['parks', 'education', 'police', 'waste'] as const) applyDepartmentFunding(state, d, Math.min(level, fundingMax(d)));
      const expenses = operatingExpenses(state);
      const at = (kind: CivicKind, f = level): number => upkeepAtFunding(placeableSpec(kind).upkeep, f);
      expect(expenses.parks, `parks ${level}`).toBe(Math.round((placeableSpec('park').upkeep + placeableSpec('plaza').upkeep) * Math.min(level, 100) / 100));
      expect(expenses.education).toBe(at('primary_school'));
      expect(expenses.police).toBe(at('police_station')); // under construction: upkeep all the same
      expect(expenses.waste).toBe(at('waste_to_energy'));
      expect(expenses.power).toBe(placeableSpec('coal_plant').upkeep); // a power plant at its own 100 %
      expect(expenses.fire + expenses.health + expenses.water + expenses.loanInterest + expenses.roads).toBe(0);
    }
    // 0 % costs nothing (no base share since P3-02).
    applyDepartmentFunding(state, 'parks', 0);
    expect(operatingExpenses(state).parks).toBe(0);
  });

  it('a building\'s own funding overrides its department until the next setFunding; a power plant pays at its own', () => {
    const state = blankGame();
    civic(state, 'police_station', 2, 20);
    civic(state, 'police_station', 6, 20);
    const coal = stampPlaceable(state, 'coal_plant', 22, 20);
    const full = placeableSpec('police_station').upkeep;
    const [a] = state.buildings;
    a!.funding = 50;
    expect(operatingExpenses(state).police).toBe(Math.round(full * 1.5));
    coal.funding = 50;
    expect(operatingExpenses(state).power).toBe(upkeepAtFunding(placeableSpec('coal_plant').upkeep, 50));
    applyDepartmentFunding(state, 'police', 120);
    expect(state.buildings.filter((b) => b.kind === 'police_station').map((b) => b.funding)).toEqual([120, 120]);
    expect(operatingExpenses(state).police).toBe(Math.round(full * 2.4));
    expect(buildingUpkeepOf(state, a!)).toBeCloseTo(full * 1.2, 9);
  });

  it('a building without road access or resources costs the same as a working one', () => {
    const connected = blankGame();
    const remote = blankGame();
    civic(connected, 'clinic', 6, HIGHWAY_ROW + 1);
    civic(remote, 'clinic', 6, 24);
    expect(operatingExpenses(remote)).toEqual(operatingExpenses(connected));
    expect(operatingExpenses(remote).health).toBe(placeableSpec('clinic').upkeep);
  });

  it('reports every expense line; interest goes to its own line; the sources are listed in one place', () => {
    const state = blankGame();
    const expenses = operatingExpenses(state, 37);
    expect(Object.keys(expenses)).toEqual([...EXPENSE_LINES]);
    expect(expenses.loanInterest).toBe(37);
    expect(sumExpenses(expenses)).toBe(37);
    expect(UPKEEP_SOURCES.length).toBeGreaterThanOrEqual(2);
  });
});

describe('the loan (GAME_DESIGN §4.3)', () => {
  it('10 000 over 60 months at 0.5% a month (6% a year): equal whole parts, the last one takes the rest; the schedule ends at 0', () => {
    const loan = newLoan(42);
    expect(loan).toEqual({ principal: 10_000, outstanding: 10_000, termMonths: 60, annualRateBp: 600, payment: 166, monthsPaid: 0, takenTick: 42 });
    expect(loanIssue(loan)).toBeNull();
    const schedule = loanSchedule(loan);
    expect(schedule.rows).toHaveLength(60);
    expect(schedule.rows.slice(0, 59).every((r) => r.principal === 166)).toBe(true);
    expect(schedule.rows[59]).toMatchObject({ month: 60, principal: 10_000 - 59 * 166, outstanding: 0 });
    expect(schedule.rows[59]!.principal).toBe(206);
    expect(schedule.totalPrincipal).toBe(10_000);
    // Interest on the outstanding amount before each payment, rounded to whole dollars.
    let outstanding = 10_000;
    for (const row of schedule.rows) {
      expect(row.interest).toBe(Math.round((outstanding * 600) / 120_000));
      outstanding -= row.principal;
    }
    expect(schedule.rows[0]!.interest).toBe(50);
    expect(schedule.totalInterest).toBe(schedule.rows.reduce((s, r) => s + r.interest, 0));
    expect(schedule.totalPaid).toBe(10_000 + schedule.totalInterest);
  });

  it('a payment moves the record along; after the last one it is gone', () => {
    let loan: LoanState | null = newLoan(0);
    let paid = 0;
    for (let month = 1; month <= 60; month++) {
      expect(loan, `month ${month}`).not.toBeNull();
      const due = loanPaymentDue(loan);
      paid += due.principal;
      loan = loanAfterPayment(loan!);
      if (loan) {
        expect(loanIssue(loan)).toBeNull();
        expect(loan.monthsPaid).toBe(month);
      }
    }
    expect(loan).toBeNull();
    expect(paid).toBe(10_000);
    expect(loanPaymentDue(null)).toEqual({ interest: 0, principal: 0 });
  });

  it('a schedule from the middle lists only what is left', () => {
    let loan: LoanState | null = newLoan(0);
    for (let k = 0; k < 55; k++) loan = loanAfterPayment(loan!);
    const rest = loanSchedule(loan);
    expect(rest.rows.map((r) => r.month)).toEqual([56, 57, 58, 59, 60]);
    expect(rest.totalPrincipal).toBe(loan!.outstanding);
    expect(loanSchedule(null)).toEqual({ rows: [], totalInterest: 0, totalPrincipal: 0, totalPaid: 0 });
  });
});
