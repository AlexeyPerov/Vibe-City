// The month close of proto-2 (ARCHITECTURE §4, P2-06): the order of the steps and what they hand to
// each other, the boundary days, carrying indicators and waste through growth, the v1 adaptation, and
// derived recomputes (preview, inspector, forecast) that never age the city or move its RNG.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { massReportIssue } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding } from '../rules/test-helpers.ts';
import { validateCommand } from '../rules/validate.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { totalStoredMass } from '../world/waste-store.ts';
import { adaptationFrom, adaptationMonthsLeft, adaptationScale, adaptationWarnsNow } from './adaptation.ts';
import { capacityOf } from './economy.ts';
import { recomputeFields } from './fields.ts';
import { forecast } from './forecast.ts';
import { mergeBuildings, upgradeBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { allocateServices } from './services.ts';
import { cityRisks } from './social.ts';
import { stepTick, SYSTEMS, type MonthClose, type SimSystem } from './tick.ts';
import { recomputeUtilities } from './utilities.ts';

const DAYS = BALANCE.time.daysPerMonth;
const ROW = HIGHWAY_ROW + 1;
const N = BALANCE.social.neutral;

/** Houses, shops and a school under the highway, power and water, a landfill row by the highway. */
function town(): GameState {
  const state = blankGame();
  stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  stampBuilding(state, { kind: 'school', x: 2, y: ROW, w: 2, h: 2 });
  for (let x = 4; x <= 16; x++) stampBuilding(state, { kind: 'R', x, y: ROW, level: 2 });
  for (let x = 4; x <= 10; x++) stampBuilding(state, { kind: 'C', x, y: ROW + 1 });
  recomputeUtilities(state);
  return state;
}

function closeMonth(state: GameState, commands: Command[] = [], systems: readonly SimSystem[] = SYSTEMS): SimEvent[] {
  const events: SimEvent[] = [];
  do events.push(...stepTick(state, state.tick % DAYS === 0 ? commands : [], systems).events);
  while (state.tick % DAYS !== 0);
  return events;
}

describe('the order of the close (ARCHITECTURE §4)', () => {
  it('each step finds what the earlier steps produced; the snapshot comes first', () => {
    const state = town();
    const seen: { name: string; month: Omit<MonthClose, 'snapshot'> & { snapshot: number } }[] = [];
    const spied = SYSTEMS.map((s) => ({
      ...s,
      monthly: (st: GameState, ctx: Parameters<NonNullable<SimSystem['monthly']>>[1], month?: MonthClose) => {
        if (month) seen.push({ name: s.name, month: { ...month, snapshot: month.snapshot.population } });
        s.monthly?.(st, ctx, month);
      },
    }));
    closeMonth(state, [], spied);
    expect(seen.map((x) => x.name)).toEqual(SYSTEMS.map((s) => s.name));
    const at = (name: string) => seen.find((x) => x.name === name)!.month;
    expect(at('growth')).toMatchObject({ services: null, waste: null, risks: null, fire: null });
    expect(at('waste').services).not.toBeNull();
    expect(at('social').waste).not.toBeNull();
    expect(at('incidents').risks).not.toBeNull();
    expect(at('economy').snapshot).toBe(13 * capacityOf('R', 2));
  });

  it('nothing monthly happens on the 29th day; the 30th closes once: waste, education, budget in that order', () => {
    const state = town();
    const house = state.buildings.find((b) => b.kind === 'R')!;
    for (let d = 0; d < DAYS - 1; d++) {
      const events = stepTick(state).events;
      expect(events.some((e) => e.kind === 'wasteReport' || e.kind === 'monthlyBudget')).toBe(false);
    }
    expect([house.education, house.wasteRemainder, house.waste]).toEqual([N.education, 0, 0]);
    const kinds = stepTick(state).events.map((e) => e.kind);
    expect(house.education).toBeGreaterThan(N.education); // the school
    expect(house.wasteRemainder).toBe(capacityOf('R', 2) * BALANCE.waste.generationMilli.R);
    const order = ['wasteReport', 'monthlyBudget', 'monthStarted'].map((k) => kinds.indexOf(k as SimEvent['kind']));
    expect(order.every((k, i) => k >= 0 && (i === 0 || k > order[i - 1]!))).toBe(true);
    expect(kinds.filter((k) => k === 'wasteReport')).toHaveLength(1);
  });

  it('health follows this month’s street backlog; collection by a landfill brings it back', () => {
    const state = town();
    const houses = state.buildings.filter((b) => b.kind === 'R');
    for (const h of houses) h.waste = 40;
    for (let m = 0; m < 3; m++) closeMonth(state);
    const sick = houses[0]!.health;
    expect(sick).toBeLessThan(N.health);
    const report = closeMonth(state, [{ type: 'zoneLandfill', rect: { x: 18, y: ROW, w: 6, h: 2 } }]).find((e) => e.kind === 'wasteReport');
    expect(report?.kind === 'wasteReport' && massReportIssue(report.report)).toBeNull();
    expect(houses.every((h) => h.waste <= BALANCE.waste.street.freePerBuilding)).toBe(true);
    for (let m = 0; m < 3; m++) closeMonth(state);
    expect(houses[0]!.health).toBeGreaterThan(sick);
  });

  it('a city closes years of months with the mass balance and the cash flow intact', () => {
    const state = town();
    run(state, { type: 'zoneLandfill', rect: { x: 18, y: ROW, w: 2, h: 1 } });
    for (let m = 0; m < 36; m++) {
      const events = closeMonth(state);
      const waste = events.find((e) => e.kind === 'wasteReport');
      expect(waste?.kind === 'wasteReport' && massReportIssue(waste.report)).toBeNull();
      expect(waste?.kind === 'wasteReport' && waste.report.storedEnd).toBe(totalStoredMass(state.buildings, state.waste));
      const r = state.economy.lastMonth!;
      expect(r.cashflow!.closingFunds).toBe(state.economy.funds);
    }
  });
});

describe('derived recomputes never age the city (ARCHITECTURE §4)', () => {
  it('after a close, recomputing fields, services, risks, the forecast and previews leaves the hash alone', () => {
    const state = town();
    for (let m = 0; m < 4; m++) closeMonth(state);
    const before = hashState(state);
    recomputeFields(state);
    cityRisks(state, allocateServices(state));
    forecast(state);
    validateCommand(state, { type: 'placeBuilding', kind: 'hospital', x: 20, y: ROW });
    validateCommand(state, { type: 'zoneLandfill', rect: { x: 18, y: ROW, w: 3, h: 2 } });
    expect(hashState(state)).toBe(before);
  });

  it('a mid-month park refresh rewrites desirability but moves no indicator, money or RNG', () => {
    const state = town();
    for (let m = 0; m < 2; m++) closeMonth(state);
    for (let d = 0; d < 10; d++) stepTick(state);
    const keep = () => JSON.stringify([state.buildings, state.economy, state.rng, state.incidents, state.waste]);
    const before = keep();
    run(state, { type: 'setFunding', department: 'parks', level: 50 });
    const after = JSON.parse(keep()) as unknown[];
    const was = JSON.parse(before) as unknown[];
    expect(after[0]).toEqual(was[0]);
    expect(after.slice(2)).toEqual(was.slice(2));
  });
});

describe('growth carries indicators and waste (P2-D19, P2-D20)', () => {
  it('an upgrade brings neutral newcomers; a merge takes the residents-weighted mean and sums the backlogs', () => {
    const state = blankGame();
    const ctx = newContext();
    const house = stampBuilding(state, { kind: 'R', x: 4, y: ROW, health: 80, education: 70 }) as ZoneBuilding;
    upgradeBuilding(state, ctx, house);
    const [c1, c2] = [capacityOf('R', 1), capacityOf('R', 2)];
    expect(house.health).toBe(Math.round((80 * c1 + N.health * (c2 - c1)) / c2));
    expect(house.education).toBe(Math.round((70 * c1 + N.education * (c2 - c1)) / c2));

    const parts = [
      [10, ROW, 90, 30, 3],
      [11, ROW, 70, 50, 5],
      [10, ROW + 1, 60, 70, 0],
      [11, ROW + 1, 40, 90, 7],
    ].map(([x, y, health, education, waste]) =>
      stampBuilding(state, { kind: 'R', x: x!, y: y!, level: 3, health, education, waste }),
    ) as ZoneBuilding[];
    const mass = totalStoredMass(state.buildings, state.waste);
    const big = mergeBuildings(state, ctx, parts, 10, ROW, { power: 0, water: 0 });
    expect(big).toMatchObject({ health: 65, education: 60, waste: 15 });
    expect(totalStoredMass(state.buildings, state.waste)).toBe(mass);
  });
});

describe('a small town grows without the four facilities (GAME_DESIGN §3.3)', () => {
  it('zoned blocks with power and water fill and reach stage 2 in two years; no civic building, no penalty', () => {
    const state = blankGame();
    const { width } = state.world;
    for (let y = ROW; y <= ROW + 2; y++) {
      for (let x = 0; x < 26; x++) setZone(state.world, y * width + x, x < 14 ? ZoneType.R : x < 19 ? ZoneType.C : ZoneType.I, 'high');
    }
    stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    for (let m = 0; m < 24; m++) closeMonth(state);
    expect(state.buildings.some((b) => isCivicKind(b.kind))).toBe(false);
    expect(state.stats.population).toBeGreaterThan(200);
    expect(state.stats.buildingsByLevel.R[2]).toBeGreaterThan(0);
  });
});

describe('the v1 adaptation hooks (GAME_DESIGN §6)', () => {
  it('ramps from 0 to 1 over 24 months, counts the months left, warns once before the end', () => {
    const state = blankGame();
    expect([adaptationScale(state), adaptationMonthsLeft(state), adaptationWarnsNow(state)]).toEqual([1, 0, false]);
    state.adaptation = adaptationFrom(0);
    const { endTick } = state.adaptation;
    expect(endTick).toBe(BALANCE.adaptation.months * DAYS);
    expect(adaptationScale(state)).toBe(0);
    expect(adaptationMonthsLeft(state)).toBe(BALANCE.adaptation.months);
    state.tick = endTick / 2;
    expect(adaptationScale(state)).toBe(0.5);
    const warned: number[] = [];
    for (let t = 0; t < endTick + 3 * DAYS; t += DAYS) {
      state.tick = t + DAYS - 1; // the last day of a month: the close
      if (adaptationWarnsNow(state)) warned.push(t / DAYS);
    }
    expect(warned).toEqual([BALANCE.adaptation.months - 1 - BALANCE.adaptation.warnMonthsBefore]);
    state.tick = endTick;
    expect([adaptationScale(state), adaptationMonthsLeft(state)]).toEqual([1, 0]);
  });

  it('a migrated city makes no waste at the start of the transition and has no fires during it', () => {
    const state = town();
    state.adaptation = adaptationFrom(0);
    const events = closeMonth(state);
    const waste = events.find((e) => e.kind === 'wasteReport');
    // Day 29 of 720: scale 29/720 — a trickle, not the full flow.
    expect(waste?.kind === 'wasteReport' && waste.report.generated).toBe(0);
    for (let m = 0; m < 23; m++) expect(closeMonth(state).some((e) => e.kind === 'localFire')).toBe(false);
    expect(state.buildings.every((b) => b.abandonCause !== 'fire')).toBe(true);
    expect(state.incidents.rng).toEqual(town().incidents.rng);
    expect(state.buildings.filter((b) => b.kind === 'R').every((b) => b.waste + b.wasteRemainder > 0)).toBe(true);
  });
});
