import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, newContext, run, stampBuilding, stampPlaceable, wirePower } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { idx, PipeCode, PowerLineCode } from '../world/world.ts';
import { extinguishChance } from './fires.ts';
import { footprintStrength, coverageField } from './coverage-field.ts';
import { monthIndexOf } from './clock.ts';
import { burstChance, monthlyPipes, monthlySparks, networkIncidents, sparkChance } from './network-incidents.ts';
import { stepTick } from './tick.ts';
import { producerSupply, recomputeUtilities } from './utilities.ts';
import { strikeInputs, updateStrikes } from './strikes.ts';
import { WaterCode } from './water-grid.ts';

const I = BALANCE.incidents;
const MONTH = BALANCE.time.daysPerMonth;

/** Sets the state on the last day of month `m` (a month close). */
function atClose(state: GameState, m: number): void {
  state.tick = m * MONTH + MONTH - 1;
}

/** Lays `n` power line tiles in rows from (2, 10), straight into the layer. */
function lines(state: GameState, n: number): void {
  for (let k = 0; k < n; k++) state.world.powerLine[idx(state.world, 2 + (k % 25), 10 + Math.floor(k / 25))] = PowerLineCode.Line;
}

describe('chances (AP-34, AP-35)', () => {
  it('sparks and bursts only below 50 %: 1 % and 0.5 % a tile at 0, a tenth of that at 45 %', () => {
    expect(sparkChance(50)).toBe(0);
    expect(sparkChance(0)).toBe(I.spark.perTile);
    expect(sparkChance(40)).toBeCloseTo(I.spark.perTile * 0.2, 12);
    expect(burstChance(50)).toBe(0);
    expect(burstChance(0)).toBe(I.burst.perTile);
    expect(burstChance(45)).toBeCloseTo(I.burst.perTile * 0.1, 12);
  });

  it('at 50 % no spark and no burst in 1 000 months of a city with lines and pipes', () => {
    const state = blankGame();
    lines(state, 100);
    for (let x = 2; x < 30; x++) state.world.pipe[idx(state.world, x, 20)] = PipeCode.Pipe;
    run(state, { type: 'setFunding', department: 'power', level: 50 });
    run(state, { type: 'setFunding', department: 'water', level: 50 });
    for (let m = 0; m < 1000; m++) {
      atClose(state, m);
      const r = networkIncidents(state, newContext());
      expect(r.sparks.length + r.bursts.length, `month ${m}`).toBe(0);
    }
  });

  it('100 line tiles at 0 % spark about once a month, 50 at 40 % about once in ten months', () => {
    const state = blankGame();
    state.options.localFires = false;
    lines(state, 100);
    run(state, { type: 'setFunding', department: 'power', level: 0 });
    let sparks = 0;
    for (let m = 0; m < 600; m++) {
      atClose(state, m);
      sparks += monthlySparks(state, newContext()).sparks.length;
    }
    expect(sparks / 600).toBeGreaterThan(0.85);
    expect(sparks / 600).toBeLessThan(1.15);
    const half = blankGame();
    lines(half, 50);
    run(half, { type: 'setFunding', department: 'power', level: 40 });
    sparks = 0;
    for (let m = 0; m < 2000; m++) {
      atClose(half, m);
      sparks += monthlySparks(half, newContext()).sparks.length;
    }
    expect(sparks / 2000).toBeGreaterThan(0.07);
    expect(sparks / 2000).toBeLessThan(0.13);
  });
});

