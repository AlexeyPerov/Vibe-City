import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { SimEvent } from '../events.ts';
import { blankGame, HIGHWAY_ROW, newContext, run } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ZoneType } from '../types.ts';
import { forEachInRect, idx } from '../world/world.ts';
import { isMonthStart, monthIndexOf } from './clock.ts';
import {
  emitNotification,
  NOTIFICATIONS,
  notificationsMonthly,
  zonedWithoutAccess,
  type NotificationKey,
} from './notifications.ts';
import { stepTick } from './tick.ts';

const N = BALANCE.notifications;
const DAYS = BALANCE.time.daysPerMonth;

type Notice = Extract<SimEvent, { kind: 'notification' }>;

function notices(events: readonly SimEvent[]): Notice[] {
  return events.filter((e): e is Notice => e.kind === 'notification');
}

/** Puts the state on the last day of month `month` (when monthly systems run). */
function atMonthEnd(state: GameState, month: number): void {
  state.tick = month * DAYS + DAYS - 1;
}

/** Keys emitted by the monthly checks of a fresh context. */
function monthlyKeys(state: GameState): NotificationKey[] {
  const ctx = newContext();
  notificationsMonthly(state, ctx);
  return notices(ctx.events).map((n) => n.key);
}

describe('emitNotification', () => {
  it('emits a notification event with the severity of its key, params and tile', () => {
    const state = blankGame();
    const ctx = newContext();
    expect(emitNotification(state, ctx, 'no_access', { count: 12 }, { tile: 77 })).toBe(true);
    expect(ctx.events).toEqual([
      { kind: 'notification', key: 'no_access', severity: 'hint', params: { count: 12 }, tile: 77 },
    ]);
    expect(NOTIFICATIONS.funds_negative.severity).toBe('critical');
  });

  it(`a key fires at most once per ${N.cooldownMonths} months, wherever in the month it is emitted`, () => {
    const state = blankGame();
    const fired: number[] = [];
    for (let month = 0; month < 24; month++) {
      for (const day of [0, 15, DAYS - 1]) {
        state.tick = month * DAYS + day;
        if (emitNotification(state, newContext(), 'funds_low')) fired.push(month);
      }
    }
    expect(fired).toEqual([0, 6, 12, 18]);
    expect(state.cooldowns['funds_low']).toBe(18);
  });

  it('scopes have separate slots; the cooldown can be overridden', () => {
    const state = blankGame();
    const emit = (scope: string, cooldownMonths?: number): boolean =>
      emitNotification(state, newContext(), 'power_shortage', {}, cooldownMonths === undefined ? { scope } : { scope, cooldownMonths });
    expect(emit('a')).toBe(true);
    expect(emit('b')).toBe(true);
    expect(emit('a')).toBe(false);
    state.tick = 2 * DAYS;
    expect(emit('a', 2)).toBe(true);
    expect(emit('b')).toBe(false);
  });

  it('once-only keys fire a single time per scope for the whole game', () => {
    const state = blankGame();
    const fired: string[] = [];
    for (let month = 0; month < 40; month += 7) {
      state.tick = month * DAYS;
      for (const zone of ['R', 'C']) {
        if (emitNotification(state, newContext(), 'first_building', { zone }, { scope: zone })) fired.push(zone);
      }
    }
    expect(fired).toEqual(['R', 'C']);
    expect(state.flags).toMatchObject({ 'first_building:R': true, 'first_building:C': true });
  });
});

