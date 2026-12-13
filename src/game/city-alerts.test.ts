import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { placeableSpec } from '../core/config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampPlaceable, stampPlant } from '../core/rules/test-helpers.ts';
import { diagnosticsContext } from '../core/sim/diagnostics.ts';
import { civic, troubleTown } from '../core/sim/diagnostics-fixtures.ts';
import { lot, roadColumn } from '../core/sim/growth-fixtures.ts';
import { newLoan } from '../core/sim/finance.ts';
import { serviceDemandOf } from '../core/sim/services.ts';
import { capacityOf } from '../core/sim/stages.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import { ALERT_RULES, alertConditions, CityAlerts, type Alert } from './city-alerts.ts';
import { applyDepartmentFunding } from '../core/rules/cmd-finance.ts';

const DAYS = BALANCE.time.daysPerMonth;
const COOLDOWN = ALERT_RULES.cooldownMonths;

/** A month later: what the bridge does after a month close. */
function close(alerts: CityAlerts, state: GameState): Alert[] {
  state.tick += DAYS;
  return alerts.monthClosed(state, diagnosticsContext(state));
}

function keys(list: readonly Alert[]): string[] {
  return list.map((a) => a.key);
}

/** A quiet town: plant, pump, a street, a police station and ten houses it serves in full. */
function calmTown(): GameState {
  const state = blankGame();
  stampPlant(state);
  stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
  roadColumn(state, 10, HIGHWAY_ROW + 1, 31);
  civic(state, 'police_station', 11, 6);
  for (let y = 9; y <= 13; y++) for (const x of [8, 12]) lot(state, x, y, { stage: 3 });
  recomputeUtilities(state);
  return state;
}

function started(state: GameState): CityAlerts {
  const alerts = new CityAlerts();
  alerts.reset(state, diagnosticsContext(state));
  return alerts;
}