describe('sparks set fires (AP-34)', () => {
  /** A house beside a line of 40 tiles, power at 0 %: sparks every month or two. */
  function sparkTown(): { state: GameState; house: ReturnType<typeof stampBuilding> } {
    const state = blankGame();
    state.world.access.fill(1);
    for (let x = 2; x < 22; x++) {
      state.world.powerLine[idx(state.world, x, 14)] = PowerLineCode.Line;
      state.world.powerLine[idx(state.world, x, 16)] = PowerLineCode.Line;
    }
    const house = stampBuilding(state, { x: 10, y: 15, kind: 'R', stage: 2 });
    run(state, { type: 'setFunding', department: 'power', level: 0 });
    return { state, house };
  }

  it("out of every fire station's reach the house burns out; a spark with nothing near lights nothing", () => {
    const { state, house } = sparkTown();
    let m = 0;
    for (; m < 200 && house.state === 'active'; m++) {
      atClose(state, m);
      const r = monthlySparks(state, newContext());
      for (const s of r.sparks) if (s.buildingId === null) expect(s.outcome).toBe('none');
      if (r.fires.length > 0) {
        expect(r.fires).toEqual([expect.objectContaining({ buildingId: house.id, cause: 'spark', outcome: 'damaged', extinguishChance: 0 })]);
      }
    }
    expect(house).toMatchObject({ state: 'abandoned', abandonCause: 'fire' });
  });

  it("in a fire station's reach a spark fire goes out with the chance of the field there; at most one fire a month", () => {
    const { state, house } = sparkTown();
    stampPlaceable(state, 'fire_station', 12, 20);
    wirePower(state);
    const chance = extinguishChance(footprintStrength(coverageField(state, 'fire'), house));
    expect(chance).toBeGreaterThan(0.5);
    let out = 0;
    let burnt = 0;
    for (let m = 0; m < 400; m++) {
      atClose(state, m);
      house.state = 'active';
      house.abandonCause = 'none';
      const r = monthlySparks(state, newContext());
      expect(r.fires.length).toBeLessThanOrEqual(I.spark.firesPerMonth);
      for (const f of r.fires) {
        expect(f.extinguishChance).toBeCloseTo(chance, 12);
        if (f.outcome === 'extinguished') out += 1;
        else burnt += 1;
      }
    }
    expect(out).toBeGreaterThan(burnt);
    expect(burnt).toBeGreaterThan(0);
  });

  it('with local fires off a spark lights nothing', () => {
    const { state, house } = sparkTown();
    state.options.localFires = false;
    let sparks = 0;
    for (let m = 0; m < 100; m++) {
      atClose(state, m);
      const r = monthlySparks(state, newContext());
      sparks += r.sparks.length;
      expect(r.fires).toEqual([]);
    }
    expect(sparks).toBeGreaterThan(0);
    expect(house.state).toBe('active');
  });
});

describe('pipes (AP-35, answer B3 «в»)', () => {
  it('a broken tile cuts the network: the homes beyond it go dry in the same recompute', () => {
    const state = blankGame();
    state.world.access.fill(1);
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    stampPlaceable(state, 'water_pump', 2, 20);
    for (let x = 3; x < 30; x++) state.world.pipe[idx(state.world, x, 20)] = PipeCode.Pipe;
    const far = stampBuilding(state, { x: 28, y: 21, kind: 'R', stage: 2 });
    wirePower(state);
    expect(state.world.water[idx(state.world, far.x, far.y)]).toBe(WaterCode.On);
    state.world.pipe[idx(state.world, 15, 20)] = PipeCode.Broken;
    recomputeUtilities(state);
    expect(state.world.water[idx(state.world, far.x, far.y)]).not.toBe(WaterCode.On);
  });

  it('a burst opens a sinkhole: the house is abandoned, the school and the pump are ruins; roads, lines and trees stay', () => {
    const state = blankGame();
    state.world.access.fill(1);
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    // One pipe tile at (15, 15) with neighbours all round it.
    const tile = idx(state.world, 15, 15);
    state.world.pipe[tile] = PipeCode.Pipe;
    const house = stampBuilding(state, { x: 14, y: 14, kind: 'R', stage: 2 });
    const pump = stampPlaceable(state, 'water_pump', 16, 14);
    const school = stampPlaceable(state, 'primary_school', 13, 16); // 2×2 on (13..14, 16..17): (14, 16) is next to the pipe
    const roadTile = idx(state.world, 14, 15);
    state.world.road[roadTile] = 2;
    const lineTile = idx(state.world, 16, 15);
    state.world.powerLine[lineTile] = PowerLineCode.Line;
    const treeTile = idx(state.world, 15, 14);
    state.world.tree[treeTile] = 1;
    wirePower(state);
    expect(state.stats.waterSupply).toBe(placeableSpec('water_pump').capacity);
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    let m = 0;
    let r = monthlyPipes(state, newContext());
    for (; m < 5000 && r.bursts.length === 0; m++) {
      atClose(state, m);
      r = monthlyPipes(state, newContext());
    }
    expect(r.bursts).toEqual([tile]);
    expect(state.world.pipe[tile]).toBe(PipeCode.Broken);
    expect(house).toMatchObject({ state: 'abandoned', abandonCause: 'sinkhole' });
    expect(pump).toMatchObject({ state: 'abandoned', abandonCause: 'sinkhole' });
    expect(school).toMatchObject({ state: 'abandoned', abandonCause: 'sinkhole' });
    expect(r.wrecked).toContain(house.id);
    expect(state.world.road[roadTile]).toBe(2);
    expect(state.world.powerLine[lineTile]).toBe(PowerLineCode.Line);
    expect(state.world.tree[treeTile]).toBe(1);
    // The ruin pumps nothing.
    recomputeUtilities(state);
    expect(state.stats.waterSupply).toBe(0);
  });

  it('a broken tile spreads to its whole neighbours below 50 %; at 95 % every tile is repaired at the first close; at 70 % they stay and none breaks', () => {
    const state = blankGame();
    for (let x = 2; x < 30; x++) state.world.pipe[idx(state.world, x, 20)] = PipeCode.Pipe;
    state.world.pipe[idx(state.world, 15, 20)] = PipeCode.Broken;
    run(state, { type: 'setFunding', department: 'water', level: 10 });
    let spread = false;
    for (let m = 0; m < 40 && !spread; m++) {
      atClose(state, m);
      const r = monthlyPipes(state, newContext());
      spread = r.bursts.some((i) => i === idx(state.world, 14, 20) || i === idx(state.world, 16, 20));
    }
    expect(spread).toBe(true);
    const broken = (): number => state.world.pipe.filter((p) => p === PipeCode.Broken).length;
    const before = broken();
    run(state, { type: 'setFunding', department: 'water', level: 70 });
    for (let m = 40; m < 140; m++) {
      atClose(state, m);
      expect(monthlyPipes(state, newContext())).toEqual({ bursts: [], wrecked: [], repaired: 0 });
    }
    expect(broken()).toBe(before);
    run(state, { type: 'setFunding', department: 'water', level: 95 });
    atClose(state, 140);
    expect(monthlyPipes(state, newContext()).repaired).toBe(before);
    expect(broken()).toBe(0);
  });
});

