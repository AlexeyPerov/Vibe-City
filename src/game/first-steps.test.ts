import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampPlaceable } from '../core/rules/test-helpers.ts';
import { createNewGame, type GameState } from '../core/state.ts';
import { deserialize, parseSaveText } from '../persistence/format.ts';
import {
  allStepsDone,
  CITY_STEP_IDS,
  cityStepsDone,
  FIRST_STEP_IDS,
  firstStepsProgress,
  nextStep,
  type FirstStepsProgress,
} from './first-steps.ts';

const RADIUS = BALANCE.roads.accessRadius;

function ok(state: GameState, cmd: Parameters<typeof run>[1]): void {
  const { result } = run(state, cmd);
  if (!result.ok) throw new Error(`${cmd.type}: ${JSON.stringify(result.issues)}`);
}

/** A street down column 10 from the highway (row 4) to row 14. */
function street(state: GameState): void {
  ok(state, { type: 'buildRoad', path: Array.from({ length: 11 }, (_, k) => ({ x: 10, y: HIGHWAY_ROW + k })) });
}

const done = (p: FirstStepsProgress) => FIRST_STEP_IDS.filter((id) => p[id]);

const fixture = (name: string): GameState =>
  deserialize(parseSaveText(readFileSync(new URL(`../../fixtures/saves/${name}.json`, import.meta.url), 'utf8')));

