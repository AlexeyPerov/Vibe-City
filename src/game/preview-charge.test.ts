// What the HUD shows before an action is what the city then charges (P3-13, PLAN K01): the palette and the
// placement preview (`placeableTerms`), the funding sliders of the budget and of the building window
// (`fundingPreview`, `buildingFundingPreview`), the ordinances tab (`ordinancePreview`) and the loan offer
// (`loanOfferView`). Each action goes through the bridge, as the HUD sends it; the charge is read from the
// funds and from the next month close's report.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { PLACEABLE_KINDS, placeableSpec } from '../core/config/civic.ts';
import type { Command } from '../core/rules/commands.ts';
import { blankGame, HIGHWAY_ROW, shoreFor } from '../core/rules/test-helpers.ts';
import { placeableTerms } from '../core/sim/placement.ts';
import type { GameState } from '../core/state.ts';
import { ORDINANCE_IDS, type Department, type OrdinanceId, type PlaceableKind } from '../core/types.ts';
import { GameSession } from './session.ts';
import { UiBridge } from './ui-bridge.ts';
import { budgetView, buildingFundingView, loanOfferView } from './ui-management.ts';
import { describeTile } from './tile-details.ts';

const DAYS = BALANCE.time.daysPerMonth;
const ROW = HIGHWAY_ROW + 1;

function city(prepare?: (state: GameState) => void): { session: GameSession; bridge: UiBridge } {
  const state = blankGame({ funds: 500_000 });
  prepare?.(state);
  const session = new GameSession(state, { speed: 0 });
  return { session, bridge: new UiBridge(session) };
}

/** Two equal cities, one with `act` done through the bridge, both closed a month later: what `act` added to the bills. */
function charged(act: (bridge: UiBridge, session: GameSession) => void, prepare?: (s: GameSession, b: UiBridge) => void) {
  const base = city();
  const acted = city();
  prepare?.(base.session, base.bridge);
  prepare?.(acted.session, acted.bridge);
  const before = acted.session.state.economy.funds;
  act(acted.bridge, acted.session);
  const oneOff = before - acted.session.state.economy.funds;
  base.session.step(DAYS);
  acted.session.step(DAYS);
  const a = base.session.state.economy.lastMonth!;
  const b = acted.session.state.economy.lastMonth!;
  const lines = Object.fromEntries(Object.keys(b.expenses).map((k) => [k, b.expenses[k as keyof typeof b.expenses] - a.expenses[k as keyof typeof a.expenses]]));
  return { oneOff, lines: lines as Record<string, number>, acted };
}

function placeAt(kind: PlaceableKind): Command {
  return { type: 'placeBuilding', kind, x: 2, y: ROW };
}

