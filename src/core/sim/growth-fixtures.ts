// Fixtures for growth tests (not used by the game): zoned lots with buildings stamped on them, pinned
// demand, desirability set by hand, and runs of chosen systems. Maps come from `blankGame` (32×32, the
// highway on row 4, no trees). Without the economy and fields systems demand and desirability stay put.

import { createWorldChange, mergeChanges, type SimEvent, type WorldChange } from '../events.ts';
import { blankGame, run, stampBuilding, wire } from '../rules/test-helpers.ts';
import type { GameState, PerZone } from '../state.ts';
import { BALANCE } from '../config/balance.ts';
import { DEVELOPER_TYPES, zoneTypeOf, type PerType, type UtilityKind, type ZoneDensity, type ZoneKey } from '../types.ts';
import { zoneTypes } from './taxes.ts';
import type { Building, NewBuilding } from '../world/buildings.ts';
import { setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { isMonthStart } from './clock.ts';
import { growthSystem } from './growth.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { utilitiesSystem } from './utilities.ts';

/** Growth with power and water recomputed monthly; demand and desirability are what the test sets. */
export const GROWTH_SYSTEMS: readonly SimSystem[] = [growthSystem, utilitiesSystem];

export { blankGame, wire };

/**
 * Pins demand: the bar of each zone given and, since P5-03, every developer type of that zone at the bar × 10 (the
 * scale of a type, ±1 000) — growth reads the types.
 */
export function pinDemand(state: GameState, demand: Partial<PerZone<number>>): void {
  Object.assign(state.economy.demand, demand);
  for (const [zone, value] of Object.entries(demand) as [ZoneKey, number][]) {
    for (const t of zoneTypes(zone)) state.economy.typeDemand[t] = value * BALANCE.typeDemand.zoneBarDivisor;
  }
}

/** Pins the demand of single developer types (±1 000). */
export function pinTypeDemand(state: GameState, demand: Partial<PerType<number>>): void {
  Object.assign(state.economy.typeDemand, demand);
}

/**
 * Every stage threshold open (P5-03): each type's population at the last row of the share table (125 267), as a big
 * region would have — for tests of growth that are not about the thresholds. The shares then still ask that a stage
 * be below its target among the type's buildings (a lone building always is).
 */
export function openStages(state: GameState, population = 125267): void {
  for (const t of DEVELOPER_TYPES) state.stats.typePopulation[t] = population;
}

/** Zones the rectangle directly (no command, no cost), by default at `high` density: no stage limit (P2-01). */
export function zoneRect(state: GameState, zone: ZoneKey, x: number, y: number, w = 1, h = 1, density: ZoneDensity = 'high'): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setZone(state.world, idx(state.world, xx, yy), zoneTypeOf(zone), density);
}

export function setDesirability(state: GameState, value: number, x: number, y: number, w = 1, h = 1): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) state.world.desirability[idx(state.world, xx, yy)] = value;
}

/**
 * A zoned lot with a building on it: an active stage-1 R house born at tick 0 on a `high` lot unless
 * `spec` says otherwise.
 */
export function lot(
  state: GameState,
  x: number,
  y: number,
  spec: Partial<NewBuilding> & { kind?: ZoneKey; density?: ZoneDensity } = {},
): ZoneBuilding {
  const { density = 'high', ...building } = spec;
  const kind = building.kind ?? 'R';
  zoneRect(state, kind, x, y, building.w ?? 1, building.h ?? 1, density);
  return stampBuilding(state, { ...building, kind, x, y }) as ZoneBuilding;
}

export function place(state: GameState, kind: UtilityKind, x: number, y: number): Building {
  const { result } = run(state, { type: 'placeBuilding', kind, x, y });
  if (!result.ok) throw new Error(`placeBuilding ${kind} at (${x}, ${y}): ${JSON.stringify(result.issues)}`);
  const b = state.buildings.at(-1);
  if (!b) throw new Error('no building placed');
  return b;
}

/** A road along column `x` from `y0` to `y1`, built with the real command. */
export function roadColumn(state: GameState, x: number, y0: number, y1: number): void {
  const path = Array.from({ length: y1 - y0 + 1 }, (_, k) => ({ x, y: y0 + k }));
  const { result } = run(state, { type: 'buildRoad', path });
  if (!result.ok) throw new Error(`buildRoad x=${x}: ${JSON.stringify(result.issues)}`);
}

export interface RunOutcome {
  events: SimEvent[];
  changes: WorldChange;
}

/** Runs `days` ticks of `systems`, collecting events and changes. */
export function runDays(state: GameState, days: number, systems: readonly SimSystem[] = GROWTH_SYSTEMS): RunOutcome {
  const events: SimEvent[] = [];
  const changes = createWorldChange();
  for (let d = 0; d < days; d++) {
    const result = stepTick(state, [], systems);
    events.push(...result.events);
    mergeChanges(changes, result.changes);
  }
  return { events, changes };
}

/** Runs until `months` month ends have passed (the tick lands on the 1st of a month). */
export function runMonths(state: GameState, months: number, systems: readonly SimSystem[] = GROWTH_SYSTEMS): RunOutcome {
  const events: SimEvent[] = [];
  const changes = createWorldChange();
  for (let m = 0; m < months; m++) {
    do {
      const result = stepTick(state, [], systems);
      events.push(...result.events);
      mergeChanges(changes, result.changes);
    } while (!isMonthStart(state.tick));
  }
  return { events, changes };
}

/** Runs month by month (at most `limit`) until `done` holds; returns the months it took, or `limit + 1`. */
export function monthsUntil(state: GameState, done: () => boolean, limit = 60, systems = GROWTH_SYSTEMS): number {
  for (let m = 1; m <= limit; m++) {
    runMonths(state, 1, systems);
    if (done()) return m;
  }
  return limit + 1;
}

export function zoneBuildings(state: GameState): ZoneBuilding[] {
  return state.buildings.filter((b): b is ZoneBuilding => b.kind === 'R' || b.kind === 'C' || b.kind === 'I');
}

export function eventsOf<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): Extract<SimEvent, { kind: K }>[] {
  return events.filter((e): e is Extract<SimEvent, { kind: K }> => e.kind === kind);
}

export function notificationKeys(events: readonly SimEvent[]): string[] {
  return eventsOf(events, 'notification').map((e) => e.key);
}
