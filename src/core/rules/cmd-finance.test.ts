import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { ledgerClosing, ledgerIssue, monthReportIssue, openLedger } from '../contracts.ts';
import { isMonthStart } from '../sim/clock.ts';
import { desirabilityTermsAt } from '../sim/fields.ts';
import { stepTick } from '../sim/tick.ts';
import { financeIssue } from '../state-check.ts';
import type { GameState, MonthReport } from '../state.ts';
import { DEPARTMENTS } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { buildingFundingEffect, departmentEffect } from '../sim/departments.ts';
import { operatingExpenses } from '../sim/finance.ts';
import { fundingEffect } from '../sim/funding.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import type { Command, CommandOf } from './commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from './test-helpers.ts';
import { validateCommand } from './validate.ts';

const LOAN = { principal: 10_000, annualRateBp: BALANCE.loans.annualRateBp };

/** Steps to the next month close with the real systems; returns the closed report. */
function closeMonth(state: GameState, commands: Command[] = []): MonthReport {
  stepTick(state, commands);
  while (!isMonthStart(state.tick)) stepTick(state);
  return state.economy.lastMonth!;
}

/** A blank city in debt the honest way: its ledger opened with the negative funds. */
function inDebt(funds: number): GameState {
  const state = blankGame();
  state.economy.funds = funds;
  state.economy.ledger = openLedger(funds);
  return state;
}

/** A town that earns taxes: four active R houses next to the highway. */
function taxedTown(): GameState {
  const state = blankGame();
  for (let x = 2; x < 6; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 1, kind: 'R', stage: 1 });
  return state;
}

describe('setFunding (P2-03)', () => {
  it('sets a department to a whole percent in steps of 5; anything else is invalid_value, nothing changes', () => {
    const state = blankGame();
    for (const level of [0, 5, 50, 95, 100, 105, 120]) {
      const { result, spent } = run(state, { type: 'setFunding', department: 'police', level });
      expect(result).toEqual({ ok: true, cost: 0, affected: [], issues: [] });
      expect(spent).toBe(0);
      expect(state.economy.funding.police).toBe(level);
    }
    const bad = [
      { type: 'setFunding', department: 'police', level: 7 },
      { type: 'setFunding', department: 'police', level: 125 },
      { type: 'setFunding', department: 'parks', level: 105 },
      { type: 'setFunding', department: 'police', level: -5 },
      { type: 'setFunding', department: 'police', level: 2.5 },
      { type: 'setFunding', department: 'police', level: '50' },
      { type: 'setFunding', department: 'roads', level: 50 },
      { type: 'setFunding', level: 50 },
    ] as unknown as Command[];
    const before = { ...state.economy.funding };
    for (const cmd of bad) {
      expect(run(state, cmd).result, JSON.stringify(cmd)).toMatchObject({ ok: false, cost: 0, issues: [{ code: 'invalid_value' }] });
    }
    expect(state.economy.funding).toEqual(before);
  });

  it('is free: works with negative funds, like setTaxRate (paid commands do not)', () => {
    const state = inDebt(-500);
    for (const d of DEPARTMENTS) expect(run(state, { type: 'setFunding', department: d, level: 25 }).result.ok).toBe(true);
    expect(run(state, { type: 'setTaxRate', zone: 'R', rate: 12 }).result.ok).toBe(true);
    expect(run(state, { type: 'buildRoad', path: [{ x: 9, y: 9 }] }).result.issues.map((i) => i.code)).toContain('insufficient_funds');
    expect(state.economy.funds).toBe(-500);
    expect(Object.values(state.economy.funding)).toEqual(DEPARTMENTS.map(() => 25));
  });

  it('a preview changes nothing; the month is charged at the funding of its close, history is not rewritten', () => {
    const state = blankGame();
    stampPlaceable(state, 'primary_school', 10, 20);
    const full = placeableSpec('primary_school').upkeep;
    const first = closeMonth(state);
    expect(first.expenses.education).toBe(full);
    validateCommand(state, { type: 'setFunding', department: 'education', level: 0 });
    expect(state.economy.funding.education).toBe(100);
    run(state, { type: 'setFunding', department: 'education', level: 0 });
    run(state, { type: 'setFunding', department: 'education', level: 50 }); // the level at the close counts
    const second = closeMonth(state);
    expect(second.expenses.education).toBe(Math.round(full * 0.5));
    expect(state.economy.history[0]).toBe(first);
    expect(first.expenses.education).toBe(full);
  });

  it('parks funding moves the park effect at once (refreshParkEffect)', () => {
    const state = blankGame();
    stampBuilding(state, { kind: 'park', x: 10, y: HIGHWAY_ROW + 2 });
    const { ctx } = run(state, { type: 'setFunding', department: 'parks', level: 50 });
    // Res 50 · 14 / 15 next to it, capped at 24, at half funding (P3-08).
    const at = (HIGHWAY_ROW + 2) * state.world.width + 11;
    expect(desirabilityTermsAt(state, 11, HIGHWAY_ROW + 2).parks).toBe(12);
    const half = state.world.desirability[at]!;
    expect(half).toBe(desirabilityTermsAt(state, 11, HIGHWAY_ROW + 2).total);
    expect(ctx.changes.dirty.tiles.overlays.size).toBeGreaterThan(0);
    run(state, { type: 'setFunding', department: 'parks', level: 0 });
    expect(state.world.desirability[at]).toBe(half - 12);
    // Without parks nothing to refresh: other departments never touch the layer.
    const layer = state.world.desirability.slice();
    expect(run(state, { type: 'setFunding', department: 'police', level: 0 }).ctx.changes.dirty.tiles.overlays.size).toBe(0);
    expect(state.world.desirability).toEqual(layer);
  });
});

