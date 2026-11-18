// HISTORICAL since proto-3 (DECISIONS proto-3 P3-D11): excluded from `npm test` (vite.config.ts), run with
// `HISTORICAL=1 npm test -- tools/balance`; P3-15 replaces it with the proto-3 targets.
// Balance goals of GAME_DESIGN §10 of the first prototype, played by the autoplayer on 64×64 maps with
// seeds 1–5 (T16); they still hold under proto-2. The proto-2 targets of PLAN §6 are checked in
// balance-proto2.scenario.test.ts. Every run is a pure function of (strategy, seed, months), so runs
// are shared between the checks.

import { describe, expect, it } from 'vitest';
import { hashState } from '../src/core/hash.ts';
import type { Command } from '../src/core/rules/commands.ts';
import { stepTick } from '../src/core/sim/tick.ts';
import { createNewGame, type GameState, type StageCounts } from '../src/core/state.ts';
import { ZONE_KEYS, ZoneType } from '../src/core/types.ts';
import type { Building } from '../src/core/world/buildings.ts';
import { Autoplayer, type MonthRecord } from './autoplayer.ts';
import { createStrategy, type StrategyName } from './strategies/index.ts';

const SEEDS = [1, 2, 3, 4, 5];
const runs = new Map<string, Autoplayer>();

/** The autoplayer after `years` years of `strategy` on `seed` (longer runs are reused for shorter questions). */
function play(strategy: StrategyName, seed: number, years: number): Autoplayer {
  const key = `${strategy}:${seed}`;
  let player = runs.get(key);
  if (!player) {
    player = new Autoplayer({ seed, strategy: createStrategy(strategy) });
    runs.set(key, player);
  }
  if (player.months.length < years * 12) player.runMonths(years * 12 - player.months.length);
  return player;
}

function population(player: Autoplayer, year: number): number {
  const record = player.endOfYear(year);
  if (!record) throw new Error(`year ${year} not played`);
  return record.population;
}

