import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { EXPENSE_LINES, placeableSpec } from '../core/config/civic.ts';
import { allocationIssue, monthReportIssue, openLedger } from '../core/contracts.ts';
import { hashState } from '../core/hash.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlant } from '../core/rules/test-helpers.ts';
import { forecast } from '../core/sim/forecast.ts';
import { loanSchedule, newLoan, operatingExpenses } from '../core/sim/finance.ts';
import { parkEffectsAt } from '../core/sim/parks.ts';
import { allocateServices, fireCoverage, policeCoverage, policeShare } from '../core/sim/services.ts';
import { allocationGrade } from '../core/sim/service-allocation.ts';
import { wasteCapacities } from '../core/sim/waste.ts';
import type { GameState } from '../core/state.ts';
import { DEPARTMENTS, SERVICE_KINDS, ZoneType, type PlaceableKind } from '../core/types.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { GameSession } from './session.ts';
import { UiBridge, type UiSnapshot } from './ui-bridge.ts';
import { LOAN_OFFER, loanOfferView } from './ui-management.ts';

const ROW = HIGHWAY_ROW + 1;
const DAYS = BALANCE.time.daysPerMonth;

function setFunds(state: GameState, funds: number): void {
  state.economy.funds = funds;
  state.economy.ledger = openLedger(funds);
}

function civic(state: GameState, kind: PlaceableKind, x: number, y: number, extra: { state?: 'construction'; readyAt?: number } = {}): void {
  const { w, h } = placeableSpec(kind);
  stampBuilding(state, { kind, x, y, w, h, ...extra });
}

/**
 * A 32×32 town by the highway with something in every department: police (one cut off from the
 * roads), a fire station still being built, a primary school, a clinic, a park and a plaza among houses,
 * a recycling center, a waste-to-energy plant and a landfill strip. Power and water reach everything by
 * the road. Below the highway: police 0..2, fire 4, school 6..7, clinic 8..9; above it: recycling
 * 0..2 × 2..3, the waste plant 3..6 × 0..3, the coal plant 26..29 × 0..3 and the pump at (30, 3).
 */
function town(funds = 50_000): GameState {
  const state = blankGame();
  setFunds(state, funds);
  stampPlant(state);
  civic(state, 'water_pump', 30, HIGHWAY_ROW - 1);
  civic(state, 'police_station', 0, ROW);
  civic(state, 'police_station', 2, 24);
  civic(state, 'fire_station', 4, ROW, { state: 'construction', readyAt: 400 });
  civic(state, 'primary_school', 6, ROW);
  civic(state, 'clinic', 8, ROW);
  civic(state, 'park', 12, ROW + 1);
  civic(state, 'plaza', 16, ROW + 1);
  civic(state, 'recycling_center', 0, HIGHWAY_ROW - 2);
  civic(state, 'waste_to_energy', 3, HIGHWAY_ROW - 4);
  for (let x = 10; x < 22; x++) {
    for (const y of [ROW, ROW + 3]) {
      if (state.world.building[y * state.world.width + x]) continue;
      state.world.zone[y * state.world.width + x] = x % 3 === 0 ? ZoneType.C : ZoneType.R;
      stampBuilding(state, { kind: x % 3 === 0 ? 'C' : 'R', x, y, level: 2 });
    }
  }
  for (let x = 22; x < 26; x++) {
    state.world.zone[(ROW + 1) * state.world.width + x] = ZoneType.Landfill;
  }
  recomputeUtilities(state);
  return state;
}

function setup(state: GameState = town()) {
  const session = new GameSession(state, { speed: 0 });
  const bridge = new UiBridge(session);
  const published: UiSnapshot[] = [];
  bridge.subscribe((s) => published.push(s));
  return { session, bridge, published };
}

/** Fresh snapshot with both windows' data, as the open windows and `__city.getSnapshot()` see it. */
function watched(bridge: UiBridge): UiSnapshot {
  const offs = [bridge.watch('budget'), bridge.watch('services')];
  const s = bridge.snapshot;
  for (const off of offs) off();
  return s;
}