describe('funding of buildings (P3-02)', () => {
  /** Two police stations, a school, a park and a coal plant. */
  function town(): { state: GameState; a: Building; b: Building; school: Building; park: Building; coal: Building } {
    const state = blankGame();
    const a = stampPlaceable(state, 'police_station', 2, 10);
    const b = stampPlaceable(state, 'police_station', 6, 10);
    const school = stampPlaceable(state, 'primary_school', 10, 10);
    const park = stampPlaceable(state, 'park', 14, 10);
    const coal = stampPlaceable(state, 'coal_plant', 20, 10);
    return { state, a, b, school, park, coal };
  }

  it('expense at 0 / 50 / 100 / 120 % follows one formula: round(upkeep · f / 100), fleet at its own funding', () => {
    const { state } = town();
    const police = placeableSpec('police_station').upkeep;
    const school = placeableSpec('primary_school');
    const fleet = school.upkeep * school.fleetShare;
    for (const f of [0, 50, 100, 120]) {
      run(state, { type: 'setFunding', department: 'police', level: f });
      run(state, { type: 'setFunding', department: 'education', level: f });
      const e = operatingExpenses(state);
      expect(e.police, `police ${f}`).toBe(Math.round((2 * police * f) / 100));
      expect(e.education, `education ${f}`).toBe(Math.round((school.upkeep * f) / 100));
    }
    // Staff at 100 %, buses at 50 %: only the fleet part halves.
    const id = state.buildings.find((b) => b.kind === 'primary_school')!.id;
    run(state, { type: 'setFunding', department: 'education', level: 100 });
    expect(run(state, { type: 'setBuildingFunding', id, fleetFunding: 50 }).result.ok).toBe(true);
    expect(operatingExpenses(state).education).toBe(Math.round(school.upkeep - fleet / 2));
  });

  it('setFunding sets the department and every one of its buildings; parks stop at 100 %', () => {
    const { state, a, b, school, park, coal } = town();
    a.funding = 40;
    expect(run(state, { type: 'setFunding', department: 'police', level: 120 }).result.ok).toBe(true);
    expect([a.funding, b.funding, state.economy.funding.police]).toEqual([120, 120, 120]);
    expect(run(state, { type: 'setFunding', department: 'education', level: 85 }).result.ok).toBe(true);
    expect([school.funding, school.fleetFunding]).toEqual([85, 85]);
    expect(run(state, { type: 'setFunding', department: 'parks', level: 105 }).result).toMatchObject({ ok: false, issues: [{ code: 'invalid_value' }] });
    expect(run(state, { type: 'setFunding', department: 'parks', level: 100 }).result.ok).toBe(true);
    expect([park.funding, coal.funding]).toEqual([100, 100]); // no funding of their own
    // The same level again still resets a building's own funding.
    run(state, { type: 'setBuildingFunding', id: b.id, funding: 60 });
    run(state, { type: 'setFunding', department: 'police', level: 120 });
    expect(b.funding).toBe(120);
  });

  it('setBuildingFunding: 0–120 in steps of 5, only kinds with their own funding, a fleet only at schools and health', () => {
    const { state, a, school, park, coal } = town();
    const reject = (cmd: Command, code: string): void => {
      const before = structuredClone(state.buildings);
      expect(run(state, cmd).result, JSON.stringify(cmd)).toMatchObject({ ok: false, cost: 0, issues: [{ code }] });
      expect(state.buildings).toEqual(before);
    };
    reject({ type: 'setBuildingFunding', id: 999, funding: 50 }, 'unknown_building');
    reject({ type: 'setBuildingFunding', id: a.id }, 'invalid_value');
    reject({ type: 'setBuildingFunding', id: a.id, funding: 125 }, 'invalid_value');
    reject({ type: 'setBuildingFunding', id: a.id, funding: 52 }, 'invalid_value');
    reject({ type: 'setBuildingFunding', id: a.id, fleetFunding: 50 }, 'no_own_funding');
    reject({ type: 'setBuildingFunding', id: park.id, funding: 50 }, 'no_own_funding');
    reject({ type: 'setBuildingFunding', id: school.id, funding: 50, fleetFunding: 130 }, 'invalid_value');
    expect(run(state, { type: 'setBuildingFunding', id: school.id, funding: 110, fleetFunding: 0 }).result).toEqual({ ok: true, cost: 0, affected: [], issues: [] });
    expect([school.funding, school.fleetFunding]).toEqual([110, 0]);
    expect(run(state, { type: 'setBuildingFunding', id: coal.id, funding: 60 }).result.ok).toBe(true);
    expect(coal.funding).toBe(60);
    // Free: allowed in debt, like setFunding.
    state.economy.funds = -500;
    state.economy.ledger = openLedger(-500);
    expect(run(state, { type: 'setBuildingFunding', id: a.id, funding: 0 }).result.ok).toBe(true);
    expect(state.economy.funds).toBe(-500);
  });

  it('a building\'s own funding overrides the department until the next setFunding', () => {
    const { state, a, b } = town();
    run(state, { type: 'setFunding', department: 'police', level: 50 });
    run(state, { type: 'setBuildingFunding', id: a.id, funding: 110 });
    expect([a.funding, b.funding, state.economy.funding.police]).toEqual([110, 50, 50]);
    expect(departmentEffect(state, 'police').level).toBe(80); // the budget shows the mean
    run(state, { type: 'setFunding', department: 'police', level: 75 });
    expect([a.funding, b.funding]).toEqual([75, 75]);
  });

  it('the preview of one building is what the command gives: upkeep and curves', () => {
    const { state, school } = town();
    const cmd: Command = { type: 'setBuildingFunding', id: school.id, funding: 120, fleetFunding: 60 };
    const preview = buildingFundingEffect(state, cmd as CommandOf<'setBuildingFunding'>);
    expect(preview).toMatchObject({ id: school.id, funding: 120, fleetFunding: 60, staff: fundingEffect('primary_school', 120), fleet: 0.6, strike: 1 });
    const before = operatingExpenses(state).education;
    run(state, cmd);
    expect('upkeep' in preview && preview.upkeep).toBe(operatingExpenses(state).education);
    expect(before).toBe(placeableSpec('primary_school').upkeep);
    expect(buildingFundingEffect(state, { type: 'setBuildingFunding', id: 999, funding: 5 })).toMatchObject({ ok: false, issues: [{ code: 'unknown_building' }] });
  });
});

