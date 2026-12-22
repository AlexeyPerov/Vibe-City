import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable, wirePower } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import type { Building } from '../world/buildings.ts';
import { deserialize, serialize } from '../../persistence/format.ts';
import { isMonthStart } from './clock.ts';
import { economySystem } from './economy.ts';
import { fieldsSystem } from './fields.ts';
import { buildingUpkeepOf } from './finance.ts';
import { forecast } from './forecast.ts';
import { notificationsSystem } from './notifications.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { isConductor } from './power-grid.ts';
import { stageUse } from './stages.ts';
import { producerSupply, recomputeUtilities } from './utilities.ts';
import {
  agingRate,
  conditionOf,
  monthlyWear,
  nextWear,
  tableAt,
  wearEnd,
  wearInfo,
  wearMonthly,
  wearOutputFactor,
  wearSystem,
  wearUpkeepFactor,
  yearsLeft,
} from './wear.ts';
import { utilitiesSystem } from './utilities.ts';

const W = BALANCE.wear;
const COAL = placeableSpec('coal_plant');
const PUMP = placeableSpec('water_pump');
const WIND = placeableSpec('wind_turbine');
/** A big factory: stage 3 on a 4×6 lot, the largest I lot (P5-02, AP-46; 28 MWh, AP-57). */
const BIG_I = { kind: 'I', stage: 3, w: 4, h: 6 } as const;
const BIG_I_POWER = stageUse(BIG_I, 'power');

/** Years until a building of `life` years ends at `rate` (`end` millionths), by whole monthly steps. */
function yearsToEnd(life: number, rate: number, end = W.scale): number {
  const step = monthlyWear(life, rate);
  return Math.ceil(end / step) / 12;
}

/** The month close without growth: the city stays as it is, aging and money move for real. */
const FROZEN: readonly SimSystem[] = [wearSystem, utilitiesSystem, fieldsSystem, economySystem, notificationsSystem];

function stepToClose(state: GameState, systems: readonly SimSystem[] = FROZEN): ReturnType<typeof stepTick>['events'] {
  const events = [...stepTick(state, [], systems).events];
  while (!isMonthStart(state.tick)) events.push(...stepTick(state, [], systems).events);
  return events;
}

/** A wind turbine above the highway feeding `factories` big factories below it, all in one grid. */
function windTown(factories: number): { state: GameState; wind: Building } {
  const state = blankGame();
  state.world.access.fill(1);
  const wind = stampPlaceable(state, 'wind_turbine', 6, HIGHWAY_ROW - 2);
  for (let k = 0; k < factories; k++) stampBuilding(state, { ...BIG_I, x: 4 + BIG_I.w * k, y: HIGHWAY_ROW + 2 });
  wirePower(state);
  return { state, wind };
}

describe('wear tables (P4-03, BALANCE §5, §14 P, AP-29)', () => {
  it('interpolates linearly between points and holds the end values beyond them', () => {
    const t = [
      [0, 1],
      [10, 3],
    ] as const;
    expect(tableAt(t, -5)).toBe(1);
    expect(tableAt(t, 5)).toBe(2);
    expect(tableAt(t, 20)).toBe(3);
    expect(tableAt(W.rate.load, 0.95)).toBeCloseTo(1.4, 10);
  });

  it('a coal plant at 100 % funding and load lasts 48.4 years, at 50 % load 166.7; funding 0 % ages 10 % faster, 120 % 10 % slower', () => {
    expect(yearsToEnd(COAL.life!, agingRate(100, 1))).toBeCloseTo(48.4, 1);
    expect(Math.abs(yearsToEnd(COAL.life!, agingRate(100, 0.5)) - 166.7)).toBeLessThanOrEqual(0.3);
    expect(agingRate(0, 1)).toBeCloseTo(1.1 * 1.55, 10);
    expect(agingRate(120, 1)).toBeCloseTo(0.9 * 1.55, 10);
    // Above 110 % the load factor stays at 200 %.
    expect(agingRate(100, 1.2)).toBe(agingRate(100, 1.1));
    expect(agingRate(100, 1.1)).toBe(2);
    // One month of a coal plant at full funding and load: 10⁶ · 1.55 / 900, whole.
    expect(monthlyWear(75, 1.55)).toBe(1722);
  });

  it('a coal plant at 50 / 90 / 20 % of its life gives 5 520 / 2 100 / 5 850 MWh and costs 262.5 / 462.5 / 253.75', () => {
    const state = blankGame();
    const plant = stampPlaceable(state, 'coal_plant', 20, 10);
    for (const [share, output, upkeep] of [
      [0.5, 5520, 262.5],
      [0.9, 2100, 462.5],
      [0.2, 5850, 253.75],
    ] as const) {
      plant.wear = share * W.scale;
      expect(producerSupply(state, plant, 'power'), `${share}`).toBe(output);
      expect(buildingUpkeepOf(state, plant), `${share}`).toBeCloseTo(upkeep, 10);
    }
    expect(COAL.output?.amount).toBe(6000);
    expect(COAL.upkeep).toBe(250);
  });

  it('a pump at 100 % of its life pumps 30 % and costs 175 %; at 110 % it pumps nothing and costs 220 %', () => {
    const state = blankGame();
    const pump = stampPlaceable(state, 'water_pump', 20, 10);
    pump.wear = W.scale;
    expect(producerSupply(state, pump, 'water')).toBe(Math.round(PUMP.output!.amount * 0.3));
    expect(buildingUpkeepOf(state, pump)).toBeCloseTo(PUMP.upkeep * 1.75, 10);
    pump.wear = 1.1 * W.scale;
    expect(wearEnd(pump.kind)).toBe(1_100_000);
    expect(producerSupply(state, pump, 'water')).toBe(0);
    expect(buildingUpkeepOf(state, pump)).toBeCloseTo(PUMP.upkeep * 2.2, 10);
    expect(conditionOf(pump)).toBe(0);
  });

  it('kinds without a life do not wear: factors 1, no step, no info', () => {
    const state = blankGame();
    const police = stampPlaceable(state, 'police_station', 10, 10);
    expect(wearOutputFactor(police)).toBe(1);
    expect(wearUpkeepFactor(police)).toBe(1);
    expect(nextWear(state, police)).toBe(0);
    expect(wearInfo(state, police)).toBeNull();
  });
});