describe('firstStepsProgress (P2-D49)', () => {
  it('a new city has done nothing; the clock step is the session speed', () => {
    const state = createNewGame({ seed: 7, size: 64 });
    expect(done(firstStepsProgress(state, 0))).toEqual([]);
    expect(done(firstStepsProgress(state, 1))).toEqual(['clock']);
    expect(done(firstStepsProgress(state, 3))).toEqual(['clock']);
  });

  it('a street counts only when it is connected to the highway; the highway alone does not', () => {
    const state = blankGame();
    expect(firstStepsProgress(state, 0).road).toBe(false);
    // An island: a road far from the highway.
    ok(state, { type: 'buildRoad', path: [{ x: 20, y: 20 }, { x: 21, y: 20 }, { x: 22, y: 20 }] });
    expect(firstStepsProgress(state, 0).road).toBe(false);
    street(state);
    expect(firstStepsProgress(state, 0).road).toBe(true);
  });

  it('zones count only within reach of a connected road (the highway counts), in any order', () => {
    const state = blankGame();
    // Out of reach of everything: neither homes nor jobs.
    ok(state, { type: 'zone', rect: { x: 2, y: 20, w: 2, h: 2 }, zone: 'R' });
    ok(state, { type: 'zone', rect: { x: 2, y: 26, w: 2, h: 2 }, zone: 'I' });
    expect(firstStepsProgress(state, 0)).toMatchObject({ homes: false, jobs: false });
    // Next to the highway, before any street: homes is done, the road step is not.
    ok(state, { type: 'zone', rect: { x: 20, y: HIGHWAY_ROW + 1, w: 2, h: 2 }, zone: 'R' });
    expect(firstStepsProgress(state, 0)).toMatchObject({ road: false, homes: true, jobs: false });
    // Commercial by the street, at the edge of its reach.
    street(state);
    ok(state, { type: 'zone', rect: { x: 10 + RADIUS, y: 12, w: 1, h: 1 }, zone: 'C' });
    expect(firstStepsProgress(state, 0)).toMatchObject({ road: true, homes: true, jobs: true });
  });

  it('industry alone is enough for jobs', () => {
    const state = blankGame();
    street(state);
    ok(state, { type: 'zone', rect: { x: 11, y: 8, w: 2, h: 2 }, zone: 'I' });
    expect(firstStepsProgress(state, 0)).toMatchObject({ homes: false, jobs: true });
  });

  it('power counts once a zoned lot is in a powered grid (P4-01); water once one is watered by a working pump (P4-02)', () => {
    const state = blankGame();
    street(state);
    ok(state, { type: 'zone', rect: { x: 24, y: HIGHWAY_ROW + 1, w: 2, h: 2 }, zone: 'R' }); // by the highway
    // A plant by the street (11..14, 16..19), 10 tiles from the zone: it works, but no lot has power yet.
    ok(state, { type: 'placeBuilding', kind: 'coal_plant', x: 11, y: 16 });
    stampPlaceable(state, 'water_pump', 28, 28);
    expect(state.stats.powerSupply).toBeGreaterThan(0);
    expect(firstStepsProgress(state, 0)).toMatchObject({ power: false, water: false });
    // Connected by a line: the step is done.
    const east = Array.from({ length: 7 }, (_, k) => ({ x: 15 + k, y: 16 }));
    const north = Array.from({ length: 8 }, (_, k) => ({ x: 21, y: 15 - k }));
    ok(state, { type: 'buildPowerLine', path: [...east, ...north] });
    expect(firstStepsProgress(state, 0)).toMatchObject({ power: true, water: false });
    // A pump 3 tiles from the homes, in their power grid: it waters the zone around itself (P4-02).
    ok(state, { type: 'placeBuilding', kind: 'water_pump', x: 22, y: HIGHWAY_ROW + 1 });
    expect(firstStepsProgress(state, 0)).toMatchObject({ power: true, water: true });
  });

  it('any power plant and any water building count, not just the toolbar ones (P3-00)', () => {
    const state = blankGame();
    street(state);
    ok(state, { type: 'zone', rect: { x: 11, y: 14, w: 2, h: 2 }, zone: 'R' });
    ok(state, { type: 'placeBuilding', kind: 'wind_turbine', x: 11, y: 10 }); // 4 tiles from the zone: one grid
    expect(firstStepsProgress(state, 0)).toMatchObject({ power: true, water: false });
    ok(state, { type: 'placeBuilding', kind: 'water_tower', x: 9, y: 10 });
    expect(firstStepsProgress(state, 0)).toMatchObject({ power: true, water: true });
  });

  it('a step undone opens again: the street bulldozed takes its zones out of reach too', () => {
    const state = blankGame();
    street(state);
    ok(state, { type: 'zone', rect: { x: 11, y: 12, w: 2, h: 2 }, zone: 'R' });
    expect(firstStepsProgress(state, 0)).toMatchObject({ road: true, homes: true });
    ok(state, { type: 'bulldoze', rect: { x: 10, y: HIGHWAY_ROW + 1, w: 1, h: 10 } });
    expect(firstStepsProgress(state, 0)).toMatchObject({ road: false, homes: false });
  });

  it('every city step of a grown city is done as soon as it loads; the clock follows the speed', () => {
    for (const name of ['demo-64', 'e2e-start', 'stress-128']) {
      const paused = firstStepsProgress(fixture(name), 0);
      expect(cityStepsDone(paused), name).toBe(true);
      expect(paused.clock).toBe(false);
      expect(nextStep(paused)).toBe('clock');
      expect(allStepsDone(firstStepsProgress(fixture(name), 1))).toBe(true);
    }
  });

  it('nextStep follows the checklist order, whatever was done first', () => {
    const none = Object.fromEntries(FIRST_STEP_IDS.map((id) => [id, false])) as FirstStepsProgress;
    expect(nextStep(none)).toBe('road');
    expect(nextStep({ ...none, road: true, power: true, clock: true })).toBe('homes');
    expect(nextStep({ ...none, road: true, homes: true, jobs: true })).toBe('power');
    const city = Object.fromEntries(CITY_STEP_IDS.map((id) => [id, true]));
    expect(cityStepsDone({ ...none, ...city })).toBe(true);
    expect(allStepsDone({ ...none, ...city })).toBe(false);
    expect(nextStep({ ...none, ...city, clock: true })).toBeNull();
  });
});