describe('CityAlerts (P2-11)', () => {
  it('the state at a load is the silent baseline: no alert for what is already wrong', () => {
    const { state } = troubleTown();
    const alerts = started(state);
    expect(close(alerts, state)).toEqual([]);
    expect(close(alerts, state)).toEqual([]);
    expect([...alerts.watched.values()].every((announced) => !announced)).toBe(true);
  });

  it('a new cause toasts once (not once per building), stays quiet while on, and its recovery is summed up', () => {
    const state = calmTown();
    const alerts = started(state);
    expect(close(alerts, state)).toEqual([]);
    applyDepartmentFunding(state, 'police', 0); // ten houses lose the police at once
    const first = close(alerts, state);
    expect(keys(first)).toEqual(['facilities_stopped']);
    const people = state.buildings.filter((b) => b.kind === 'R').reduce((n, b) => n + capacityOf(b), 0);
    expect(first[0]).toMatchObject({ severity: 'warning', params: { reason: 'unfunded', count: 1, people } });
    expect(first[0]!.tile).not.toBeNull();
    for (let m = 0; m < 3; m++) expect(close(alerts, state)).toEqual([]);
    applyDepartmentFunding(state, 'police', 100);
    expect(close(alerts, state)).toEqual([{ key: 'recovered', severity: 'info', params: { items: 'stopped:unfunded' }, tile: null }]);
    expect(close(alerts, state)).toEqual([]);
  });

  it('a cause that comes back within the cooldown is quiet; after it, it toasts again', () => {
    const state = calmTown();
    const alerts = started(state);
    applyDepartmentFunding(state, 'police', 0);
    expect(keys(close(alerts, state))).toEqual(['facilities_stopped']);
    applyDepartmentFunding(state, 'police', 100);
    expect(keys(close(alerts, state))).toEqual(['recovered']);
    applyDepartmentFunding(state, 'police', 0);
    expect(close(alerts, state)).toEqual([]); // back within the cooldown: quiet
    applyDepartmentFunding(state, 'police', 100);
    expect(close(alerts, state)).toEqual([]); // and so is its end (it was not announced)
    for (let m = 0; m < COOLDOWN; m++) close(alerts, state);
    applyDepartmentFunding(state, 'police', 0);
    expect(keys(close(alerts, state))).toEqual(['facilities_stopped']);
  });

  it('a cause that is on is news again when it doubles: a second stopped facility', () => {
    const state = calmTown();
    const alerts = started(state);
    const station = state.buildings.find((b) => b.kind === 'police_station')!;
    station.state = 'active';
    applyDepartmentFunding(state, 'health', 0);
    civic(state, 'clinic', 6, 6);
    recomputeUtilities(state);
    expect(close(alerts, state).map((a) => a.params.count)).toEqual([1]);
    expect(close(alerts, state)).toEqual([]);
    civic(state, 'clinic', 6, 12);
    recomputeUtilities(state);
    expect(close(alerts, state).map((a) => [a.key, a.params.count])).toEqual([['facilities_stopped', 2]]);
    civic(state, 'clinic', 6, 16);
    recomputeUtilities(state);
    expect(close(alerts, state)).toEqual([]); // 3 is not twice 2
  });

  it('overload has hysteresis: raised above the raise threshold, kept down to the hold threshold', () => {
    const { state, near, hospital } = troubleTown();
    // P5-02: SC4 lot capacities (AP-47) — 1×1 houses of stage 3 ask for one patient each; at stage 6 the 20 next to
    // the clinic ask for more than its 50 places by more than the raise threshold.
    for (const b of near) b.stage = 6;
    const patients = near.reduce((n, b) => n + serviceDemandOf(b, 'health'), 0);
    const places = (placeableSpec('clinic').places * hospital.funding) / 100;
    expect(patients - places).toBeGreaterThan(ALERT_RULES.overload.raiseUnits);
    const ctx = diagnosticsContext(state);
    const overload = alertConditions(state, ctx).find((c) => c.slot === 'overload:health')!;
    // The patients unserved next to it: above 25 and 5% of what the town needs.
    expect(overload).toMatchObject({ raise: true, measure: patients - places });
    applyDepartmentFunding(state, 'health', 60); // 300 places for those next to it (radius 14.4): none left short
    expect(placeableSpec('clinic').places * 0.6).toBeGreaterThanOrEqual(patients);
    expect(alertConditions(state, diagnosticsContext(state)).some((c) => c.slot === 'overload:health')).toBe(false);
    // Police has no places (P3-05): it never overloads.
    expect(alertConditions(state, ctx).some((c) => c.slot === 'overload:police')).toBe(false);
  });

  it('street waste is one alert whatever the number of buildings; a full landfill stays the same cause', () => {
    const { state, far } = troubleTown();
    for (const b of far) b.waste = 0;
    // Full landfills, nothing on the streets yet: the landfill cause is on at the load (quiet).
    const alerts = started(state);
    expect(alerts.watched.has('landfill')).toBe(true);
    for (const b of far) b.waste = 12;
    const list = close(alerts, state);
    expect(keys(list)).toEqual(['street_waste']);
    expect(list[0]!.params).toMatchObject({ cause: 'waste_landfill_full', buildings: 6 });
    // From a town with room, a landfill that fills up is announced once.
    const town = troubleTown();
    for (const b of town.far) b.waste = 0;
    town.state.waste.landfill = [];
    const watch = started(town.state);
    town.state.waste.landfill = town.landfillTiles
      .slice()
      .sort((a, b) => a - b)
      .map((tile) => ({ tile, stored: BALANCE.sanitation.landfill.capacityPerTile - 2, remainder: 0 }));
    expect(keys(close(watch, town.state))).toEqual(['landfill_filling']);
    expect(close(watch, town.state)).toEqual([]);
  });

  it('cash back above zero; a loan repaid is the core notification, not an alert (P3-11)', () => {
    const state = calmTown();
    state.economy.funds = -100;
    state.economy.loans = [newLoan(0, 10_000)];
    const alerts = started(state);
    state.economy.funds = 20_000;
    state.economy.loans = [];
    expect(keys(close(alerts, state))).toEqual(['funds_recovered']);
    expect(close(alerts, state)).toEqual([]);
  });

  it('a local fire is one alert with the building and its tile', () => {
    const state = calmTown();
    const alerts = started(state);
    const house = state.buildings.find((b) => b.kind === 'R')!;
    const tile = house.y * state.world.width + house.x;
    expect(alerts.fire(state, { buildingId: house.id, tile, outcome: 'damaged', cause: 'random', chance: 0.1, flammability: 45, strength: 0, extinguishChance: 0 })).toEqual({
      key: 'fire_damaged',
      severity: 'warning',
      params: { kind: 'R' },
      tile,
    });
    expect(alerts.fire(state, { buildingId: house.id, tile, outcome: 'extinguished', cause: 'hotspot', chance: 0.25, flammability: 80, strength: 120, extinguishChance: 0.95 }).key).toBe('fire_extinguished');
  });
});

