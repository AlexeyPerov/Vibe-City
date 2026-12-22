import { describe, expect, it } from 'vitest';
import { deserialize, serialize } from '../../persistence/format.ts';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import type { SimEvent } from '../events.ts';
import { hashState } from '../hash.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { SERVICE_KINDS, STRIKE_DEPARTMENTS, type ServiceKind, type StrikeDepartment } from '../types.ts';
import { isMonthStart, monthIndexOf } from './clock.ts';
import { coverageSources } from './coverage-field.ts';
import { allocationGrade } from './service-allocation.ts';
import { allocateService, servicePlaces } from './services.ts';
import {
  fundingShortfall,
  gradeShortfall,
  placesGrade,
  placesGradeOf,
  strikeChance,
  strikeDraw,
  strikeInputs,
  updateStrikes,
  type StrikeInput,
} from './strikes.ts';
import { stepTick, SYSTEMS, type SimSystem } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';

const S = BALANCE.strikes;
const ROW = HIGHWAY_ROW + 1;
const MONTH = BALANCE.time.daysPerMonth;

/** A working town of `seed`: power, water, a police station by the highway and a row of houses. */
function town(seed: number): GameState {
  const state = blankGame();
  state.meta.seed = seed;
  stampPlant(state);
  stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
  stampPlaceable(state, 'police_station', 0, ROW);
  for (let x = 4; x < 20; x++) stampBuilding(state, { kind: 'R', x, y: ROW, stage: 2 });
  wire(state); // P4-01, P4-02: power lines and pipes, not the roads
  return state;
}

interface Closed {
  month: number;
  events: SimEvent[];
}

/** Runs the real systems through the next month close; the strike events of that close. */
function closeMonth(state: GameState, commands: Command[] = [], systems: readonly SimSystem[] = SYSTEMS): Closed {
  const month = monthIndexOf(state.tick);
  const events: SimEvent[] = [];
  events.push(...stepTick(state, commands, systems).events);
  while (!isMonthStart(state.tick)) events.push(...stepTick(state, [], systems).events);
  return { month, events: events.filter((e) => e.kind === 'strikeStarted' || e.kind === 'strikeEnded') };
}

function input(funding: number | null, grade = 5): StrikeInput {
  return { funding, grade };
}

/** All four services at full funding with the given override. */
function inputs(over: Partial<Record<StrikeDepartment, StrikeInput>>): Record<StrikeDepartment, StrikeInput> {
  const out = {} as Record<StrikeDepartment, StrikeInput>;
  for (const s of STRIKE_DEPARTMENTS) out[s] = over[s] ?? input(null);
  return out;
}