describe('the wear step of the month close (P4-03, AP-30)', () => {
  it('ages by the load of the grid: a turbine at 84 % load wears 1.06 years of life a year', () => {
    const factories = Math.round((0.84 * WIND.output!.amount) / BIG_I_POWER);
    const { state, wind } = windTown(factories);
    const load = (factories * BIG_I_POWER) / WIND.output!.amount;
    expect(load).toBe(0.84);
    expect(wearInfo(state, wind)).toMatchObject({ condition: 100, load, yearsLeft: yearsToEnd(WIND.life!, agingRate(100, load)) });
    stepToClose(state);
    expect(wind.wear).toBe(monthlyWear(WIND.life!, agingRate(100, load)));
    expect(yearsLeft(state, wind)).toBeGreaterThan(90);
  });

  it('a coal plant at 99.99 % explodes at the next close: a ruin, its grid dark, a notification; it conducts and costs nothing', () => {
    const state = blankGame();
    state.world.access.fill(1);
    const plant = stampPlaceable(state, 'coal_plant', 20, HIGHWAY_ROW - 4);
    const house = stampBuilding(state, { x: 20, y: HIGHWAY_ROW + 2, stage: 1 });
    wirePower(state);
    expect(state.world.power[house.y * state.world.width + house.x]).toBe(1);
    // Set through the dev command, as an e2e test would.
    expect(run(state, { type: 'debugSetWear', id: plant.id, wear: 999_900 }).result.ok).toBe(true);
    expect(producerSupply(state, plant, 'power')).toBe(Math.round(6000 * 0.00035)); // 0.35 → 0 over the last 10 %
    const events = stepToClose(state);
    expect(plant).toMatchObject({ state: 'abandoned', abandonCause: 'explosion', wear: W.scale });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'notification', key: 'plant_exploded', params: { kind: 'coal_plant' } }));
    expect(state.stats.powerSupply).toBe(0);
    expect(state.world.power[house.y * state.world.width + house.x]).not.toBe(1);
    expect(buildingUpkeepOf(state, plant)).toBe(0);
    expect(state.economy.lastMonth!.expenses.power).toBe(0);
    // A ruin conducts power like any building (AP-30).
    expect(isConductor(state.world, plant.y * state.world.width + plant.x)).toBe(true);
    expect(wearInfo(state, plant)).toMatchObject({ ended: true, yearsLeft: 0 });
    stepToClose(state);
    expect(plant.state).toBe('abandoned'); // nothing more happens to it
  });

  it('the wind turbine and water buildings stop at their end without exploding', () => {
    const { state, wind } = windTown(1);
    run(state, { type: 'debugSetWear', id: wind.id, wear: W.scale - 1 });
    const events = stepToClose(state);
    expect(wind).toMatchObject({ state: 'active', wear: W.scale });
    expect(events).toContainEqual(expect.objectContaining({ key: 'utility_worn_out', params: { kind: 'wind_turbine' } }));
    expect(state.stats.powerSupply).toBe(0);
    expect(buildingUpkeepOf(state, wind)).toBeCloseTo(WIND.upkeep * 3, 10);
    // Stopped it stays: no second notice, no more wear.
    expect(stepToClose(state).filter((e) => e.kind === 'notification' && e.key === 'utility_worn_out')).toHaveLength(0);
    expect(wind.wear).toBe(W.scale);

    const pumpTown = blankGame();
    pumpTown.world.access.fill(1);
    stampPlaceable(pumpTown, 'coal_plant', 20, HIGHWAY_ROW - 4);
    const pump = stampPlaceable(pumpTown, 'water_pump', 10, HIGHWAY_ROW + 3);
    wirePower(pumpTown);
    run(pumpTown, { type: 'debugSetWear', id: pump.id, wear: 1_099_999 });
    stepToClose(pumpTown);
    expect(pump).toMatchObject({ state: 'active', wear: 1_100_000 });
    expect(pumpTown.stats.waterSupply).toBe(0);
  });

  it('warns once at 25 % and once at 10 % condition', () => {
    const { state, wind } = windTown(6);
    const step = nextWear(state, wind);
    run(state, { type: 'debugSetWear', id: wind.id, wear: 750_000 - Math.floor(step / 2) });
    const aging = (events: ReturnType<typeof stepTick>['events']): unknown[] =>
      events.filter((e) => e.kind === 'notification' && e.key === 'utility_aging').map((e) => (e.kind === 'notification' ? e.params : null));
    expect(aging(stepToClose(state))).toEqual([{ kind: 'wind_turbine', condition: 25 }]);
    expect(aging(stepToClose(state))).toEqual([]);
    run(state, { type: 'debugSetWear', id: wind.id, wear: 899_999 });
    expect(aging(stepToClose(state))).toEqual([{ kind: 'wind_turbine', condition: 10 }]);
  });

  it('a ruin is bulldozed at its kind\'s demolition price; a new plant there starts with no wear', () => {
    const state = blankGame();
    const plant = stampPlaceable(state, 'coal_plant', 20, HIGHWAY_ROW + 2);
    plant.wear = W.scale;
    wearMonthly(state, newContext());
    expect(plant.state).toBe('abandoned');
    const removed = run(state, { type: 'bulldoze', rect: { x: 21, y: HIGHWAY_ROW + 3, w: 1, h: 1 } });
    expect(removed.spent).toBe(COAL.demolishCost);
    expect(state.buildingIndex.has(plant.id)).toBe(false);
    expect(run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 20, y: HIGHWAY_ROW + 2 }).result.ok).toBe(true);
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'coal_plant', state: 'active', wear: 0 });
  });

  it('debugSetWear refuses kinds without a life, ruins and values past the end', () => {
    const state = blankGame();
    const police = stampPlaceable(state, 'police_station', 10, 10);
    const pump = stampPlaceable(state, 'water_pump', 20, 10);
    expect(run(state, { type: 'debugSetWear', id: police.id, wear: 1 }).result.ok).toBe(false);
    expect(run(state, { type: 'debugSetWear', id: pump.id, wear: 1_100_001 }).result.ok).toBe(false);
    expect(run(state, { type: 'debugSetWear', id: pump.id, wear: 1.5 }).result.ok).toBe(false);
    expect(run(state, { type: 'debugSetWear', id: 999, wear: 1 }).result.ok).toBe(false);
    expect(run(state, { type: 'debugSetWear', id: pump.id, wear: 1_100_000 }).result.ok).toBe(true);
  });

  it('save and load in the middle of aging give the same city', () => {
    const { state } = windTown(6);
    for (let k = 0; k < 7; k++) stepToClose(state);
    for (let d = 0; d < 11; d++) stepTick(state, [], FROZEN);
    const loaded = deserialize(JSON.parse(JSON.stringify(serialize(state, '2026-01-01T00:00:00.000Z'))));
    expect(hashState(loaded)).toBe(hashState(state));
    for (let k = 0; k < 5; k++) {
      stepToClose(state);
      stepToClose(loaded);
    }
    expect(hashState(loaded)).toBe(hashState(state));
  });

  it('the forecast sees upkeep grow, output fall and a plant explode as the closes do', () => {
    const { state, wind } = windTown(6);
    const coal = stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW + 12); // its own grid 4 rows below the factories, nothing to feed
    wirePower(state);
    recomputeUtilities(state);
    run(state, { type: 'debugSetWear', id: wind.id, wear: 940_000 });
    run(state, { type: 'debugSetWear', id: coal.id, wear: 999_500 });
    // No taxes: the coal plant's smoke and its explosion move desirability and so occupancy (P5-03, AP-55), a change of
    // the city the forecast does not know (`no_growth`); here it is about upkeep.
    for (const zone of ['R', 'C', 'I'] as const) run(state, { type: 'setTaxRate', zone, rate: 0 });
    for (let d = 0; d < 9; d++) stepTick(state, [], FROZEN);
    const f = forecast(state);
    const upkeep = f.months.map((m) => m.operatingExpenses - m.interest);
    for (const [k, month] of f.months.entries()) {
      stepToClose(state);
      expect(state.economy.lastMonth!.cashflow.operatingExpenses, `month ${k}`).toBe(month.operatingExpenses);
      expect(state.economy.lastMonth!.funds, `closing ${k}`).toBe(month.closingFunds);
    }
    // The coal plant (at almost 300 %) explodes at the fifth close and its upkeep leaves the forecast with it; the
    // turbine's grows every month.
    expect(coal.state).toBe('abandoned');
    expect(upkeep[3]! - upkeep[4]!).toBeGreaterThan(COAL.upkeep * 2.9);
    for (const k of [1, 2, 3, 5, 6, 7, 8, 9, 10, 11]) expect(upkeep[k]!, `month ${k}`).toBeGreaterThan(upkeep[k - 1]!);
  });
});