describe('power and water departments (P4-00, DECISIONS P4-D07, AP-37)', () => {
  /** A coal plant and a pump by the highway, a row of houses (proto-3 rules: power and water along roads until P4-01, P4-02). */
  function utilityTown(): GameState {
    const state = blankGame({ funds: 100_000 });
    stampPlaceable(state, 'coal_plant', 26, HIGHWAY_ROW - 4);
    stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
    for (let x = 2; x < 10; x++) stampBuilding(state, { kind: 'R', x, y: HIGHWAY_ROW + 1, stage: 2 });
    recomputeUtilities(state);
    return state;
  }

  it('a new city funds both at 100 %; water at 50 % halves the pump and its upkeep at once; above 100 % it gives no more', () => {
    const state = utilityTown();
    expect([state.economy.funding.power, state.economy.funding.water]).toEqual([100, 100]);
    expect(state.stats.waterSupply).toBe(20_000);
    const full = operatingExpenses(state).water;
    expect(full).toBe(placeableSpec('water_pump').upkeep);
    expect(run(state, { type: 'setFunding', department: 'water', level: 50 }).result.ok).toBe(true);
    expect(state.stats.waterSupply).toBe(10_000); // the networks are recomputed by the command (AP-37: linear below 100 %)
    expect(operatingExpenses(state).water).toBe(full / 2);
    expect(departmentEffect(state, 'water')).toMatchObject({ level: 50, buildings: 1, working: 1, capacity: 10_000 });
    expect(run(state, { type: 'setFunding', department: 'water', level: 120 }).result.ok).toBe(true);
    expect(state.stats.waterSupply).toBe(20_000); // the `output` curve: nothing above 100 %
    expect(operatingExpenses(state).water).toBe(Math.round(full * 1.2));
    expect(run(state, { type: 'setFunding', department: 'water', level: 0 }).result.ok).toBe(true);
    expect(state.stats.waterSupply).toBe(0);
  });

  it('the power slider sets every plant, which keeps a funding of its own until the next move (P3-D14)', () => {
    const state = utilityTown();
    const plant = state.buildings.find((b) => b.kind === 'coal_plant')!;
    expect(run(state, { type: 'setFunding', department: 'power', level: 50 }).result.ok).toBe(true);
    expect(plant.funding).toBe(50);
    expect(state.stats.powerSupply).toBe(3_000); // the proto-3 `output` curve (AP-17)
    expect(run(state, { type: 'setBuildingFunding', id: plant.id, funding: 80 }).result.ok).toBe(true);
    expect(state.stats.powerSupply).toBe(4_800);
    expect(departmentEffect(state, 'power')).toMatchObject({ level: 80, buildings: 1, working: 1, capacity: 4_800 });
    // A new plant starts at the level of the department (DECISIONS P4-D13), not at 100 %.
    expect(run(state, { type: 'placeBuilding', kind: 'wind_turbine', x: 20, y: HIGHWAY_ROW - 1 }).result.ok).toBe(true);
    expect(state.buildings.find((b) => b.kind === 'wind_turbine')!.funding).toBe(50);
    // Water buildings have no funding of their own (SC4: department only, BALANCE §5).
    const pump = state.buildings.find((b) => b.kind === 'water_pump')!;
    expect(run(state, { type: 'setBuildingFunding', id: pump.id, funding: 80 }).result).toMatchObject({ ok: false, issues: [{ code: 'no_own_funding' }] });
  });
});

