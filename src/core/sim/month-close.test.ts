// The month close (ARCHITECTURE proto-2 §4, proto-3 §5; P2-06, P3-11): the order of the steps and what they hand
// to each other — strikes before the police and fire act, the waste-to-energy plant's power one month after it
// burns, fires after crime and health, the economy last —, the boundary days, carrying indicators and waste
// through growth, and derived recomputes (preview, inspector, forecast) that never age the city or move its RNG.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { massReportIssue } from '../contracts.ts';
import type { SimEvent } from '../events.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../rules/test-helpers.ts';
import { validateCommand } from '../rules/validate.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import { totalStoredMass } from '../world/waste-store.ts';
import { coverageField } from './coverage-field.ts';
import { capacityOf as capacityOfBuilding } from './economy.ts';
import { recomputeFields } from './fields.ts';
import { forecast } from './forecast.ts';
import { rebuildBuilding, upgradeBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { growthLot } from './lots.ts';
import { allocateServices } from './services.ts';
import { cityRisks } from './social.ts';
import { stepTick, SYSTEMS, type MonthClose, type SimSystem } from './tick.ts';
import { producerSupply, recomputeUtilities } from './utilities.ts';
import { burnerOutput } from './waste.ts';

const DAYS = BALANCE.time.daysPerMonth;
const ROW = HIGHWAY_ROW + 1;
const N = BALANCE.social.neutral;
/** Residents of a stage-`stage` R on one tile (AP-47). */
const capacityOf = (kind: 'R', stage: 1 | 2 | 3): number => capacityOfBuilding({ kind, stage, w: 1, h: 1 });

/** Houses, shops and a school under the highway, power and water, a landfill row by the highway. */
function town(): GameState {
  const state = blankGame();
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  stampPlaceable(state, 'primary_school', 2, ROW);
  for (let x = 4; x <= 16; x++) stampBuilding(state, { kind: 'R', x, y: ROW, stage: 2 });
  for (let x = 4; x <= 10; x++) stampBuilding(state, { kind: 'C', x, y: ROW + 1 });
  wire(state); // P4-01, P4-02: power lines and pipes, not the roads
  return state;
}

function closeMonth(state: GameState, commands: Command[] = [], systems: readonly SimSystem[] = SYSTEMS): SimEvent[] {
  return closeMonthWith(state, commands, systems);
}

function closeMonthWith(state: GameState, commands: Command[], systems: readonly SimSystem[]): SimEvent[] {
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
    expect(at('growth')).toMatchObject({ services: null, waste: null, fires: [] });
    expect(at('waste').services).not.toBeNull();
    expect(at('social').waste).not.toBeNull();
    expect(at('incidents').services).not.toBeNull();
    // The snapshot is the city before the close's fires: here (none burnt) the residents at its end (P5-03: occupants).
    expect(at('economy').snapshot).toBe(state.stats.population);
    expect(state.stats.population).toBeGreaterThan(0);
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
    expect(house.wasteRemainder).toBe(capacityOf('R', 2) * BALANCE.sanitation.generationMilli.R);
    const order = ['wasteReport', 'monthlyBudget', 'monthStarted'].map((k) => kinds.indexOf(k as SimEvent['kind']));
    expect(order.every((k, i) => k >= 0 && (i === 0 || k > order[i - 1]!))).toBe(true);
    expect(kinds.filter((k) => k === 'wasteReport')).toHaveLength(1);
  });

  it('health follows this month’s street backlog; collection by a landfill brings it back', () => {
    const state = town();
    const houses = state.buildings.filter((b) => b.kind === 'R');
    for (const h of houses) h.waste = 40;
    // The stamped homes stay as they are (P5-03: with no jobs their type is not wanted, and growth would abandon some).
    const still = SYSTEMS.filter((sys) => sys.name !== 'growth');
    const closeMonth = (st: GameState, commands: Command[] = []): SimEvent[] => closeMonthWith(st, commands, still);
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
      expect(r.cashflow.closingFunds).toBe(state.economy.funds);
    }
  });
});