describe('strike chance (AP-04)', () => {
  it('none at 100 % or a full grade; grows as funding or the grade fall: 10 % a month at 50 %', () => {
    expect(strikeChance(fundingShortfall(100))).toBe(0);
    expect(strikeChance(fundingShortfall(120))).toBe(0);
    expect(strikeChance(fundingShortfall(50))).toBeCloseTo(0.1, 12);
    expect(strikeChance(fundingShortfall(0))).toBeCloseTo(S.chance, 12);
    expect(strikeChance(gradeShortfall(5))).toBe(0);
    expect(strikeChance(gradeShortfall(2.5))).toBeCloseTo(0.1, 12);
    let last = -1;
    for (let f = 100; f >= 0; f -= 5) {
      const p = strikeChance(fundingShortfall(f));
      expect(p).toBeGreaterThanOrEqual(last);
      last = p;
    }
  });

  it('the places grade: 5 of 5 with a place for every user, less in proportion', () => {
    expect(placesGrade(500, 0)).toBe(5);
    expect(placesGrade(500, 500)).toBe(5);
    expect(placesGrade(800, 500)).toBe(5);
    expect(placesGrade(400, 500)).toBe(4);
    expect(placesGrade(0, 500)).toBe(0);
  });

  it('the draw is a stream of its own: by seed, month and service, never the simulation RNG', () => {
    const state = town(7);
    const rng = [...state.rng];
    const incidents = [...state.incidents.rng];
    const draws = SERVICE_KINDS.map((s) => strikeDraw(7, 3, s));
    expect(SERVICE_KINDS.map((s) => strikeDraw(7, 3, s))).toEqual(draws);
    expect(new Set(draws).size).toBe(4);
    expect(strikeDraw(8, 3, 'police')).not.toBe(draws[0]);
    expect(strikeDraw(7, 4, 'police')).not.toBe(draws[0]);
    applyDepartmentFunding(state, 'police', 0);
    state.tick = MONTH - 1;
    updateStrikes(state, strikeInputs(state));
    expect(state.rng).toEqual(rng);
    expect(state.incidents.rng).toEqual(incidents);
  });

  it('PLAN §6: police at 50 % for 24 months strike on at least 3 of seeds 1–5; at 100 % on none', () => {
    const struck = (seed: number, funding: number): boolean => {
      const state = town(seed);
      applyDepartmentFunding(state, 'police', funding);
      for (let m = 0; m < 24; m++) {
        state.tick = m * MONTH + MONTH - 1;
        if (updateStrikes(state, strikeInputs(state)).some((c) => c.change === 'started')) return true;
      }
      return false;
    };
    const seeds = [1, 2, 3, 4, 5];
    expect(seeds.filter((s) => struck(s, 50)).length).toBeGreaterThanOrEqual(3);
    expect(seeds.filter((s) => struck(s, 100))).toEqual([]);
    expect(seeds.filter((s) => struck(s, 120))).toEqual([]);
  });
});

describe('a police strike (K04)', () => {
  it('police at 50 % on seed 2: starts at the close of month 4, works at 20 %, ends after 18 months', () => {
    const state = town(2);
    run(state, { type: 'setFunding', department: 'police', level: 50 });
    const nominal = placeableSpec('police_station').strength;
    let started: Closed | null = null;
    for (let m = 0; m < 6 && !started; m++) {
      const closed = closeMonth(state);
      if (closed.events.length > 0) started = closed;
    }
    expect(started).toEqual({ month: 4, events: [{ kind: 'strikeStarted', service: 'police', untilTick: 5 * MONTH + S.months * MONTH }] });
    expect(state.economy.strikes.police).toEqual({ untilTick: 23 * MONTH });
    // Its field (P3-05): strength and radius at 50 % funding, of which the strike leaves 20 %.
    const source = coverageSources(state, 'police')[0]!;
    expect(source.strength).toBeCloseTo(nominal * 0.5 * 0.2, 10);
    expect(source.radius).toBeCloseTo(placeableSpec('police_station').radius * 0.5 * 0.2, 10);
    // Still at 50 %: it lasts its full term and ends at the close of month 22 (18 closes later).
    const ended: Closed[] = [];
    for (let m = 5; m <= 22; m++) {
      const closed = closeMonth(state);
      if (closed.events.length > 0) ended.push(closed);
    }
    expect(ended).toEqual([{ month: 22, events: [{ kind: 'strikeEnded', service: 'police', reason: 'expired' }] }]);
    expect(state.economy.strikes.police).toBeNull();
    expect(coverageSources(state, 'police')[0]!.strength).toBe(nominal * 0.5);
  });

  it('ends at the next close once the mean funding is back to 90 %; 85 % is not enough', () => {
    const state = town(2);
    stampPlaceable(state, 'police_station', 0, ROW + 3, { funding: 100 });
    applyDepartmentFunding(state, 'police', 50);
    state.economy.strikes.police = { untilTick: 999 * MONTH };
    expect(closeMonth(state, [{ type: 'setFunding', department: 'police', level: 85 }]).events).toEqual([]);
    expect(state.economy.strikes.police).not.toBeNull();
    // One station at 100, the other at 80: the mean is 90.
    const [first] = state.buildings.filter((b) => b.kind === 'police_station');
    const closed = closeMonth(state, [
      { type: 'setFunding', department: 'police', level: 100 },
      { type: 'setBuildingFunding', id: first!.id, funding: 80 },
    ]);
    expect(closed.events).toEqual([{ kind: 'strikeEnded', service: 'police', reason: 'recovered' }]);
  });

  it('nothing to strike without a finished building; a strike ends when the last one goes', () => {
    const state = blankGame();
    applyDepartmentFunding(state, 'fire', 0);
    stampPlaceable(state, 'fire_station', 2, 10, { state: 'construction', readyAt: 9999 });
    for (let m = 0; m < 12; m++) {
      state.tick = m * MONTH + MONTH - 1;
      expect(updateStrikes(state, strikeInputs(state))).toEqual([]);
    }
    state.economy.strikes.fire = { untilTick: 999 * MONTH };
    expect(updateStrikes(state, strikeInputs(state))).toEqual([{ service: 'fire', change: 'ended', reason: 'no_buildings' }]);
  });

  it('a strike that ends does not restart at the same close', () => {
    const state = blankGame();
    state.tick = MONTH - 1;
    state.economy.strikes.police = { untilTick: MONTH };
    const changes = updateStrikes(state, inputs({ police: input(0) }));
    expect(changes).toEqual([{ service: 'police', change: 'ended', reason: 'expired' }]);
    expect(state.economy.strikes.police).toBeNull();
  });
});

