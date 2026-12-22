import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { LocalFireReport } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import { cloneRng, fork } from '../rng.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { INCIDENT_SALT, type GameState } from '../state.ts';
import { totalStoredMass } from '../world/waste-store.ts';
import { buildingDesirability, occupancyShare, occupantsOf } from './developers.ts';
import { firesAllowed, incidentsSystem } from './incidents.ts';
import { openMonthClose, stepTick, SYSTEMS } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';

const DAYS = BALANCE.time.daysPerMonth;

/**
 * 32×32 town without water (stage-1 houses at flammability 56: a hotspot) and without a fire station: three
 * rows of houses of stage `level` under the highway, a coal plant on it.
 */
function town(seed: number, level: 1 | 3 = 1): GameState {
  const state = blankGame();
  state.incidents.rng = fork(seed, INCIDENT_SALT);
  stampPlant(state);
  for (const y of [HIGHWAY_ROW + 1, HIGHWAY_ROW + 2, HIGHWAY_ROW + 3]) {
    for (let x = 3; x <= 26; x++) if (state.world.building[y * state.world.width + x] === 0) stampBuilding(state, { kind: 'R', x, y, stage: level });
  }
  recomputeUtilities(state);
  return state;
}

function fires(events: readonly SimEvent[]): LocalFireReport[] {
  return events.flatMap((e) => (e.kind === 'localFire' ? [e.fire] : []));
}

describe('the incidents step (ARCHITECTURE proto-3 §5 step 6)', () => {
  it('fires are off with the option off, on with it on', () => {
    const state = town(1);
    expect(firesAllowed(state)).toBe(true);
    state.options.localFires = false;
    expect(firesAllowed(state)).toBe(false);
  });

  it('keeps the month’s fires for step 7; with the option off draws nothing', () => {
    let found: GameState | null = null;
    for (let seed = 1; seed <= 200 && !found; seed++) {
      const probe = town(seed);
      const month = openMonthClose(probe);
      incidentsSystem.monthly!(probe, newContext(), month);
      if (month.fires.length > 0) found = probe;
    }
    expect(found).not.toBeNull();
    const off = town(3);
    off.options.localFires = false;
    const rng = cloneRng(off.incidents.rng);
    const month = openMonthClose(off);
    incidentsSystem.monthly!(off, newContext(), month);
    expect(month.fires).toEqual([]);
    expect(off.incidents.rng).toEqual(rng);
  });

  it('a fire at the end of the month keeps the service, the waste and the taxes of the month; the end figures show the loss', () => {
    // The full close: the first month with a damaging fire. Stage-3 houses without water: the town's own
    // residents, flammability 40 (R§§, research 05) × 1.25 — random fires only.
    const state = town(11, 3);
    for (const b of state.buildings) if (b.kind === 'R') b.waste = 2;
    let month: SimEvent[] = [];
    for (let m = 0; m < 240; m++) {
      month = [];
      for (let d = 0; d < DAYS; d++) month.push(...stepTick(state, [], SYSTEMS).events);
      if (fires(month).some((f) => f.outcome === 'damaged')) break;
    }
    const burnt = fires(month).filter((f) => f.outcome === 'damaged');
    expect(burnt.length).toBeGreaterThan(0);
    const report = state.economy.lastMonth!;
    let lost = 0;
    for (const f of burnt) {
      const b = state.buildingIndex.get(f.buildingId)!;
      expect(b).toMatchObject({ state: 'abandoned', abandonCause: 'fire' });
      lost += occupantsOf(b, occupancyShare(buildingDesirability(state, b))); // its occupants (P5-03, AP-55)
      expect(f.chance).toBeGreaterThan(0);
    }
    expect(report.populationForTaxes - report.populationEnd).toBe(lost);
    expect(report.population).toBe(report.populationEnd);
    expect(state.stats.population).toBe(report.populationEnd);
    // The waste report of the month was taken before the fire; moving the backlog to the street keeps the mass.
    const waste = month.find((e) => e.kind === 'wasteReport');
    expect(waste?.kind === 'wasteReport' && waste.report.storedEnd).toBe(totalStoredMass(state.buildings, state.waste));
  });
});