/** `SYSTEMS` with `before` and `after` hooks around each monthly step (by name), the close they run in. */
function spied(hooks: { before?: (name: string, state: GameState, month: MonthClose) => void; after?: (name: string, state: GameState, month: MonthClose) => void }): SimSystem[] {
  return SYSTEMS.map((s) => ({
    ...s,
    monthly: (st: GameState, ctx: Parameters<NonNullable<SimSystem['monthly']>>[1], month?: MonthClose) => {
      if (month) hooks.before?.(s.name, st, month);
      s.monthly?.(st, ctx, month);
      if (month) hooks.after?.(s.name, st, month);
    },
  }));
}

describe('the order of the proto-3 close (ARCHITECTURE proto-3 §5, P3-11)', () => {
  it('runs growth, wear (P4-03), utilities, services, strikes, waste, social, incidents, fields, economy, notifications', () => {
    expect(SYSTEMS.map((s) => s.name)).toEqual([
      'growth',
      'wear',
      'utilities',
      'services',
      'strikes',
      'waste',
      'social',
      'incidents',
      'fields',
      'economy',
      'notifications',
    ]);
  });

  it('a strike decided at a close weakens the fire field its fires read; schools and clinics lose places from the next allocation (P3-D14)', () => {
    const state = blankGame({ funds: 1_000_000 });
    state.meta.seed = 3;
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const clinic = stampPlaceable(state, 'clinic', 0, ROW);
    // Stage-7 homes of 110 residents (AP-47): 14 patients each.
    for (let x = 2; x < 26; x++) for (let y = ROW; y < ROW + 3; y++) stampBuilding(state, { kind: 'R', x, y, stage: 7 });
    stampPlaceable(state, 'fire_station', 0, ROW + 3);
    wire(state); // P4-01, P4-02: power lines and pipes, not the roads
    run(state, { type: 'setFunding', department: 'fire', level: 50 }); // a 10 % chance a month (AP-04)
    run(state, { type: 'setBuildingFunding', id: clinic.id, funding: 20 }); // ~70 homes (~1 000 patients) on 100 places
    const closes: { fireStrength: number; clinicPlaces: number; struck: string[] }[] = [];
    // Without growth: the stamped homes stay (P5-03: with no jobs their type is not wanted, and some would be abandoned).
    const systems = spied({
      after: (name, st, month) => {
        if (name === 'incidents') closes.push({ fireStrength: coverageField(st, 'fire').sources[0]!.strength, clinicPlaces: month.services!.health.facilities[0]!.effective, struck: month.strikes.filter((c) => c.change === 'started').map((c) => c.service) });
      },
    }).filter((sys) => sys.name !== 'growth');
    const started = (service: string): number => closes.findIndex((c) => c.struck.includes(service));
    for (let m = 0; m < 120 && (started('fire') < 1 || started('health') < 1); m++) closeMonth(state, [], systems);
    const fire = started('fire');
    const health = started('health');
    expect(fire).toBeGreaterThan(0);
    expect(health).toBeGreaterThan(0);
    const S = BALANCE.strikes;
    // The fires of the strike's own close already read the struck field (step 3b before step 6).
    expect(closes[fire]!.fireStrength).toBeCloseTo(closes[fire - 1]!.fireStrength * S.efficiency, 9);
    // The clinic's places of that close were allocated before the decision (step 3 before 3b); the next close has the strike.
    expect(closes[health]!.clinicPlaces).toBe(closes[health - 1]!.clinicPlaces);
    if (closes.length <= health + 1) closeMonth(state, [], systems);
    expect(closes[health + 1]!.clinicPlaces).toBeCloseTo(closes[health]!.clinicPlaces * S.efficiency, 9);
  });

  it('the waste-to-energy plant gives the power of what it burnt one close later: step 2 reads last month\'s output', () => {
    const state = town();
    // Under the power line the town's wiring lays along row 5 (P4-01), still within reach of the highway.
    expect(run(state, { type: 'placeBuilding', kind: 'waste_to_energy', x: 18, y: ROW + 1 }).result.ok).toBe(true);
    const wte = state.buildings.find((b) => b.kind === 'waste_to_energy')!;
    wte.state = 'active';
    wte.readyAt = 0;
    recomputeUtilities(state);
    const seen: { readAtStep2: number; setAtStep4: number; burned: number }[] = [];
    let read = 0;
    const systems = spied({
      after: (name, st, month) => {
        if (name === 'utilities') read = producerSupply(st, wte, 'power');
        if (name === 'waste') seen.push({ readAtStep2: read, setAtStep4: wte.output, burned: month.waste!.burned });
      },
    });
    for (let m = 0; m < 4; m++) closeMonth(state, [], systems);
    expect(seen[0]!.readAtStep2).toBe(0); // nothing burnt before the first close
    for (const [k, c] of seen.entries()) {
      expect(c.setAtStep4, `close ${k}`).toBe(burnerOutput('waste_to_energy', c.burned));
      if (k > 0) expect(c.readAtStep2, `close ${k}`).toBe(seen[k - 1]!.setAtStep4);
    }
    expect(seen.some((c) => c.burned > 0)).toBe(true);
  });

  it('fires come after crime and health: the fires of step 6 find this close\'s health already moved', () => {
    const state = town();
    state.options.localFires = true;
    const house = state.buildings.find((b) => b.kind === 'R')!;
    house.health = 20;
    let healthAtFires = -1;
    const systems = spied({
      before: (name) => {
        if (name === 'incidents') healthAtFires = house.health;
      },
    });
    closeMonth(state, [], systems);
    expect(healthAtFires).toBeGreaterThan(20); // step 5 ran before step 6 drew the fires
    const order = SYSTEMS.map((s) => s.name);
    expect(order.indexOf('social')).toBeLessThan(order.indexOf('incidents'));
    expect(order.indexOf('services')).toBeLessThan(order.indexOf('incidents'));
  });

  it('the economy is the last step that changes the city: after it only the notifications emit', () => {
    const state = town();
    run(state, { type: 'zoneLandfill', rect: { x: 18, y: ROW, w: 2, h: 2 } });
    let atEconomy = '';
    let collected = -1;
    const systems = spied({
      before: (name, _st, month) => {
        if (name === 'economy') collected = month.waste!.collected;
      },
      after: (name, st) => {
        if (name === 'economy') atEconomy = JSON.stringify([st.buildings, st.economy, st.rng, st.incidents, st.waste, st.stats]);
      },
    });
    closeMonth(state); // the first close leaves the month's waste on the street; the second collects it
    // Homes of 7 and shops of 3 (AP-47) make less than a unit a month each: a backlog of two units a home to collect.
    for (const b of state.buildings) if (b.kind === 'R') b.waste += 2;
    closeMonth(state, [], systems);
    expect(JSON.stringify([state.buildings, state.economy, state.rng, state.incidents, state.waste, state.stats])).toBe(atEconomy);
    expect(collected).toBeGreaterThan(0); // the fee of the economy step is what step 4 collected
    expect(state.economy.lastMonth!.expenses.waste).toBeGreaterThan(0);
  });
});