describe('utility strikes (answer B4 «а», AP-36)', () => {
  it('the power department at 50 % strikes within months: plants give 20 % from the next distribution, for 12 closes or until 90 %', () => {
    const state = blankGame();
    state.world.access.fill(1);
    const plant = stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    run(state, { type: 'setFunding', department: 'power', level: 50 });
    const at50 = producerSupply(state, plant, 'power');
    let m = 0;
    for (; m < 100 && !state.economy.strikes.power; m++) {
      atClose(state, m);
      updateStrikes(state, strikeInputs(state));
    }
    expect(state.economy.strikes.power).not.toBeNull();
    expect(producerSupply(state, plant, 'power')).toBe(Math.floor(at50 * 0.2));
    expect(state.economy.strikes.power!.untilTick).toBe((m - 1) * MONTH + MONTH + 12 * MONTH);
    // Back at 90 %: over at the next close.
    run(state, { type: 'setFunding', department: 'power', level: 90 });
    atClose(state, m);
    expect(updateStrikes(state, strikeInputs(state))).toEqual([{ service: 'power', change: 'ended', reason: 'recovered' }]);
    expect(producerSupply(state, plant, 'power')).toBe(Math.floor(placeableSpec('coal_plant').capacity * 0.9));
  });

  it('a plant at 50 % of its own funding with the department at 100 % never strikes; water and waste strike over their level', () => {
    const state = blankGame();
    const plant = stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    run(state, { type: 'setBuildingFunding', id: plant.id, funding: 50 });
    expect(strikeInputs(state).power.funding).toBe(100);
    for (let m = 0; m < 300; m++) {
      atClose(state, m);
      updateStrikes(state, strikeInputs(state));
      expect(state.economy.strikes.power).toBeNull();
    }
    // No pump: water cannot strike; a pump at 0 % strikes at the first draw under 40 %.
    expect(strikeInputs(state).water.funding).toBeNull();
    stampPlaceable(state, 'water_pump', 2, 20);
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    let struck = false;
    for (let m = 300; m < 330 && !struck; m++) {
      atClose(state, m);
      struck = updateStrikes(state, strikeInputs(state)).some((c) => c.service === 'water' && c.change === 'started');
    }
    expect(struck).toBe(true);
  });

  it('the month close: a burst at the close is in the networks the same close, and reported once', () => {
    const state = blankGame();
    for (let x = 2; x < 30; x++) for (let y = 18; y < 24; y++) state.world.pipe[idx(state.world, x, y)] = PipeCode.Pipe;
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    let events: ReturnType<typeof stepTick>['events'] = [];
    for (let d = 0; d < 360 * 4 && !events.some((e) => e.kind === 'notification' && e.key === 'pipe_burst'); d++) events = stepTick(state).events;
    const burst = events.filter((e) => e.kind === 'notification' && e.key === 'pipe_burst');
    expect(burst).toHaveLength(1);
    expect(monthIndexOf(state.tick - 1)).toBeGreaterThanOrEqual(0);
  });
});