describe('hotspots appear (P3-14): announced by the session, not repeated while they last', () => {
  /** A month later with these hotspots (centre tiles) in the fire hazard. */
  function closeWith(alerts: CityAlerts, state: GameState, centres: readonly [number, number][]): Alert[] {
    state.tick += DAYS;
    const ctx = diagnosticsContext(state);
    const w = state.world.width;
    const hotspots = centres.map(([x, y]) => ({ tile: y * w + x, x, y, tiles: 50, chance: 0.1 }));
    return alerts.monthClosed(state, { ...ctx, hazard: { ...ctx.hazard, hotspots } });
  }

  it('a new place toasts once with its tile and cover; the same place, shifted or back within the cooldown, is quiet', () => {
    const state = calmTown();
    const alerts = new CityAlerts();
    const ctx = diagnosticsContext(state);
    const w = state.world.width;
    // At the load a hotspot at (12, 10) is the silent baseline.
    alerts.reset(state, { ...ctx, hazard: { ...ctx.hazard, hotspots: [{ tile: 10 * w + 12, x: 12, y: 10, tiles: 50, chance: 0.1 }] } });
    expect(closeWith(alerts, state, [[12, 10]])).toEqual([]);
    // A second one far away: one alert, the tile of the new one, no fire station there.
    const fresh = closeWith(alerts, state, [[12, 10], [28, 28]]);
    expect(fresh).toEqual([{ key: 'hotspot_appeared', severity: 'warning', params: { hotspots: 1, tiles: 50, chance: 10, covered: 0 }, tile: 28 * w + 28 }]);
    // It lasts (its centre moves a tile as buildings change): quiet.
    expect(closeWith(alerts, state, [[12, 10], [29, 28]])).toEqual([]);
    // Gone and back within the cooldown: quiet.
    expect(closeWith(alerts, state, [[12, 10]])).toEqual([]);
    expect(closeWith(alerts, state, [[12, 10], [28, 28]])).toEqual([]);
    // Gone for a whole cooldown: news again.
    for (let k = 0; k < COOLDOWN; k++) expect(closeWith(alerts, state, [])).toEqual([]);
    expect(keys(closeWith(alerts, state, [[28, 28]]))).toEqual(['hotspot_appeared']);
    // In the police station's town: the near hotspot is covered only if a fire station reaches it — none does.
    const two = closeWith(alerts, state, [[28, 28], [2, 28], [28, 2]]);
    expect(two).toHaveLength(1);
    expect(two[0]!.params.hotspots).toBe(2);
  });

  it('a hotspot a fire station reaches says so; with local fires off nothing is announced', () => {
    const state = calmTown();
    civic(state, 'fire_station', 11, 14);
    const alerts = started(state);
    const near = closeWith(alerts, state, [[12, 12]]);
    expect(near).toHaveLength(1);
    expect(near[0]!.params.covered).toBe(1);
    state.options.localFires = false;
    const off = new CityAlerts();
    off.reset(state, diagnosticsContext(state));
    expect(closeWith(off, state, [[25, 25]])).toEqual([]);
  });

  it('a deficit the loans make is the forecast slot, with the number of loans for its text', () => {
    const state = calmTown();
    const ctx = diagnosticsContext(state);
    const loan = {
      code: 'loan_unaffordable' as const,
      severity: 'warning' as const,
      cityWide: true,
      service: null,
      reason: null,
      affected: 0,
      count: 0,
      amount: 0,
      exampleTile: null,
      actions: [],
      detail: { month: 3, funds: -500, loans: 2 },
    };
    expect(alertConditions(state, ctx, [loan])).toEqual([
      { slot: 'forecast', raise: true, measure: 0, key: 'forecast_deficit', params: { month: 3, funds: -500, loans: 2 }, tile: null },
    ]);
    expect(alertConditions(state, ctx, [{ ...loan, code: 'forecast_deficit' }])[0]!.params.loans).toBe(0);
  });
});