describe('the close of proto-4 (ARCHITECTURE proto-4 §5, P4-05)', () => {
  it('step 6: the local fires first, then sparks, bursts and repairs — these also with local fires off; a burst is in the networks the same close', () => {
    const state = blankGame();
    state.options.localFires = false;
    for (let x = 2; x < 28; x++) {
      state.world.powerLine[x + 12 * state.world.width] = 1;
      for (let y = 16; y < 22; y++) state.world.pipe[x + y * state.world.width] = 1;
    }
    run(state, { type: 'setFunding', department: 'power', level: 0 });
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    const keys = new Set<string>();
    let fires = 0;
    for (let d = 0; d < 360 * 2; d++) {
      for (const e of stepTick(state).events) {
        if (e.kind === 'notification') keys.add(e.key);
        if (e.kind === 'localFire') fires += 1;
      }
    }
    expect(keys).toContain('power_line_spark');
    expect(keys).toContain('pipe_burst');
    expect(fires).toBe(0);
    // Funded again above 90 %: the next close repairs every broken tile.
    run(state, { type: 'setFunding', department: 'water', level: 100 });
    const broken = (): number => state.world.pipe.filter((p) => p === 2).length;
    expect(broken()).toBeGreaterThan(0);
    while (broken() > 0) stepTick(state);
    expect(state.tick % BALANCE.time.daysPerMonth).toBe(0);
  });
});