describe('schools and health strike over the places grade', () => {
  it('a grade below 5 draws a chance; a strike ends at a grade of 4, not by funding', () => {
    const state = blankGame();
    const changes: string[] = [];
    for (let m = 0; m < 60 && !state.economy.strikes.education; m++) {
      state.tick = m * MONTH + MONTH - 1;
      for (const c of updateStrikes(state, inputs({ education: input(100, 1) }))) changes.push(`${m}:${c.change}`);
    }
    expect(changes).toHaveLength(1);
    expect(state.economy.strikes.education).not.toBeNull();
    // Funding alone does not end it.
    expect(updateStrikes(state, inputs({ education: input(120, 3.9) }))).toEqual([]);
    expect(updateStrikes(state, inputs({ education: input(50, 4) }))).toEqual([{ service: 'education', change: 'ended', reason: 'recovered' }]);
    // A full grade never strikes, whatever the funding.
    const calm = blankGame();
    for (let m = 0; m < 60; m++) {
      calm.tick = m * MONTH + MONTH - 1;
      expect(updateStrikes(calm, inputs({ health: input(10, 5) }))).toEqual([]);
    }
  });

  it('the grade (P3-07): places of the working buildings at their funding, without the strike, over their users', () => {
    const state = blankGame({ funds: 1_000_000 });
    const school = stampPlaceable(state, 'primary_school', 0, ROW);
    // Stage-6 homes of 35 residents (AP-47): 6 pupils each, 360 in all.
    for (let x = 2; x < 32; x++) {
      stampBuilding(state, { kind: 'R', x, y: ROW, stage: 6 });
      stampBuilding(state, { kind: 'R', x, y: ROW + 1, stage: 6 });
    }
    run(state, { type: 'setBuildingFunding', id: school.id, funding: 20 });
    const a = allocateService(state, 'education');
    const load = allocationGrade(a);
    expect(load.places).toBe(servicePlaces('primary_school', 20));
    const inReach = a.consumers.filter((c) => c.gap === 'none' || c.gap === 'over_capacity').reduce((n, c) => n + c.demand, 0);
    expect(load.users).toBe(inReach);
    expect(load.users).toBeGreaterThan(load.places);
    const grade = placesGradeOf(state, 'education');
    expect(grade).toBeCloseTo(placesGrade(load.places, load.users), 12);
    expect(grade).toBe(load.grade);
    expect(grade).toBeLessThan(5);
    // The strike inputs read it (no interim estimate any more).
    expect(strikeInputs(state).education.grade).toBe(grade);
    // A strike does not lower its own grade; funding does.
    state.economy.strikes.education = { untilTick: 999 * MONTH };
    expect(placesGradeOf(state, 'education')).toBeCloseTo(grade, 12);
    school.funding = 10;
    expect(placesGradeOf(state, 'education')).toBeLessThan(grade);
    school.funding = 100;
    expect(placesGradeOf(state, 'education')).toBe(5);
  });

  it('an overcrowded clinic strikes in a closing city and ends the strike once it is relieved (grade ≥ 4)', () => {
    const state = blankGame({ funds: 1_000_000 });
    state.meta.seed = 3;
    stampPlant(state);
    stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
    const clinic = stampPlaceable(state, 'clinic', 0, ROW);
    for (let x = 2; x < 26; x++) for (let y = ROW; y < ROW + 3; y++) stampBuilding(state, { kind: 'R', x, y, stage: 6 });
    wire(state); // P4-01, P4-02: power lines and pipes, not the roads
    // Staff at 10 %: 50 places for the patients of ~70 homes (4 each of 35 residents, AP-47) — a grade near 1, a
    // strike likely soon.
    run(state, { type: 'setBuildingFunding', id: clinic.id, funding: 10 });
    expect(placesGradeOf(state, 'health')).toBeLessThan(1);
    let started = -1;
    // Without growth: the stamped homes stay (P5-03: with no jobs their type is not wanted, and some would be abandoned).
    const still = SYSTEMS.filter((sys) => sys.name !== 'growth');
    for (let m = 0; m < 60 && started < 0; m++) if (closeMonth(state, [], still).events.some((e) => e.kind === 'strikeStarted')) started = m;
    expect(started).toBeGreaterThanOrEqual(0);
    expect(state.economy.strikes.health).not.toBeNull();
    // Full staff funding: 500 places for them, the grade is 5 again and the strike ends at the next close.
    clinic.funding = 100;
    expect(placesGradeOf(state, 'health')).toBe(5);
    expect(closeMonth(state).events).toEqual([{ kind: 'strikeEnded', service: 'health', reason: 'recovered' }]);
  });
});