describe('takeLoan { amount } (P3-03, GAME_DESIGN proto-3 §4)', () => {
  it('pays the amount out at once as a loan draw; the record carries the SC4 term, rate and annuity', () => {
    const state = blankGame();
    const funds = state.economy.funds;
    const { result } = run(state, { type: 'takeLoan', amount: 10_000 });
    expect(result).toEqual({ ok: true, cost: 0, affected: [], issues: [] });
    expect(state.economy.funds).toBe(funds + LOAN.principal);
    expect(state.economy.ledger.loanDraws).toBe(LOAN.principal);
    expect(state.economy.ledger.capitalOutflows).toBe(0);
    expect(state.economy.loans).toEqual([
      { principal: 10_000, outstanding: 10_000, termMonths: 120, annualRateBp: 850, payment: 123, monthsPaid: 0, takenTick: 0 },
    ]);
  });

  it('up to 10 loans at once, each its own amount; the 11th and a bad amount are refused and change nothing', () => {
    const state = blankGame();
    for (const amount of [5_000, 10_000, 200_000]) expect(run(state, { type: 'takeLoan', amount }).result.ok, String(amount)).toBe(true);
    for (const amount of [0, 2_500, 12_000, 205_000, 1e9]) {
      expect(run(state, { type: 'takeLoan', amount }).result, String(amount)).toMatchObject({ ok: false, cost: 0, issues: [{ code: 'loan_amount' }] });
    }
    for (let k = 3; k < 10; k++) expect(run(state, { type: 'takeLoan', amount: 200_000 }).result.ok).toBe(true);
    expect(state.economy.loans).toHaveLength(10);
    expect(state.economy.loans.reduce((s, l) => s + l.outstanding, 0)).toBe(5_000 + 10_000 + 8 * 200_000);
    const snapshot = structuredClone(state.economy);
    expect(run(state, { type: 'takeLoan', amount: 5_000 }).result).toMatchObject({ ok: false, cost: 0, issues: [{ code: 'loan_limit' }] });
    expect(state.economy).toEqual(snapshot);
    expect(financeIssue(state)).toBeNull();
  });

  it('more than 2 000 000 owed is refused (debt_limit), checked before the count would be', () => {
    const state = blankGame();
    for (let k = 0; k < 10; k++) run(state, { type: 'takeLoan', amount: 200_000 });
    expect(state.economy.loans.reduce((s, l) => s + l.outstanding, 0)).toBe(BALANCE.loans.maxDebt);
    // Ten full loans are exactly the cap: drop one record and the debt still holds the next loan back
    // only when it would pass 2 000 000 (here it does not: room for one more 200 000).
    state.economy.loans.pop();
    expect(validateCommand(state, { type: 'takeLoan', amount: 200_000 }).ok).toBe(true);
    // A heavier record (a larger loan of an older build) would leave less room.
    state.economy.loans[0] = { ...state.economy.loans[0]!, principal: 400_000, outstanding: 400_000, payment: 4_959 };
    expect(validateCommand(state, { type: 'takeLoan', amount: 5_000 })).toMatchObject({ ok: false, issues: [{ code: 'debt_limit' }] });
  });

  it('negative funds do not block a loan', () => {
    const state = inDebt(-3_000);
    expect(run(state, { type: 'takeLoan', amount: 10_000 }).result.ok).toBe(true);
    expect(state.economy.funds).toBe(-3_000 + LOAN.principal);
    expect(financeIssue(state)).toBeNull();
  });

  it('the draw is not income: the month shows it in the cash flow, the operating result does not', () => {
    const state = taxedTown();
    const report = closeMonth(state, [{ type: 'takeLoan', amount: 10_000 }]);
    // Month 1 of 10 000: interest round(10 000 · 850 / 120 000) = 71, principal 123 − 71 = 52.
    expect(report.cashflow).toMatchObject({ loanDraws: LOAN.principal, principalPaid: 52 });
    expect(report.population).toBeGreaterThan(0);
    expect(report.cashflow!.taxes).toBe(report.income.R);
    expect(report.expenses.loanInterest).toBe(71); // the month of the draw pays interest already
    expect(report.operatingNet).toBe(report.income.R - 71);
    expect(report.cashflow!.closingFunds - report.cashflow!.openingFunds).toBe(LOAN.principal + report.operatingNet - 52);
  });

  it('120 closes repay it to 0: principal adds up to the loan, the last payment takes the rest, payments go through in debt', () => {
    const state = inDebt(-2_000);
    run(state, { type: 'takeLoan', amount: 10_000 });
    state.economy.funds = -20_000; // deep in debt from now on (the ledger follows)
    state.economy.ledger = openLedger(-20_000);
    const reports: MonthReport[] = [];
    for (let m = 0; m < 120; m++) reports.push(closeMonth(state));
    expect(state.economy.loans).toEqual([]);
    const principal = reports.map((r) => r.cashflow!.principalPaid);
    const interest = reports.map((r) => r.expenses.loanInterest);
    expect(principal.reduce((a, b) => a + b, 0)).toBe(LOAN.principal);
    for (let m = 0; m < 119; m++) expect(principal[m]! + interest[m]!, `month ${m + 1}`).toBe(123);
    expect(principal[119]! + interest[119]!).toBeGreaterThan(123); // the floored payment leaves a little for the last
    expect(reports.every((r) => r.funds < 0)).toBe(true);
    for (const r of reports) expect(monthReportIssue(r)).toBeNull();
  });
});