describe('window data only while a window is open', () => {
  it('the budget and services parts are null until watched, published at once, dropped after closing', () => {
    const { bridge, published } = setup();
    expect(bridge.snapshot.budget).toBeNull();
    expect(bridge.snapshot.services).toBeNull();
    const count = published.length;
    const off = bridge.watch('budget');
    expect(published).toHaveLength(count + 1);
    expect(bridge.snapshot.budget).not.toBeNull();
    expect(bridge.snapshot.services).toBeNull();
    off();
    off(); // twice is harmless
    bridge.refresh();
    expect(bridge.snapshot.budget).toBeNull();
  });

  it('a funding change made elsewhere (the debug console) is noticed by the next update', () => {
    const { session, bridge, published } = setup();
    const count = published.length;
    session.dispatch({ type: 'setFunding', department: 'police', level: 40 }); // paused: applied, no world change
    expect(published).toHaveLength(count);
    expect(bridge.update(1000)).toBe(true);
    expect(bridge.snapshot.funding.police).toBe(40);
    expect(bridge.update(2000)).toBe(false);
  });

  it('opening a window charges nothing and changes nothing (the forecast and previews included)', () => {
    const { session, bridge } = setup();
    const before = hashState(session.state);
    const funds = session.state.economy.funds;
    watched(bridge);
    for (const d of DEPARTMENTS) for (const level of [0, 50, 100]) bridge.fundingPreview(d, level);
    expect(hashState(session.state)).toBe(before);
    expect(session.state.economy.funds).toBe(funds);
    expect(session.state.economy.ledger).toEqual(openLedger(funds));
    expect(session.state.economy.loans).toEqual([]);
  });
});

describe('budget window: the numbers are the core numbers', () => {
  it('the open month is the close`s own budget and the first forecast month; departments are its lines', () => {
    const { session, bridge } = setup();
    const { budget, funds } = watched(bridge);
    const b = budget!;
    const f = forecast(session.state);
    expect(b.forecast).toEqual(f);
    expect(b.openMonth.expenses).toEqual(operatingExpenses(session.state));
    expect(b.openMonth.expensesTotal).toBe(f.months[0]!.operatingExpenses);
    expect(b.openMonth.taxesTotal).toBe(f.months[0]!.taxes);
    expect(b.openMonth.closingFunds).toBe(f.months[0]!.closingFunds);
    expect(b.openMonth).toMatchObject({ openingFunds: funds, loanDraws: 0, capitalOutflows: 0, principal: 0, monthStartTick: 0 });
    expect(b.departments.map((d) => d.department)).toEqual([...DEPARTMENTS]);
    for (const d of b.departments) expect(d.upkeep, d.department).toBe(b.openMonth.expenses[d.department]);
    // Police works without a road (P3-05): both stations, their strength added up.
    const police = 2 * placeableSpec('police_station').strength;
    expect(b.departments.find((d) => d.department === 'police')).toMatchObject({ buildings: 2, working: 2, capacity: police, capacityAtFull: police });
    expect(b.departments.find((d) => d.department === 'fire')).toMatchObject({ buildings: 1, working: 0, capacity: 0 });
  });

  it('0/50/100% funding: the preview is the capacity and upkeep after apply and the expense at the close', () => {
    for (const level of [0, 50, 100]) {
      const { session, bridge } = setup();
      bridge.setFunding('police', 100 - level || 5); // start somewhere else
      const previews = DEPARTMENTS.map((d) => bridge.fundingPreview(d, level));
      for (const d of DEPARTMENTS) expect(bridge.setFunding(d, level).ok).toBe(true);
      const s = watched(bridge);
      expect(s.funding).toEqual(Object.fromEntries(DEPARTMENTS.map((d) => [d, level])));
      for (const p of previews) {
        const view = s.budget!.departments.find((d) => d.department === p.department)!;
        expect(view, `${p.department} at ${level}%`).toMatchObject(p);
        const service = s.services!.services.find((x) => x.service === p.department);
        if (service) expect(service.capacity).toBe(p.capacity);
      }
      const waste = s.services!.waste.capacities;
      expect(waste.recycling + waste.incineration + waste.intake).toBe(previews[5]!.capacity);
      expect(s.services!.services.find((x) => x.service === 'education')!.capacity).toBe(level === 0 ? 0 : (placeableSpec('primary_school').places * level) / 100);
      session.step(DAYS);
      const report = session.state.economy.lastMonth!;
      for (const p of previews) expect(report.expenses[p.department], `${p.department} paid at ${level}%`).toBe(p.upkeep);
    }
  });

  it('closed months never change: funding, taxes and a loan only move the open month and later ones', () => {
    const { session, bridge } = setup();
    session.step(DAYS);
    const first = structuredClone(bridge.snapshot.history);
    expect(first).toHaveLength(1);
    bridge.setFunding('health', 0);
    bridge.setTaxRate('R', 15);
    bridge.takeLoan(10_000);
    expect(bridge.snapshot.history).toEqual(first);
    expect(watched(bridge).budget!.openMonth.loanDraws).toBe(10_000);
    session.step(DAYS);
    expect(bridge.snapshot.history[0]).toEqual(first[0]);
    expect(bridge.snapshot.history).toHaveLength(2);
    for (const m of bridge.snapshot.history) expect(monthReportIssue(m)).toBeNull();
  });
});

