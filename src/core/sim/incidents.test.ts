import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import type { LocalFireReport } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import { hashState } from '../hash.ts';
import { cloneRng, fork } from '../rng.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding } from '../rules/test-helpers.ts';
import { INCIDENT_SALT, type GameState } from '../state.ts';
import { totalStoredMass } from '../world/waste-store.ts';
import { adaptationFrom } from './adaptation.ts';
import { capacityOf } from './economy.ts';
import { damageChance, fireChance, firesAllowed, incidentsSystem, localFireMonthly } from './incidents.ts';
import { allocateServices } from './services.ts';
import { cityRisks, servicesSystem, socialSystem } from './social.ts';
import { penaltyRamp, shortageFactor } from './social-field.ts';
import { stepTick, SYSTEMS, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';
import { wasteSystem } from './waste.ts';

const I = BALANCE.incidents;
const RAMP = BALANCE.social.effects.penaltyRamp;
const DAYS = BALANCE.time.daysPerMonth;
const ROWS = [HIGHWAY_ROW + 1, HIGHWAY_ROW + 2, HIGHWAY_ROW + 3];
/** The close without growth and economy: the houses stay what they are, only fires change them. */
const CLOSE: SimSystem[] = [utilitiesSystem, servicesSystem, wasteSystem, socialSystem, incidentsSystem];

/**
 * 32×32 town: a power plant and a pump on the highway, three rows of houses of stage `level` under it at
 * x 3..26 (all with road access), optionally a fire station in the middle of them (radius 12 covers
 * every house). The fire chance reads the population of the last close (`stats`, the ramp of P2-D56):
 * `population` stands for it — the close of `CLOSE` has no stats step, so it stays.
 */
function town(seed: number, station: boolean, population: number = RAMP.to, level: 1 | 3 = 1): GameState {
  const state = blankGame();
  state.incidents.rng = fork(seed, INCIDENT_SALT);
  stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  if (station) stampBuilding(state, { kind: 'fire_station', x: 14, y: ROWS[0]!, w: 2, h: 2 });
  for (const y of ROWS) {
    for (let x = 3; x <= 26; x++) if (state.world.building[y * state.world.width + x] === 0) stampBuilding(state, { kind: 'R', x, y, level });
  }
  recomputeUtilities(state);
  state.stats.population = population;
  return state;
}

/** Sum of fire risk of the town's active R/C/I now. */
function totalRisk(state: GameState): number {
  return cityRisks(state, allocateServices(state)).reduce((sum, r) => sum + r.fireRisk, 0);
}

/**
 * The first fire of one month in `town(3, false, population)` over the incident streams 0..399
 * (deterministic), with the town's risk sum; `prepare` adjusts each copy first.
 */
function someFire(population: number, prepare?: (state: GameState) => void): { fire: LocalFireReport; total: number; state: GameState } {
  for (let k = 0; k < 400; k++) {
    const state = town(3, false, population);
    prepare?.(state);
    state.incidents.rng = fork(k, INCIDENT_SALT);
    const services = allocateServices(state);
    const risks = cityRisks(state, services);
    const fire = localFireMonthly(state, newContext(), risks, services);
    if (fire) return { fire, total: risks.reduce((sum, r) => sum + r.fireRisk, 0), state };
  }
  throw new Error('someFire: no fire in 400 streams');
}

function fires(events: readonly SimEvent[]): LocalFireReport[] {
  return events.flatMap((e) => (e.kind === 'localFire' ? [e.fire] : []));
}

/** Closes `months` months with `systems`; the fires of each month. */
function playMonths(state: GameState, months: number, systems: readonly SimSystem[] = CLOSE): LocalFireReport[][] {
  const out: LocalFireReport[][] = [];
  for (let m = 0; m < months; m++) {
    const events: SimEvent[] = [];
    for (let d = 0; d < DAYS; d++) events.push(...stepTick(state, [], systems).events);
    out.push(fires(events));
  }
  return out;
}

describe('chances (GAME_DESIGN §3.4)', () => {
  it('the city chance grows with the sum of fire risk and is capped; coverage lowers the chance of damage', () => {
    expect(fireChance(0, 1)).toBe(0);
    expect(fireChance(1000, 1)).toBeCloseTo(I.chancePerRiskPoint * 1000);
    expect(fireChance(1e9, 1)).toBe(I.monthlyCap);
    expect(damageChance(0)).toBe(I.damage.base);
    expect(damageChance(1)).toBeCloseTo(I.damage.base * (1 - I.damage.coveredReduction));
    expect(damageChance(5)).toBe(damageChance(1));
  });

  it('the population ramp scales the capped chance: none below it, a share on it, all of it above (P2-D56)', () => {
    // The factor multiplies the capped chance: a big town halfway up the ramp has half the cap.
    expect(fireChance(1e9, 0)).toBe(0);
    expect(fireChance(1e9, 0.5)).toBeCloseTo(I.monthlyCap / 2);
    expect(fireChance(1000, 0.25)).toBeCloseTo(I.chancePerRiskPoint * 1000 * 0.25);
    expect(fireChance(1000, 7)).toBe(fireChance(1000, 1));
    // The month close's factor is the shortage factor of services: the same ramp, not a copy.
    const state = town(1, false);
    for (const [population, factor] of [[0, 0], [RAMP.from, 0], [(RAMP.from + RAMP.to) / 2, 0.5], [RAMP.to, 1], [RAMP.to * 4, 1]] as const) {
      state.stats.population = population;
      expect(shortageFactor(state)).toBeCloseTo(factor);
      expect(penaltyRamp(population)).toBeCloseTo(factor);
    }
  });

  it('fires are off with the option off and during the v1 adaptation, on after it', () => {
    const state = town(1, false);
    expect(firesAllowed(state)).toBe(true);
    state.options.localFires = false;
    expect(firesAllowed(state)).toBe(false);
    state.options.localFires = true;
    state.adaptation = adaptationFrom(state.tick);
    expect(firesAllowed(state)).toBe(false);
    state.tick = state.adaptation.endTick;
    expect(firesAllowed(state)).toBe(true);
  });
});

describe('local fires in a town (P2-06)', () => {
  it('at most one a month, only in active R/C/I, from the incident stream alone; repeats give one hash', () => {
    const play = (): { hash: string; months: LocalFireReport[][]; growthRng: GameState['rng'] } => {
      const state = town(7, false);
      const months = playMonths(state, 60);
      return { hash: hashState(state), months, growthRng: state.rng };
    };
    const a = play();
    expect(a.months.every((m) => m.length <= 1)).toBe(true);
    expect(a.months.flat().length).toBeGreaterThan(0);
    // The growth RNG never moves for a fire.
    expect(a.growthRng).toEqual(town(7, false).rng);
    const b = play();
    expect(b.hash).toBe(a.hash);
    expect(b.months).toEqual(a.months);
  });

  it('with the option off no building burns and the incident stream does not move', () => {
    const state = town(7, false);
    state.options.localFires = false;
    const rng = cloneRng(state.incidents.rng);
    expect(playMonths(state, 60).flat()).toEqual([]);
    expect(state.incidents.rng).toEqual(rng);
    expect(state.buildings.every((b) => b.state === 'active' && b.abandonCause === 'none')).toBe(true);
  });

  it('a town below the population ramp has no fires and no draws, risk or not (P2-D56)', () => {
    for (const population of [0, 576, RAMP.from]) {
      const state = town(7, false, population);
      expect(fireChance(totalRisk(state), 1)).toBeGreaterThan(0.05); // what it would be at full strength
      const rng = cloneRng(state.incidents.rng);
      expect(playMonths(state, 60).flat()).toEqual([]);
      expect(state.incidents.rng).toEqual(rng);
      expect(state.buildings.every((b) => b.state === 'active' && b.abandonCause === 'none')).toBe(true);
    }
  });

  it('on the ramp a fire is drawn with its share of the full chance; fewer fires than at full strength (seeds 1–20, 36 months)', () => {
    const quarter = RAMP.from + (RAMP.to - RAMP.from) / 4;
    for (const [population, factor] of [[quarter, 0.25], [RAMP.to, 1], [RAMP.to * 3, 1]] as const) {
      const { fire, total } = someFire(population);
      expect(fire.chance).toBeCloseTo(fireChance(total, 1) * factor, 12);
    }
    let firesFull = 0;
    let firesQuarter = 0;
    for (let seed = 1; seed <= 20; seed++) {
      firesFull += playMonths(town(seed, false), 36).flat().length;
      firesQuarter += playMonths(town(seed, false, quarter), 36).flat().length;
    }
    expect(firesQuarter).toBeGreaterThan(0);
    expect(firesQuarter).toBeLessThan(firesFull / 2);
  });

  it('the v1 adaptation still blocks fires above the ramp; after it the chance follows the ramp alone', () => {
    const state = town(7, false);
    state.adaptation = adaptationFrom(state.tick);
    const rng = cloneRng(state.incidents.rng);
    expect(playMonths(state, BALANCE.adaptation.months - 1).flat()).toEqual([]);
    expect(state.incidents.rng).toEqual(rng);
    // Past its end the adaptation factor is 1: halfway up the ramp, half the chance.
    const half = (RAMP.from + RAMP.to) / 2;
    const ended = (s: GameState): void => {
      s.adaptation = adaptationFrom(0);
      s.tick = s.adaptation.endTick;
    };
    const { fire, total, state: after } = someFire(half, ended);
    expect(shortageFactor(after)).toBeCloseTo(0.5, 12);
    expect(fire.chance).toBeCloseTo(fireChance(total, 0.5), 12);
  });

  it('paired towns: a fire station lowers the risk, the number of fires and the damage (seeds 1–20, 36 months)', () => {
    let firesWithout = 0;
    let firesWith = 0;
    let damagedWithout = 0;
    let damagedWith = 0;
    let extinguished = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const without = town(seed, false);
      const covered = town(seed, true);
      const riskOf = (s: GameState): number => cityRisks(s, allocateServices(s)).reduce((sum, r) => sum + r.fireRisk, 0);
      expect(riskOf(covered)).toBeLessThan(riskOf(without));
      const a = playMonths(without, 36).flat();
      const b = playMonths(covered, 36).flat();
      firesWithout += a.length;
      firesWith += b.length;
      damagedWithout += a.filter((f) => f.outcome === 'damaged').length;
      damagedWith += b.filter((f) => f.outcome === 'damaged').length;
      extinguished += b.filter((f) => f.outcome === 'extinguished').length;
      for (const f of b) expect(f.damageChance).toBeCloseTo(damageChance(1));
    }
    expect(firesWith).toBeLessThan(firesWithout);
    expect(damagedWith).toBeLessThan(damagedWithout / 2);
    // Deterministic examples of both outcomes.
    expect(extinguished).toBeGreaterThan(0);
    expect(damagedWithout).toBeGreaterThan(0);
  });

  it('damage abandons the building with cause fire and leaves its backlog on the street; mass is unchanged', () => {
    const state = town(3, false);
    for (const b of state.buildings) if (b.kind === 'R') b.waste = 3;
    const services = allocateServices(state);
    const risks = cityRisks(state, services);
    // Search the stream for a month with a damaging fire, from a copy each time (deterministic).
    let fire: LocalFireReport | null = null;
    for (let k = 0; k < 400 && !(fire && fire.outcome === 'damaged'); k++) {
      const probe = town(3, false);
      probe.incidents.rng = fork(k, INCIDENT_SALT);
      fire = localFireMonthly(probe, newContext(), risks, services);
      if (fire?.outcome === 'damaged') state.incidents.rng = fork(k, INCIDENT_SALT);
    }
    expect(fire?.outcome).toBe('damaged');
    const before = totalStoredMass(state.buildings, state.waste);
    const ctx = newContext();
    const report = localFireMonthly(state, ctx, risks, services)!;
    expect(report).toEqual(fire);
    const b = state.buildingIndex.get(report.buildingId)!;
    expect(b).toMatchObject({ state: 'abandoned', abandonCause: 'fire', waste: 0, wasteRemainder: 0 });
    expect(state.waste.street).toEqual([{ tile: report.tile, amount: 3 }]);
    expect(totalStoredMass(state.buildings, state.waste)).toBe(before);
    expect(ctx.events.map((e) => e.kind)).toEqual(['buildingAbandoned', 'localFire']);
    expect(ctx.changes.buildingsChanged).toEqual([b.id]);
  });

  it('a fire at the end of the month keeps the service, the waste and the taxes of the month; the end figures show the loss', () => {
    // The full close: find the first month with a damaging fire. Stage-3 houses: the close counts the
    // town's own 3 240 residents, past the start of the population ramp.
    const state = town(11, false, 0, 3);
    for (const b of state.buildings) if (b.kind === 'R') b.waste = 2;
    let month: SimEvent[] = [];
    for (let m = 0; m < 120; m++) {
      month = [];
      for (let d = 0; d < DAYS; d++) month.push(...stepTick(state, [], SYSTEMS).events);
      if (fires(month).some((f) => f.outcome === 'damaged')) break;
    }
    const fire = fires(month).find((f) => f.outcome === 'damaged')!;
    expect(fire).toBeDefined();
    const burned = state.buildingIndex.get(fire.buildingId)!;
    // Education moved at step 3 of the close, before the fire.
    expect(burned.education).not.toBe(BALANCE.social.neutral.education);
    const report = state.economy.lastMonth!;
    expect(report.populationForTaxes - report.populationEnd).toBe(capacityOf('R', burned.level));
    expect(fire.chance).toBeGreaterThan(0);
    expect(report.population).toBe(report.populationEnd);
    expect(state.stats.population).toBe(report.populationEnd);
    // The waste report of the month was taken before the fire; moving the backlog to the street keeps the mass.
    const waste = month.find((e) => e.kind === 'wasteReport');
    expect(waste?.kind === 'wasteReport' && waste.report.storedEnd).toBe(totalStoredMass(state.buildings, state.waste));
    expect(state.waste.street.some((p) => p.tile === fire.tile)).toBe(burned.waste === 0);
  });
});