describe('the ledger of the open month (P2-03)', () => {
  it('a mixed sequence of building, demolition, taxes and a loan closes at the funds every step', () => {
    const state = taxedTown();
    const opening = state.economy.funds;
    const check = (): void => {
      expect(ledgerIssue(state.economy.ledger, state.economy.funds)).toBeNull();
      expect(ledgerClosing(state.economy.ledger)).toBe(state.economy.funds);
    };
    const steps: Command[] = [
      { type: 'buildRoad', path: [5, 6, 7, 8].map((y) => ({ x: 9, y })) },
      { type: 'zone', rect: { x: 10, y: 6, w: 2, h: 2 }, zone: 'R', density: 'medium' },
      { type: 'placeBuilding', kind: 'park', x: 12, y: HIGHWAY_ROW + 2 },
      { type: 'placeBuilding', kind: 'coal_plant', x: 14, y: HIGHWAY_ROW + 2 },
      { type: 'setTaxRate', zone: 'R', rate: 10 },
      { type: 'takeLoan', amount: 10_000 },
      { type: 'bulldoze', rect: { x: 14, y: HIGHWAY_ROW + 2, w: 1, h: 1 } },
    ];
    let capital = 0;
    for (const cmd of steps) {
      const { result, spent } = run(state, cmd);
      expect(result.ok, cmd.type).toBe(true);
      capital += spent > 0 ? spent : 0;
      check();
    }
    expect(state.economy.ledger.capitalOutflows).toBe(capital);
    expect(capital).toBe(opening + LOAN.principal - state.economy.funds);
    // A rejected command and previews post nothing.
    const ledger = structuredClone(state.economy.ledger);
    expect(run(state, { type: 'takeLoan', amount: 12_345 }).result.ok).toBe(false);
    expect(run(state, { type: 'placeBuilding', kind: 'park', x: 12, y: HIGHWAY_ROW + 2 }).result.ok).toBe(false);
    validateCommand(state, { type: 'buildRoad', path: [{ x: 20, y: 20 }] });
    expect(state.economy.ledger).toEqual(ledger);

    const report = closeMonth(state);
    expect(monthReportIssue(report)).toBeNull();
    expect(report.cashflow).toMatchObject({ openingFunds: opening, loanDraws: LOAN.principal, capitalOutflows: capital });
    expect(report.cashflow!.closingFunds).toBe(state.economy.funds);
    expect(report.cashflow!.operatingExpenses).toBe(report.cashflow!.taxes - report.operatingNet);
    // A new month opens at the closing funds, with no movement yet.
    expect(state.economy.ledger).toEqual(openLedger(state.economy.funds));
    check();
  });

  it('keeps 120 closed months; the open month stays in the ledger, apart from the history', () => {
    const state = blankGame();
    run(state, { type: 'buildRoad', path: [{ x: 9, y: HIGHWAY_ROW + 1 }] });
    const keep = BALANCE.finance.historyMonths;
    expect(keep).toBe(120);
    for (let m = 0; m < keep + 3; m++) closeMonth(state);
    expect(state.economy.history).toHaveLength(keep);
    expect(state.economy.history[0]!.monthStartTick).toBe(3 * BALANCE.time.daysPerMonth);
    run(state, { type: 'buildRoad', path: [{ x: 10, y: HIGHWAY_ROW + 1 }] });
    expect(state.economy.ledger.capitalOutflows).toBe(BALANCE.money.road.cost);
    expect(state.economy.history.every((r) => r.cashflow!.capitalOutflows === 0)).toBe(true);
    expect(financeIssue(state)).toBeNull();
  });

  it('a deficit is an operating one: a loan draw does not hide it', () => {
    const state = blankGame();
    stampPlaceable(state, 'primary_school', 10, 20); // upkeep, no taxes
    const report = closeMonth(state, [{ type: 'takeLoan', amount: 10_000 }]);
    expect(report.operatingNet).toBeLessThan(0);
    expect(report.cashflow!.closingFunds).toBeGreaterThan(report.cashflow!.openingFunds);
    expect(state.economy.deficitStreak).toBe(1);
  });
});