describe('determinism and saves (K04)', () => {
  /** Runs `months` closes with the same commands; the strike events and hashes by month. */
  function history(state: GameState, months: number): string[] {
    const out: string[] = [];
    for (let m = 0; m < months; m++) {
      const closed = closeMonth(state);
      out.push(`${closed.month}:${hashState(state)}:${closed.events.map((e) => e.kind).join(',')}`);
    }
    return out;
  }

  it('the same seed and commands give the same strikes', () => {
    const a = town(4);
    const b = town(4);
    for (const s of [a, b]) {
      run(s, { type: 'setFunding', department: 'police', level: 30 });
      run(s, { type: 'setFunding', department: 'fire', level: 40 });
    }
    stampPlaceable(a, 'fire_station', 0, ROW + 3);
    stampPlaceable(b, 'fire_station', 0, ROW + 3);
    const ha = history(a, 30);
    expect(history(b, 30)).toEqual(ha);
    expect(ha.some((h) => h.endsWith('strikeStarted'))).toBe(true);
  });

  it('a save and load in the middle of a strike changes nothing that follows', () => {
    const state = town(2);
    run(state, { type: 'setFunding', department: 'police', level: 50 });
    while (!state.economy.strikes.police) closeMonth(state);
    closeMonth(state);
    const strike = state.economy.strikes.police;
    expect(strike).not.toBeNull();
    const loaded = deserialize(JSON.parse(JSON.stringify(serialize(state, ''))));
    expect(loaded.economy.strikes).toEqual(state.economy.strikes);
    expect(loaded.buildings.map((b) => [b.funding, b.fleetFunding])).toEqual(state.buildings.map((b) => [b.funding, b.fleetFunding]));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(history(loaded, 24)).toEqual(history(state, 24));
  });
});