describe('budget window: loans (GAME_DESIGN proto-3 §4)', () => {
  it('shows amount, schedule and total price before the command; a draw is not tax income; up to 10 loans', () => {
    const { session, bridge } = setup();
    const before = watched(bridge).budget!;
    const plan = loanSchedule(newLoan(0, LOAN_OFFER));
    expect(before.loan).toMatchObject({ loans: [], debt: 0, available: true, reason: null, largest: 200_000, monthStartTick: 0 });
    expect(before.loan.schedule.rows).toEqual([]);
    expect(before.loan.offer).toMatchObject({
      principal: 10_000,
      termMonths: BALANCE.loans.termMonths,
      annualRateBp: BALANCE.loans.annualRateBp,
      payment: 123,
      totalInterest: plan.totalInterest,
      totalPrincipal: 10_000,
      totalPaid: plan.totalPaid,
    });
    expect(before.loan.offer.rows).toHaveLength(120);
    expect(before.loan.offer.rows[0]).toMatchObject({ month: 1, interest: 71, principal: 52, payment: 123, monthStartTick: 0 });
    expect(before.loan.offer.rows.at(-1)!.monthStartTick).toBe(119 * DAYS);
    expect(loanOfferView(200_000, 0)).toMatchObject({ principal: 200_000, payment: 2_479 });

    expect(bridge.takeLoan(10_000).ok).toBe(true);
    const after = watched(bridge).budget!;
    expect(session.state.economy.funds).toBe(50_000 + 10_000);
    expect(after.openMonth.loanDraws).toBe(10_000);
    expect(after.openMonth.taxesTotal).toBe(before.openMonth.taxesTotal); // not income
    expect(after.openMonth.operatingNet).toBe(before.openMonth.operatingNet - 71); // only the interest
    expect(after.openMonth.principal).toBe(52);
    expect(after.loan).toMatchObject({ available: true, reason: null, debt: 10_000, next: { interest: 71, principal: 52 } });
    expect(after.loan.loans).toHaveLength(1);
    expect(after.loan.loans[0]).toMatchObject({ outstanding: 10_000, monthsPaid: 0, monthsLeft: 120, payment: 123, next: { interest: 71, principal: 52 } });
    expect(after.loan.schedule.totalPaid).toBe(plan.totalPaid);
    expect(after.loan.schedule.rows[0]).toMatchObject({ interest: 71, principal: 52, payment: 123 });

    // A second loan of another amount: the schedule sums both; the forecast reads the same rows.
    expect(bridge.takeLoan(50_000).ok).toBe(true);
    const two = watched(bridge).budget!;
    expect(two.loan.loans.map((l) => l.principal)).toEqual([10_000, 50_000]);
    expect(two.loan.debt).toBe(60_000);
    expect(two.loan.schedule.rows[0]!.payment).toBe(123 + newLoan(0, 50_000).payment);
    expect(two.forecast.months.map((m) => [m.interest, m.principal])).toEqual(two.loan.schedule.rows.slice(0, 12).map((r) => [r.interest, r.principal]));
    // A bad amount is refused and changes nothing.
    const funds = session.state.economy.funds;
    expect(bridge.takeLoan(7_500).issues[0]!.code).toBe('loan_amount');
    expect(session.state.economy.funds).toBe(funds);

    // The close: interest is an operating expense, principal a separate outflow, the draws a separate inflow.
    session.step(DAYS);
    const month = session.state.economy.lastMonth!;
    const due = two.loan.next;
    expect(month.expenses.loanInterest).toBe(due.interest);
    expect(month.cashflow).toMatchObject({ loanDraws: 60_000, principalPaid: due.principal });
    expect(month.operatingNet).toBe(month.income.R + month.income.C + month.income.I - EXPENSE_LINES.reduce((n, l) => n + month.expenses[l], 0));
    expect(bridge.snapshot.monthNet).toBe(month.operatingNet);
    expect(bridge.snapshot.fundsChange).toBe(month.cashflow!.closingFunds - month.cashflow!.openingFunds);
    const next = watched(bridge).budget!.loan;
    expect(next.loans[0]).toMatchObject({ monthsPaid: 1, monthsLeft: 119, outstanding: 10_000 - 52 });
    expect(next.schedule.rows[0]).toMatchObject({ month: 1, monthStartTick: DAYS });

    // Up to ten: then the offer says why it is not available.
    for (let k = 2; k < 10; k++) expect(bridge.takeLoan(5_000).ok).toBe(true);
    const full = watched(bridge).budget!.loan;
    expect(full).toMatchObject({ available: false, reason: 'loan_limit', largest: 0 });
    expect(bridge.takeLoan(5_000).issues[0]!.code).toBe('loan_limit');
  });

  it('with negative funds taxes and funding still change, and the first loan is still available', () => {
    const { session, bridge } = setup(town(-3_000));
    expect(bridge.setTaxRate('C', 12).ok).toBe(true);
    expect(bridge.setFunding('waste', 25).ok).toBe(true);
    expect(session.state.economy.taxRates.C).toBe(12);
    expect(session.state.economy.funding.waste).toBe(25);
    const b = watched(bridge).budget!;
    expect(b.loan.available).toBe(true);
    expect(b.forecast.firstNegative).toBe(0);
    expect(bridge.takeLoan(10_000).ok).toBe(true);
    expect(session.state.economy.funds).toBe(7_000);
  });

  it('the forecast follows taxes, funding, building and the loan', () => {
    const { session, bridge } = setup();
    const at = () => watched(bridge).budget!.forecast.months;
    const base = at();
    bridge.setTaxRate('R', 14);
    expect(at()[0]!.taxes).toBeGreaterThan(base[0]!.taxes);
    bridge.setFunding('health', 0);
    expect(at()[0]!.operatingExpenses).toBeLessThan(base[0]!.operatingExpenses);
    const beforeBuild = at();
    expect(bridge.dispatch({ type: 'placeBuilding', kind: 'park', x: 26, y: ROW + 2 }).ok).toBe(true);
    const built = at();
    expect(built[0]!.operatingExpenses).toBe(beforeBuild[0]!.operatingExpenses + Math.round(placeableSpec('park').upkeep * 1)); // parks at 100%
    expect(built[0]!.closingFunds).toBe(beforeBuild[0]!.closingFunds - placeableSpec('park').cost - placeableSpec('park').upkeep);
    bridge.takeLoan(10_000);
    const loaned = at();
    expect(loaned[0]!.interest).toBe(71);
    expect(loaned[0]!.principal).toBe(52);
    expect(loaned[0]!.closingFunds).toBe(built[0]!.closingFunds + 10_000 - 123);
    expect(session.state.economy.loans).toHaveLength(1);
  });
});