describe('derived recomputes never age the city (ARCHITECTURE §4)', () => {
  it('after a close, recomputing fields, services, risks, the forecast and previews leaves the hash alone', () => {
    const state = town();
    for (let m = 0; m < 4; m++) closeMonth(state);
    const before = hashState(state);
    recomputeFields(state);
    allocateServices(state);
    cityRisks(state);
    forecast(state);
    validateCommand(state, { type: 'placeBuilding', kind: 'clinic', x: 20, y: ROW });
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
  it('an upgrade brings neutral newcomers; a rebuild takes the residents-weighted mean and sums the backlogs', () => {
    const state = blankGame();
    const ctx = newContext();
    const house = stampBuilding(state, { kind: 'R', x: 4, y: ROW, health: 80, education: 70 }) as ZoneBuilding;
    upgradeBuilding(state, ctx, house);
    const [c1, c2] = [capacityOf('R', 1), capacityOf('R', 2)];
    expect(house.health).toBe(Math.round((80 * c1 + N.health * (c2 - c1)) / c2));
    expect(house.education).toBe(Math.round((70 * c1 + N.education * (c2 - c1)) / c2));

    // Four stage-3 houses on a 2×3 block zoned high under the highway: the first one's stage 4 takes the block
    // (a 2×3 lot, AP-46), absorbing the other three (P5-D08).
    for (let y = ROW; y < ROW + 3; y++) for (const x of [10, 11]) setZone(state.world, y * state.world.width + x, ZoneType.R, 'high');
    const parts = [
      [10, ROW, 90, 30, 3],
      [11, ROW, 70, 50, 5],
      [10, ROW + 1, 60, 70, 0],
      [11, ROW + 1, 40, 90, 7],
    ].map(([x, y, health, education, waste]) =>
      stampBuilding(state, { kind: 'R', x: x!, y: y!, stage: 3, health, education, waste }),
    ) as ZoneBuilding[];
    const mass = totalStoredMass(state.buildings, state.waste);
    const plan = growthLot(state, parts[0]!, 4);
    expect(plan).toMatchObject({ inPlace: false, lot: { x: 10, y: ROW, w: 2, h: 3 }, absorbed: parts.slice(1).map((p) => p.id) });
    const big = rebuildBuilding(state, ctx, parts[0]!, plan!, { power: 0, water: 0 });
    // Equal residents (8 each): the plain mean.
    expect(big).toMatchObject({ stage: 4, health: 65, education: 60, waste: 15 });
    expect(totalStoredMass(state.buildings, state.waste)).toBe(mass);
  });
});

describe('a small town grows without the four facilities (GAME_DESIGN §3.3)', () => {
  it('zoned blocks with power and water fill in two years; no civic building, no penalty', () => {
    const state = blankGame();
    const { width } = state.world;
    for (let y = ROW; y <= ROW + 2; y++) {
      for (let x = 0; x < 26; x++) setZone(state.world, y * width + x, x < 14 ? ZoneType.R : x < 19 ? ZoneType.C : ZoneType.I, 'high');
    }
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    wire(state); // P4-01, P4-02: power lines and pipes, not the roads
    for (let m = 0; m < 24; m++) closeMonth(state);
    expect(state.buildings.some((b) => isCivicKind(b.kind))).toBe(false);
    // P5-03: types drawn by demand; stage 2 waits for 300 of a type (GAME_DESIGN proto-5 §4), so a town this small
    // stays at stage 1 with its homes of several kinds.
    expect(state.stats.population).toBeGreaterThan(50);
    expect(state.stats.buildingsByStage.R[0]).toBeGreaterThan(5);
    expect(new Set(state.buildings.filter((b) => b.kind === 'R').map((b) => b.developer)).size).toBeGreaterThan(1);
  });
});
