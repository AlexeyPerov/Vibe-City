import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { EXPENSE_LINES, placeableSpec } from '../config/civic.ts';
import { annuityPayment, loanIssue, outstandingAfter, type LoanState } from '../contracts.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import { fundingMax, type GameState } from '../state.ts';
import { perType, type BuildingStage, type CivicKind, type ZoneKey } from '../types.ts';
import { defaultDeveloperOf } from '../world/buildings.ts';
import {
  buildingUpkeepOf,
  effectiveCapacity,
  incomePerUnitOf,
  kindUpkeepAt,
  largestLoan,
  loanAfterPayment,
  loanPaymentDue,
  loanRefusal,
  loanSchedule,
  loansSchedule,
  newLoan,
  taxIncome,
  totalDebt,
  operatingExpenses,
  sumExpenses,
  upkeepAtFunding,
  UPKEEP_SOURCES,
} from './finance.ts';
import { capacityOf, stageIncomeFactor, topStage } from './stages.ts';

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

describe('SC4 loans: annuity, limits and the schedule of all of them (GAME_DESIGN proto-3 §4, P3-03)', () => {
  const L = BALANCE.loans;

  it('the annuity payment of BALANCE §6: 123 for 10 000, 1 239 for 100 000, 2 479 for 200 000', () => {
    expect([L.termMonths, L.annualRateBp]).toEqual([120, 850]);
    expect(newLoan(0, 10_000).payment).toBe(123);
    expect(newLoan(0, 100_000).payment).toBe(1_239);
    expect(newLoan(0, 200_000).payment).toBe(2_479);
    // ⌊P · r / (1 − (1 + r)^−120)⌋ with r = 0.085 / 12, for every allowed amount.
    const r = 0.085 / 12;
    for (let amount = L.min; amount <= L.max; amount += L.step) {
      expect(annuityPayment({ principal: amount, termMonths: 120, annualRateBp: 850 })).toBe(Math.floor((amount * r) / (1 - (1 + r) ** -120)));
    }
  });

  it.each([5_000, 10_000, 100_000, 135_000, 200_000])('%i: interest on what is owed, payment − interest of principal, the last payment takes the rest; principal sums to the amount', (amount) => {
    const loan = newLoan(42, amount);
    expect(loan).toEqual({ principal: amount, outstanding: amount, termMonths: 120, annualRateBp: 850, payment: loan.payment, monthsPaid: 0, takenTick: 42 });
    expect(loanIssue(loan)).toBeNull();
    const schedule = loanSchedule(loan);
    expect(schedule.rows).toHaveLength(120);
    let owed = amount;
    for (const row of schedule.rows) {
      expect(row.interest).toBe(Math.round((owed * 850) / 120_000));
      if (row.month < 120) expect(row.interest + row.principal).toBe(loan.payment);
      owed -= row.principal;
      expect(row.outstanding).toBe(owed);
    }
    expect(owed).toBe(0);
    expect(schedule.totalPrincipal).toBe(amount);
    expect(schedule.rows[119]!.principal).toBeGreaterThanOrEqual(loan.payment - schedule.rows[119]!.interest);
    // Overpayment over the term ≈ 48.7 % of the amount (BALANCE §6 D); the floored payment adds a little.
    expect(schedule.totalInterest / amount).toBeGreaterThan(0.48);
    expect(schedule.totalInterest / amount).toBeLessThan(0.51);
    expect(schedule.totalPaid).toBe(amount + schedule.totalInterest);
  });

  it('a payment moves the record along and keeps it valid; after the last one it is gone', () => {
    let loan: LoanState | null = newLoan(0, 10_000);
    let paid = 0;
    for (let month = 1; month <= 120; month++) {
      expect(loan, `month ${month}`).not.toBeNull();
      paid += loanPaymentDue(loan).principal;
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

  it('a record whose payment or outstanding amount the schedule does not explain is refused', () => {
    const loan = newLoan(0, 10_000);
    expect(loanIssue({ ...loan, payment: 124 })).toMatch(/payment: 124, the schedule says 123/);
    expect(loanIssue({ ...loan, outstanding: 9_999 })).toMatch(/schedule says 10000/);
    let later = loan;
    for (let k = 0; k < 7; k++) later = loanAfterPayment(later)!;
    expect(outstandingAfter(loan, 7)).toBe(later.outstanding);
    expect(loanIssue({ ...later, outstanding: later.outstanding + 1 })).toMatch(/outstanding/);
  });

  it('a schedule from the middle lists only what is left', () => {
    let loan: LoanState | null = newLoan(0, 10_000);
    for (let k = 0; k < 115; k++) loan = loanAfterPayment(loan!);
    const rest = loanSchedule(loan);
    expect(rest.rows.map((r) => r.month)).toEqual([1, 2, 3, 4, 5]);
    expect(rest.totalPrincipal).toBe(loan!.outstanding);
    expect(loanSchedule(null)).toEqual({ rows: [], totalInterest: 0, totalPrincipal: 0, totalPaid: 0 });
  });

  it('the schedule of several loans sums them month by month and runs until the last is repaid', () => {
    let older = newLoan(0, 50_000);
    for (let k = 0; k < 30; k++) older = loanAfterPayment(older)!;
    const loans = [older, newLoan(900, 10_000)];
    const all = loansSchedule(loans);
    expect(all.rows).toHaveLength(120);
    const a = loanSchedule(loans[0]!);
    const b = loanSchedule(loans[1]!);
    expect(a.rows).toHaveLength(90);
    for (const row of all.rows) {
      const x = a.rows[row.month - 1];
      const y = b.rows[row.month - 1]!;
      expect(row.interest).toBe((x?.interest ?? 0) + y.interest);
      expect(row.principal).toBe((x?.principal ?? 0) + y.principal);
      expect(row.outstanding).toBe((x?.outstanding ?? 0) + y.outstanding);
    }
    expect(all.totalPrincipal).toBe(totalDebt(loans));
    expect(loansSchedule(loans, 12).rows).toEqual(all.rows.slice(0, 12));
  });

  it('limits (BALANCE §6): whole steps of 5 000 in 5 000..200 000, at most 10 loans, at most 2 000 000 owed; funds do not matter', () => {
    expect([L.min, L.max, L.step, L.maxCount, L.maxDebt]).toEqual([5_000, 200_000, 5_000, 10, 2_000_000]);
    expect(loanRefusal([], 5_000)).toBeNull();
    expect(loanRefusal([], 200_000)).toBeNull();
    for (const amount of [0, 4_999, 7_500, 12_345, 205_000, -5_000, 5_000.5, Number.NaN]) expect(loanRefusal([], amount), String(amount)).toBe('amount');
    const ten = Array.from({ length: 10 }, (_, k) => newLoan(k, 200_000));
    expect(totalDebt(ten)).toBe(2_000_000);
    expect(loanRefusal(ten.slice(0, 9), 200_000)).toBeNull();
    expect(loanRefusal(ten, 5_000)).toBe('count'); // the 11th
    // With the SC4 numbers the debt cap is ten full loans; with room for more loans it binds on its own.
    const roomy = { ...L, maxCount: 20 };
    expect(loanRefusal(ten, 5_000, roomy)).toBe('debt');
    expect(loanRefusal(ten.slice(0, 9), 200_000, roomy)).toBeNull();
    expect(loanRefusal(ten.slice(0, 9), 205_000, { ...roomy, max: 400_000 })).toBe('debt');
    expect(largestLoan([])).toBe(200_000);
    expect(largestLoan(ten)).toBe(0);
    expect(largestLoan(ten.slice(0, 9), roomy)).toBe(200_000);
    expect(largestLoan(ten, roomy)).toBe(0);
  });
});

describe('tax income (GAME_DESIGN proto-3 §5, AP-01, AP-02)', () => {
  /** An R/C/I of the zone's bridge developer at `stage` on one tile. */
  const at = (kind: ZoneKey, stage: number) => ({ kind, stage: stage as BuildingStage, w: 1, h: 1, developer: defaultDeveloperOf(kind) });
  /** Tax units of buildings (P5-02: Σ capacity × the stage's income factor, what `computeStats` sums). */
  const units = (bs: readonly ReturnType<typeof at>[]): number => bs.reduce((sum, b) => sum + capacityOf(b) * stageIncomeFactor(b), 0);

  it('rate of each type (tenths) × income per unit of the stage × its occupied units; one rounding per zone (P5-03)', () => {
    const homes = [...Array.from({ length: 10 }, () => at('R', 1)), at('R', 2), at('R', 2)];
    const shops = Array.from({ length: 4 }, () => at('C', 1));
    const taxUnits = perType((t) => (t === 'R2' ? units(homes) : t === 'Cs1' ? units(shops) / 2 : t === 'Cs2' ? units(shops) / 2 : 0));
    const rates = perType((t) => (t === 'Cs2' ? 120 : 90));
    const income = taxIncome({ taxUnits }, rates);
    const R = homes.reduce((sum, b) => sum + capacityOf(b) * incomePerUnitOf(b), 0) * 0.09;
    expect(income.R).toBe(Math.round(R));
    const shop = 4 * capacityOf(at('C', 1)) * incomePerUnitOf(at('C', 1));
    expect(income.C).toBe(Math.round((shop / 2) * 0.09 + (shop / 2) * 0.12));
    expect(income.I).toBe(0);
    expect(taxIncome({ taxUnits }, perType(() => 0))).toEqual({ R: 0, C: 0, I: 0 });
  });

  it('larger buildings pay less per resident or job (AP-02)', () => {
    for (const zone of ['R', 'C', 'I'] as const) {
      const per = Array.from({ length: topStage(zone) }, (_, k) => incomePerUnitOf(at(zone, k + 1)));
      expect(per[0]).toBe(BALANCE.taxes.incomePerUnit[zone]);
      for (let k = 1; k < per.length; k++) expect(per[k]!, `${zone} stage ${k + 1}`).toBeLessThan(per[k - 1]!);
    }
  });
});