describe('services window', () => {
  it('per service: demand, served, capacity, load and unserved demand by reason, from the allocation', () => {
    const { session, bridge } = setup();
    const s = watched(bridge).services!;
    const all = allocateServices(session.state);
    for (const v of s.services) {
      if (v.service === 'police' || v.service === 'fire') continue; // fields, no places (P3-05, P3-06): below
      const a = all[v.service];
      expect(allocationIssue(a)).toBeNull();
      expect(v).toMatchObject({ demand: a.demand, served: a.served, facilities: a.facilities.length, funding: 100 });
      expect(v.capacity).toBe(a.facilities.reduce((n, f) => n + f.effective, 0));
      expect(v.load).toBe(v.capacity > 0 ? a.served / v.capacity : null);
      const unserved = Object.values(v.unserved).reduce((n, x) => n + x, 0);
      expect(unserved).toBe(a.demand - a.served);
      expect(Object.values(v.statuses).reduce((n, x) => n + x, 0)).toBe(v.facilities);
      // The places grade of the department (P3-07): what a strike reads.
      expect(v.grade).toBe(v.statuses.working > 0 ? allocationGrade(a).grade : null);
    }
    expect(s.services.map((v) => v.service)).toEqual([...SERVICE_KINDS]);
    expect(s.services.slice(0, 2).map((v) => v.grade)).toEqual([null, null]);
    // Police: strength instead of places — residents with full police of all, the rest weak or without.
    const c = policeCoverage(session.state);
    expect(s.services[0]).toMatchObject({ statuses: { working: 2 }, nominal: 400, capacity: 400, demand: c.residents, served: c.protected, load: null });
    expect(s.services[0]!.coverage).toBe(policeShare(c));
    expect(s.services[0]!.unserved).toMatchObject({ out_of_range: c.residents - c.reached, over_capacity: c.reached - c.protected, not_working: 0, no_road: 0 });
    expect(c.residents).toBeGreaterThan(0);
    // Fire (P3-06): a field too — only a site, which gives nothing: no building in fire cover, all out of reach.
    const f = fireCoverage(session.state);
    expect(s.services[1]).toMatchObject({ statuses: { construction: 1, working: 0 }, load: null, served: 0, demand: f.buildings, capacity: 0 });
    expect(s.services[1]!.unserved).toMatchObject({ out_of_range: f.buildings, over_capacity: 0, not_working: 0, no_road: 0 });
    expect(f.buildings).toBeGreaterThan(0);

    bridge.setFunding('education', 0);
    const off = watched(bridge).services!.services[2]!;
    expect(off).toMatchObject({ capacity: 0, served: 0, grade: null, statuses: { unfunded: 1, working: 0 } });
    expect(off.unserved.not_working).toBeGreaterThan(0); // the houses by the road; the far row has `no_road`
    expect(off.unserved.not_working + off.unserved.no_road).toBe(off.demand);
    expect(off.unserved.no_road).toBe(s.services[2]!.unserved.no_road);
  });

  it('waste: capacities, generation and street waste now; the last month report once a month closed', () => {
    const { session, bridge } = setup();
    const w = watched(bridge).services!.waste;
    expect(w.capacities).toEqual(wasteCapacities(session.state));
    expect(w.recycling).toMatchObject({ buildings: 1, statuses: { working: 1 } });
    expect(w.wasteToEnergy).toMatchObject({ buildings: 1, statuses: { working: 1 } });
    expect(w.capacities.landfillTiles).toBe(4);
    expect(w.generation).toBeGreaterThan(0);
    expect(w.lastMonth).toBeNull();
    session.step(DAYS);
    const after = watched(bridge).services!.waste;
    expect(after.lastMonth).not.toBeNull();
    expect(after.lastMonth).toEqual(bridge.lastWasteReport);
    expect(after.street).toBe(after.lastMonth!.street);
    expect(after.unreachable).toBe(after.lastMonth!.unreachable);
    session.replaceState(town());
    expect(watched(bridge).services!.waste.lastMonth).toBeNull();
  });

  it('parks: the lift of R and C tiles is the inspector`s park effect for the zone (Res on R, Com on C)', () => {
    const { session, bridge } = setup();
    const p = watched(bridge).services!.parks;
    const { world } = session.state;
    let tiles = 0;
    let sum = 0;
    let max = 0;
    for (let y = 0; y < world.height; y++) {
      for (let x = 0; x < world.width; x++) {
        const z = world.zone[y * world.width + x];
        if (z !== ZoneType.R && z !== ZoneType.C) continue;
        const lift = parkEffectsAt(session.state, x, y).value[z === ZoneType.R ? 'R' : 'C'];
        if (lift <= 0) continue;
        tiles += 1;
        sum += lift;
        max = Math.max(max, lift);
      }
    }
    expect(tiles).toBeGreaterThan(0);
    expect(p).toMatchObject({ parks: 1, plazas: 1, buildings: 2, statuses: { working: 2 }, tiles, max, cap: { R: 24, C: 20 }, funding: 100, neglected: false });
    expect(p.mean).toBeCloseTo(sum / tiles, 10);
    bridge.setFunding('parks', 0);
    expect(watched(bridge).services!.parks).toMatchObject({ tiles: 0, statuses: { unfunded: 2, working: 0 } });
  });
});