describe('preview = charge (P3-13)', () => {
  it('every kind of every palette, at several department levels: the price and the upkeep the tile shows are what it costs', () => {
    for (const level of [100, 55, 120]) {
      for (const kind of PLACEABLE_KINDS) {
        const spec = placeableSpec(kind);
        const department = spec.department;
        const setLevel = (b: UiBridge) => {
          if (department) b.setFunding(department, Math.min(level, department === 'parks' ? 100 : level));
        };
        let terms = placeableTerms(kind, city().session.state.economy.funding);
        const { oneOff, lines } = charged(
          (b, s) => {
            terms = placeableTerms(kind, s.state.economy.funding); // what the palette and the tooltip show now
            expect(b.dispatch(placeAt(kind)).ok, kind).toBe(true);
          },
          (s, b) => {
            shoreFor(s.state, kind, 2, ROW);
            setLevel(b);
          },
        );
        expect(oneOff, `${kind} at ${level}%: price`).toBe(terms.cost);
        expect(lines[spec.expenseLine], `${kind} at ${level}%: upkeep`).toBe(terms.upkeep);
      }
    }
  });

  it('the budget funding slider: the preview upkeep is the department line of the next close', () => {
    for (const d of ['police', 'education', 'parks'] as Department[]) {
      const kind = d === 'police' ? 'police_station' : d === 'education' ? 'secondary_school' : 'large_park';
      const { session, bridge } = city();
      bridge.dispatch(placeAt(kind));
      const level = d === 'parks' ? 45 : 115;
      const preview = bridge.fundingPreview(d, level);
      expect(bridge.setFunding(d, level).ok).toBe(true);
      session.step(DAYS);
      expect(session.state.economy.lastMonth!.expenses[d], d).toBe(preview.upkeep);
    }
  });

  it('the building window: staff and fleet sliders preview the upkeep and what it gives after the command', () => {
    for (const kind of ['police_post', 'fire_headquarters', 'medical_center', 'gas_plant', 'waste_to_energy'] as PlaceableKind[]) {
      const { session, bridge } = city();
      bridge.dispatch(placeAt(kind));
      const id = session.state.buildings.at(-1)!.id;
      const fleet = placeableSpec(kind).fleetShare > 0;
      const values = fleet ? { funding: 65, fleetFunding: 110 } : { funding: 65 };
      const preview = bridge.buildingFundingPreview(id, values);
      expect('id' in preview, kind).toBe(true);
      if (!('id' in preview)) continue;
      expect(bridge.setBuildingFunding(id, values).ok).toBe(true);
      const after = buildingFundingView(session.state, id)!;
      expect(after.upkeep, kind).toBe(preview.upkeep);
      expect(after.capacity, kind).toBe(preview.capacity);
      expect(after.radius, kind).toBe(preview.radius);
      const line = placeableSpec(kind).expenseLine;
      session.step(DAYS);
      expect(session.state.economy.lastMonth!.expenses[line], kind).toBe(preview.upkeep);
    }
    // A kind that follows its department has no slider: the window shows none.
    const { session, bridge } = city();
    bridge.dispatch(placeAt('park'));
    expect(describeTile(session.state, 2, ROW)!.building!.funding).toBeNull();
  });

  it('the ordinances tab: the one-off price, the monthly price and the change of the line are what enacting charges', () => {
    const stepFirstMonth = (s: GameSession) => s.step(DAYS); // none in the city's first month
    const ids = ORDINANCE_IDS.filter((id) => BALANCE.ordinances[id].requires.length === 0);
    for (const id of ids as OrdinanceId[]) {
      let shown = budgetView(city().session.state).ordinances.items.find((o) => o.id === id)!;
      const { oneOff, lines } = charged(
        (b, s) => {
          shown = budgetView(s.state).ordinances.items.find((o) => o.id === id)!;
          expect(shown.available, id).toBe(true);
          expect(b.enactOrdinance(id).ok, id).toBe(true);
        },
        (s) => stepFirstMonth(s),
      );
      expect(oneOff, id).toBe(shown.enactCost);
      expect(lines['ordinances'], id).toBe(shown.lineChange);
    }
    // In the first month every one is blocked, with the reason the tab shows.
    const items = budgetView(city().session.state).ordinances.items;
    expect(items.every((o) => !o.available && o.block === 'first_month')).toBe(true);
  });

  it('the loan tab: the offer’s first payment is what the close takes', () => {
    for (const amount of [5_000, 25_000, 200_000]) {
      const { session, bridge } = city();
      // What the tab shows for the amount picked: the payment, the first row and the overpayment.
      const offer = loanOfferView(amount, session.state.tick);
      const funds = session.state.economy.funds;
      expect(bridge.takeLoan(amount).ok).toBe(true);
      expect(session.state.economy.funds - funds).toBe(amount);
      expect(session.state.economy.loans.at(-1)!.payment).toBe(offer.payment);
      expect(budgetView(session.state).loan.schedule.totalInterest).toBe(offer.totalInterest);
      const first = offer.rows[0]!;
      session.step(DAYS);
      const report = session.state.economy.lastMonth!;
      expect(report.expenses.loanInterest).toBe(first.interest);
      expect(report.cashflow?.principalPaid).toBe(first.principal);
    }
  });
});