function longestRun(months: readonly MonthRecord[], bad: (m: MonthRecord) => boolean): number {
  let run = 0;
  let longest = 0;
  for (const m of months) {
    run = bad(m) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

function countFrom(levels: MonthRecord['buildingsByLevel'], stages: readonly (keyof StageCounts)[]): number {
  return ZONE_KEYS.reduce((sum, z) => sum + stages.reduce((s, k) => s + levels[z][k], 0), 0);
}

/** Stage of an R building for averages: 1–3, a 2×2 counts as 4. */
function stageValue(b: Building): number {
  return b.w > 1 ? 4 : b.level;
}

/** Chebyshev gap between two footprints (0: touching or overlapping). */
function gap(a: Building, b: Building): number {
  const dx = Math.max(a.x - (b.x + b.w - 1), b.x - (a.x + a.w - 1), 0);
  const dy = Math.max(a.y - (b.y + b.h - 1), b.y - (a.y + a.h - 1), 0);
  return Math.max(dx, dy);
}

function zonedLots(state: GameState): Record<'R' | 'C' | 'I', number> {
  const out = { R: 0, C: 0, I: 0 };
  for (const z of state.world.zone) {
    if (z === ZoneType.R) out.R += 1;
    else if (z === ZoneType.C) out.C += 1;
    else if (z === ZoneType.I) out.I += 1;
  }
  return out;
}

describe.each(SEEDS)('GAME_DESIGN §10, 64×64, seed %i', (seed) => {
  it('reasonable play: P ≥ 500 by year 2, ≥ 3 000 by year 6, ≥ 6 000 by year 12; no long stretch in the red', () => {
    const city = play('reasonable', seed, 12);
    expect(population(city, 2)).toBeGreaterThanOrEqual(500);
    expect(population(city, 6)).toBeGreaterThanOrEqual(3000);
    expect(population(city, 12)).toBeGreaterThanOrEqual(6000);
    expect(longestRun(city.months, (m) => m.funds < 0)).toBe(0);
    expect(longestRun(city.months, (m) => m.net < 0)).toBeLessThanOrEqual(6);
    // A city a player can read: every stage and merged 2×2 buildings, zoned close to 50:20:30.
    const levels = city.endOfYear(12)!.buildingsByLevel;
    for (const z of ZONE_KEYS) for (const k of [1, 2, 3] as const) expect(levels[z][k], `${z} stage ${k}`).toBeGreaterThan(0);
    expect(levels.R.big + levels.C.big + levels.I.big).toBeGreaterThan(0);
    const lots = zonedLots(city.state);
    const total = lots.R + lots.C + lots.I;
    expect(Math.abs(lots.R / total - 0.5)).toBeLessThan(0.1);
    expect(Math.abs(lots.C / total - 0.2)).toBeLessThan(0.1);
    expect(Math.abs(lots.I / total - 0.3)).toBeLessThan(0.1);
  });

  it('taxes 15%: P in year 8 is at most half of the city at 7%', () => {
    expect(population(play('high-tax', seed, 8), 8)).toBeLessThanOrEqual(0.5 * population(play('reasonable', seed, 8), 8));
  });

  it('taxes 0%: grows faster at first, the monthly balance is negative after year 3', () => {
    const free = play('zero-tax', seed, 6);
    const taxed = play('reasonable', seed, 6);
    expect(population(free, 2)).toBeGreaterThan(population(taxed, 2));
    // Back since P2-12: the planner zones cheaper `medium` blocks until there is water, so the town
    // without taxes stays ahead through year 3 again (P2-01 had dropped this check).
    expect(population(free, 3)).toBeGreaterThan(population(taxed, 3));
    const after = free.months.slice(36, 72);
    expect(after).toHaveLength(36);
    for (const m of after) expect(m.net, m.date).toBeLessThan(0);
  });

  it('no power plant: no building above stage 1, P levels off at no more than 1 500', () => {
    const town = play('no-power', seed, 12);
    for (const m of town.months) {
      expect(countFrom(m.buildingsByLevel, [2, 3, 'big']), m.date).toBe(0);
      expect(m.population, m.date).toBeLessThanOrEqual(1500);
    }
    const lastYears = town.months.slice(-36).map((m) => m.population);
    expect(Math.max(...lastYears) - Math.min(...lastYears)).toBeLessThanOrEqual(0.1 * Math.max(...lastYears));
  });

  it('no water pump: stage 2 but no stage 3 and no 2×2', () => {
    const town = play('no-water', seed, 12);
    for (const m of town.months) expect(countFrom(m.buildingsByLevel, [3, 'big']), m.date).toBe(0);
    expect(countFrom(town.endOfYear(12)!.buildingsByLevel, [2])).toBeGreaterThan(0);
  });

  it('districts cut off from the highway: zones but no buildings', () => {
    const town = play('disconnected', seed, 3);
    const lots = zonedLots(town.state);
    expect(lots.R + lots.C + lots.I).toBeGreaterThan(100);
    expect(town.state.buildings.filter((b) => b.kind === 'R' || b.kind === 'C' || b.kind === 'I')).toEqual([]);
    for (const m of town.months) expect(m.population).toBe(0);
  });

  it('twice as much commerce as housing: C demand below zero for three years, shops abandoned', () => {
    const town = play('overzone-c', seed, 3);
    const lots = zonedLots(town.state);
    expect(lots.C / lots.R).toBeGreaterThan(1.4); // 2:1 kept in whole blocks
    const firstYears = town.months.slice(0, 36);
    expect(firstYears.filter((m) => m.demand.C < 0).length).toBeGreaterThanOrEqual(33);
    expect(Math.max(...firstYears.map((m) => m.abandoned.C))).toBeGreaterThanOrEqual(3);
    // The same player with the usual mix loses no shops to demand (local fires, P2-06, are another cause).
    expect(play('reasonable', seed, 3).months.slice(0, 36).every((m) => m.abandoned.C === m.burned.C)).toBe(true);
  });

  it('homes within 3 tiles of industry have a lower average stage than homes away from it', () => {
    const { state } = play('industry-next-to-homes', seed, 12);
    const industry = state.buildings.filter((b) => b.kind === 'I' && b.state === 'active');
    const near: number[] = [];
    const far: number[] = [];
    for (const b of state.buildings) {
      if (b.kind !== 'R' || b.state !== 'active') continue;
      (industry.some((i) => gap(b, i) <= 3) ? near : far).push(stageValue(b));
    }
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(near.length).toBeGreaterThan(30);
    expect(far.length).toBeGreaterThan(30);
    expect(mean(near)).toBeLessThan(mean(far) - 0.3);
  });

  it('determinism: same seed and commands give the same hash after 10 years', () => {
    const a = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
    a.runYears(10);
    const b = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
    b.runYears(10);
    expect(hashState(b.state)).toBe(hashState(a.state));
    // The autoplayer only issues commands: replaying its log on a fresh game reproduces the city.
    const replay = createNewGame({ seed, size: 64, createdAt: a.state.meta.createdAt });
    const byTick = new Map<number, Command[]>();
    for (const { tick, cmd } of a.session.commandLog) byTick.set(tick, [...(byTick.get(tick) ?? []), cmd]);
    while (replay.tick < a.state.tick) stepTick(replay, byTick.get(replay.tick) ?? []);
    expect(hashState(replay)).toBe(hashState(a.state));
    const other = new Autoplayer({ seed: seed + 100, strategy: createStrategy('reasonable') });
    other.runYears(10);
    expect(hashState(other.state)).not.toBe(hashState(a.state));
  });
});