describe('monthly economy checks', () => {
  it('a fresh city raises nothing', () => {
    expect(monthlyKeys(blankGame())).toEqual([]);
  });

  it('funds: low below the threshold, negative (critical) below zero — not both', () => {
    const low = blankGame({ funds: N.fundsLow - 1 });
    const negative = blankGame({ funds: -5 });
    expect(monthlyKeys(low)).toEqual(['funds_low']);
    expect(monthlyKeys(negative)).toEqual(['funds_negative']);
    expect(monthlyKeys(blankGame({ funds: N.fundsLow }))).toEqual([]);
  });

  it(`deficit_streak after ${N.deficitStreakMonths} months in deficit`, () => {
    const state = blankGame();
    state.economy.deficitStreak = N.deficitStreakMonths - 1;
    expect(monthlyKeys(state)).toEqual([]);
    state.economy.deficitStreak = N.deficitStreakMonths;
    const ctx = newContext();
    notificationsMonthly(state, ctx);
    expect(notices(ctx.events)).toMatchObject([{ key: 'deficit_streak', params: { months: 3 } }]);
  });

  it(`high_taxes when a rate demand reads is above ${N.highTaxRate}% (a cut still remembered counts)`, () => {
    const state = blankGame();
    state.economy.taxRates = { R: 13, C: N.highTaxRate, I: 9 };
    state.economy.taxPeak.I = { rate: 13, untilTick: state.tick + 90 };
    const ctx = newContext();
    notificationsMonthly(state, ctx);
    expect(notices(ctx.events)).toMatchObject([{ key: 'high_taxes', params: { zones: 'R, I', rate: 13 } }]);
  });

  it('labour warnings need a real labour market', () => {
    const withStats = (stats: Partial<GameState['stats']>): GameState => {
      const state = blankGame();
      Object.assign(state.stats, stats);
      return state;
    };
    const unemployment = N.highUnemployment + 0.05;
    expect(monthlyKeys(withStats({ workforce: N.laborMinCount, unemployment }))).toEqual(['high_unemployment']);
    expect(monthlyKeys(withStats({ workforce: N.laborMinCount - 1, unemployment }))).toEqual([]);
    expect(monthlyKeys(withStats({ workforce: 400, unemployment: N.highUnemployment }))).toEqual([]);

    const jobFill = N.workerShortageJobFill - 0.2;
    expect(monthlyKeys(withStats({ jobsC: 30, jobsI: N.laborMinCount - 30, jobFill }))).toEqual(['worker_shortage']);
    expect(monthlyKeys(withStats({ jobsC: 30, jobsI: N.laborMinCount - 31, jobFill }))).toEqual([]);
    expect(monthlyKeys(withStats({ jobsC: 300, jobFill: N.workerShortageJobFill }))).toEqual([]);
  });

  it(`no_access once ${N.noAccessTiles} zoned tiles have no road access, pointing at the first one`, () => {
    const state = blankGame();
    const { world } = state;
    const zone = (x: number, w: number): void =>
      forEachInRect(world, { x, y: 25, w, h: 1 }, (i) => (world.zone[i] = ZoneType.R));
    world.zone[idx(world, 3, HIGHWAY_ROW + 1)] = ZoneType.C; // has access: not counted
    zone(10, N.noAccessTiles - 1);
    expect(zonedWithoutAccess(world)).toEqual({ count: N.noAccessTiles - 1, first: idx(world, 10, 25) });
    expect(monthlyKeys(state)).toEqual([]);
    zone(2, 1);
    const ctx = newContext();
    notificationsMonthly(state, ctx);
    expect(notices(ctx.events)).toEqual([
      { kind: 'notification', key: 'no_access', severity: 'hint', params: { count: N.noAccessTiles }, tile: idx(world, 2, 25) },
    ]);
  });

  it('population milestones fire once each; a jump announces only the highest one reached', () => {
    const state = blankGame();
    const announced = (population: number): (string | number)[] => {
      state.stats.population = population;
      const ctx = newContext();
      notificationsMonthly(state, ctx);
      return notices(ctx.events).map((n) => n.params['population'] ?? '?');
    };
    expect(announced(99)).toEqual([]);
    expect(announced(120)).toEqual([100]);
    expect(announced(130)).toEqual([]);
    expect(announced(2600)).toEqual([2500]);
    expect(state.flags).toMatchObject({
      'milestone_population:500': true,
      'milestone_population:1000': true,
      'milestone_population:2500': true,
    });
    expect(announced(1200)).toEqual([]);
    expect(announced(5000)).toEqual([5000]);
  });
});

describe('notifications in the running simulation', () => {
  it(`warnings repeat no more often than every ${N.cooldownMonths} months while the problem lasts`, () => {
    // Ten road tiles cost 10 × 0.10 = 1 a month (the line rounds once, P3-D04).
    const tiles = 10;
    const upkeep = Math.round(tiles * BALANCE.money.road.upkeep);
    expect(upkeep).toBe(1);
    const state = blankGame({ funds: tiles * BALANCE.money.road.cost + 10 * upkeep });
    expect(run(state, { type: 'buildRoad', path: Array.from({ length: tiles }, (_, k) => ({ x: 5, y: 5 + k })) }).result.ok).toBe(true);
    // Ten months of road upkeep left, no income: low funds from the start, negative from month 10.
    const byKey = new Map<NotificationKey, number[]>();
    for (let month = 0; month < 36; month++) {
      const events: SimEvent[] = [];
      do events.push(...stepTick(state).events);
      while (!isMonthStart(state.tick));
      for (const n of notices(events)) byKey.set(n.key, [...(byKey.get(n.key) ?? []), monthIndexOf(state.tick - 1)]);
    }
    expect(byKey.get('funds_low')).toEqual([0, 6]);
    expect(byKey.get('funds_negative')).toEqual([10, 16, 22, 28, 34]);
    expect(byKey.get('deficit_streak')).toEqual([2, 8, 14, 20, 26, 32]);
    for (const months of byKey.values()) {
      for (let k = 1; k < months.length; k++) expect(months[k]! - months[k - 1]!).toBeGreaterThanOrEqual(N.cooldownMonths);
    }
  });
});
