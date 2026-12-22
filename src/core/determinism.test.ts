// Determinism (D-15, PLAN proto-3 K16, P3-11): equal seed + equal command log ⇒ equal state hash, and a save →
// load anywhere — mid-month, mid-strike — does not change what follows.
// Grows with every simulation task: add their commands to SCRIPT and keep the run long.

import { describe, expect, it } from 'vitest';
import { GameSession } from '../game/session.ts';
import { deserialize, parseSaveText, saveFileText, serialize } from '../persistence/format.ts';
import { placeableSpec } from './config/civic.ts';
import { hashState } from './hash.ts';
import type { Command } from './rules/commands.ts';
import { isMonthStart } from './sim/clock.ts';
import { stepTick } from './sim/tick.ts';
import { createNewGame, type GameState } from './state.ts';

const YEAR = 360;

/** A straight road from (x0, y0) to (x1, y1) along one axis. */
function road(x0: number, y0: number, x1: number, y1: number): Command {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return { type: 'buildRoad', path };
}

/** The tiles of a straight run from (x0, y0) to (x1, y1) along one axis. */
function straight(x0: number, y0: number, x1: number, y1: number): { x: number; y: number }[] {
  const path = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return path;
}

/** Commands by tick, applied at the start of that tick. Valid on any 64×64 map (growth never builds on them). */
const SCRIPT: [tick: number, cmd: Command][] = [
  [0, { type: 'setCityName', name: 'Determinism Falls' }],
  [0, road(10, 2, 10, 60)], // crosses a horizontal highway
  [0, road(10, 20, 50, 20)], // crosses a vertical highway
  [1, { type: 'zone', rect: { x: 11, y: 10, w: 4, h: 9 }, zone: 'R', density: 'high' }],
  [1, { type: 'zone', rect: { x: 11, y: 21, w: 12, h: 2 }, zone: 'C', density: 'medium' }],
  // A gas plant (SC4 air 60 / 12), not coal right beside the homes: P3-08 homes do not grow in a coal plant's smoke.
  [1, { type: 'placeBuilding', kind: 'gas_plant', x: 6, y: 24 }], // 4×4 on x 6..9, y 24..27: touches road x = 10
  [1, { type: 'placeBuilding', kind: 'water_pump', x: 8, y: 15 }],
  [2, { type: 'placeBuilding', kind: 'park', x: 9, y: 9 }], // P2-02: next to road x = 10, by the R zone
  [5, { type: 'placeBuilding', kind: 'police_post', x: 9, y: 12 }], // P3-05: a field, no places
  [15, { type: 'setTaxRate', zone: 'R', rate: 9 }],
  [15, { type: 'setTaxRate', zone: 'C', rate: 5 }],
  [20, { type: 'setFunding', department: 'parks', level: 50 }], // P2-03: the park effect halves at once
  [25, { type: 'takeLoan', amount: 10_000 }], // P2-03: repaid at every close from this month on
  // P3-11: every proto-3 command — ordinances (from month 2), a second loan, building funding of the gas plant (id 1:
  // the first building of the map, placed before anything grows).
  [31, { type: 'enactOrdinance', id: 'curfew' }],
  [31, { type: 'enactOrdinance', id: 'gambling' }],
  [32, { type: 'enactOrdinance', id: 'power_saving' }],
  [33, { type: 'enactOrdinance', id: 'paper_reduction' }],
  [34, { type: 'enactOrdinance', id: 'smoke_detectors' }],
  [36, { type: 'enactOrdinance', id: 'emission_checks' }],
  [50, { type: 'takeLoan', amount: 5_000 }],
  [60, { type: 'setBuildingFunding', id: 1, funding: 90 }],
  [90, { type: 'enactOrdinance', id: 'youth_sports' }], // the park stands
  [95, { type: 'enactOrdinance', id: 'neighborhood_watch' }], // the police post stands
  [130, { type: 'setFunding', department: 'police', level: 115 }],
  [400, { type: 'repealOrdinance', id: 'gambling' }],
  [410, { type: 'setBuildingFunding', id: 1, funding: 120 }],
  // P2-05/P2-06: collection from the first close; at the far end of the road, away from the homes: P3-09 a landfill is
  // a NIMBY within 32 tiles.
  [35, { type: 'zoneLandfill', rect: { x: 48, y: 21, w: 3, h: 2 } }],
  [40, { type: 'zone', rect: { x: 6, y: 30, w: 4, h: 6 }, zone: 'I', density: 'medium' }],
  // The far column of the R block: four tiles from the road, past the depth of the lots of stages 1–6 (P5-02, AP-46).
  [100, { type: 'dezone', rect: { x: 14, y: 10, w: 1, h: 2 } }],
  [200, { type: 'setTaxRate', zone: 'I', rate: 14 }],
  [200, { type: 'bulldoze', rect: { x: 9, y: 40, w: 3, h: 3 } }],
  [300, { type: 'setZoneDensity', rect: { x: 13, y: 17, w: 2, h: 2 }, density: 'low' }], // P2-01: buildings kept
  [400, { type: 'bulldoze', rect: { x: 8, y: 15, w: 1, h: 1 } }], // the pump
  [500, { type: 'setZoneDensity', rect: { x: 13, y: 17, w: 2, h: 2 }, density: 'high' }],
  [600, { type: 'bulldoze', rect: { x: 9, y: 9, w: 1, h: 1 } }], // the park: its effect goes at once
  [650, { type: 'setFunding', department: 'police', level: 30 }], // P3-02: a strike likely within months
  [1200, { type: 'setFunding', department: 'fire', level: 50 }],
  [700, { type: 'setTaxRate', zone: 'R', rate: 6 }],
  // Water again: stage 3 (P2-01: high zoning costs more; proto-3 prices, paid from the SC4 starting funds).
  [700, { type: 'placeBuilding', kind: 'water_pump', x: 8, y: 15 }],
  [710, { type: 'placeBuilding', kind: 'fire_station', x: 8, y: 37 }], // P2-04/P2-06: lowers the fire risk nearby
  // Proto-4 (P4-05): pipes under the main road and a power line beside it, then power and water underfunded — the lines
  // spark, the pipes burst and the utility departments strike — and later funded again: the pipes are repaired. After
  // the ten years the growth checks read, so the setback does not hide what they look for.
  // The pipe ends at row 20, four tiles from the gas plant: a sinkhole may wreck homes, not the city's only plant.
  [3, { type: 'buildPipe', path: straight(10, 2, 10, 20) }],
  [3, { type: 'buildPipe', path: straight(9, 15, 9, 15) }], // joins the pump at (8, 15): a network without it would water nobody
  [3, { type: 'buildPipe', path: straight(11, 20, 50, 20) }],
  [3, { type: 'buildPowerLine', path: straight(5, 2, 5, 23) }],
  [3700, { type: 'setFunding', department: 'power', level: 20 }],
  [3700, { type: 'setFunding', department: 'water', level: 0 }],
  [4300, { type: 'setFunding', department: 'water', level: 100 }],
  [4300, { type: 'setFunding', department: 'power', level: 100 }],
  [1500, { type: 'setTaxRate', zone: 'C', rate: 20 }], // C demand collapses: abandonment
  [2400, { type: 'setTaxRate', zone: 'C', rate: 7 }], // and recovers: abandoned shops are cleared
];

function simulate(seed: number, ticks: number, script = SCRIPT): GameState {
  const state = createNewGame({ seed, size: 64 });
  for (let tick = 0; tick < ticks; tick++) {
    const commands = script.filter(([t]) => t === tick).map(([, cmd]) => cmd);
    stepTick(state, commands);
  }
  return state;
}

function run(seed: number, ticks: number, script = SCRIPT): string {
  return hashState(simulate(seed, ticks, script));
}

/** Continues `state` to tick `until` with the commands of `script` still ahead of it. */
function resume(state: GameState, until: number, script = SCRIPT): GameState {
  while (state.tick < until) {
    const tick = state.tick;
    stepTick(state, script.filter(([t]) => t === tick).map(([, cmd]) => cmd));
  }
  return state;
}

/** Save → text → load, the way a slot or a file does it. */
function reload(state: GameState): GameState {
  return deserialize(parseSaveText(saveFileText(serialize(state, '2026-11-24T00:00:00.000Z'))));
}

/** The tick three month closes after `tick`. */
function threeClosesAfter(tick: number): number {
  let t = tick + 1;
  for (let closes = 0; closes < 3; t++) if (isMonthStart(t)) closes += 1;
  return t - 1;
}

describe('determinism', () => {
  it('two runs with the same seed and commands end with the same hash', () => {
    expect(run(42, 3 * YEAR)).toBe(run(42, 3 * YEAR));
  });

  it('every scripted command applies (the script exercises the map commands for real)', () => {
    for (const seed of [42, 43]) {
      const state = createNewGame({ seed, size: 64 });
      const last = Math.max(...SCRIPT.map(([t]) => t));
      for (let tick = 0; tick <= last; tick++) {
        const commands = SCRIPT.filter(([t]) => t === tick).map(([, cmd]) => cmd);
        for (const { cmd, result } of stepTick(state, commands).commands) {
          expect(result.ok, `${cmd.type} at tick ${tick}, seed ${seed}`).toBe(true);
        }
      }
    }
  });

  it('ten years of growth: same seed and log give the same hash, another seed grows another city', () => {
    const a = simulate(42, 10 * YEAR);
    expect(hashState(simulate(42, 10 * YEAR))).toBe(hashState(a));
    const b = simulate(43, 10 * YEAR);
    expect(hashState(b)).not.toBe(hashState(a));
    expect(b.world.building).not.toEqual(a.world.building);
    // The run exercises growth for real: buildings of several types appeared, some were abandoned and cleared.
    for (const state of [a, b]) {
      const zoned = state.buildings.filter((x) => x.kind === 'R' || x.kind === 'C' || x.kind === 'I');
      // P5-02: buildings take lots of up to three tiles (AP-46), so fewer of them fill the same blocks.
      expect(zoned.length).toBeGreaterThan(12);
      // P5-03: types drawn by demand (this small town stays below the 300 of its kind that open stage 2).
      expect(new Set(zoned.map((x) => x.developer)).size).toBeGreaterThan(2);
      expect(state.nextBuildingId - 1).toBeGreaterThan(zoned.length + 3); // cleared (and rebuilt) ids are gone
      expect(state.stats.population).toBeGreaterThan(0);
    }
  });

  it('the proto-3 commands change the city: ordinances, loans, building funding and a strike are in its state', () => {
    const state = simulate(42, 2 * YEAR + 10);
    expect(state.economy.ordinances).toEqual(['curfew', 'emission_checks', 'neighborhood_watch', 'paper_reduction', 'power_saving', 'smoke_detectors', 'youth_sports']);
    expect(state.economy.loans).toHaveLength(2);
    expect(state.buildings.find((b) => b.id === 1)).toMatchObject({ kind: 'gas_plant', funding: 120 });
    expect(state.economy.history.some((m) => m.gambling === 100)).toBe(true);
  });

  it('save → load in the middle of a month gives the same hash three closes later', () => {
    const at = 2 * YEAR + 15;
    const until = threeClosesAfter(at);
    const straight = simulate(42, until);
    const first = simulate(42, at);
    const loaded = reload(first);
    expect(hashState(loaded)).toBe(hashState(first));
    expect(hashState(resume(loaded, until))).toBe(hashState(straight));
  });

  it('save → load in the middle of a strike gives the same hash three closes later', () => {
    const state = createNewGame({ seed: 42, size: 64 });
    // The police at 30 % from tick 650: run to the first mid-month day of a strike.
    while (!(state.economy.strikes.police && state.tick % 30 === 12) && state.tick < 6 * YEAR) {
      const tick = state.tick;
      stepTick(state, SCRIPT.filter(([t]) => t === tick).map(([, cmd]) => cmd));
    }
    expect(state.economy.strikes.police).not.toBeNull();
    const at = state.tick;
    const until = threeClosesAfter(at);
    const straight = simulate(42, until);
    const loaded = reload(state);
    expect(loaded.economy.strikes).toEqual(state.economy.strikes);
    expect(hashState(resume(loaded, until))).toBe(hashState(straight));
    expect(hashState(resume(state, until))).toBe(hashState(straight));
  });

  it('save → load with broken pipes and during a utility strike (P4-05) gives the same hash three closes later', () => {
    const state = createNewGame({ seed: 42, size: 64 });
    const step = (): void => {
      const tick = state.tick;
      stepTick(state, SCRIPT.filter(([t]) => t === tick).map(([, cmd]) => cmd));
    };
    // Power at 20 % and water at 0 % from tick 3 700: run to a mid-month day with a broken pipe, then to one of a utility strike.
    const broken = (): boolean => state.world.pipe.some((p) => p === 2);
    while (!(broken() && state.tick % 30 === 7) && state.tick < 4300) step();
    expect(broken()).toBe(true);
    for (const condition of [() => true, () => state.economy.strikes.power !== null || state.economy.strikes.water !== null]) {
      while (!(condition() && state.tick % 30 === 7) && state.tick < 4300) step();
      expect(condition()).toBe(true);
      const at = state.tick;
      const until = threeClosesAfter(at);
      const straight = simulate(42, until);
      const loaded = reload(state);
      expect(Array.from(loaded.world.pipe)).toEqual(Array.from(state.world.pipe));
      expect(loaded.economy.strikes).toEqual(state.economy.strikes);
      expect(hashState(resume(loaded, until))).toBe(hashState(straight));
      expect(hashState(resume(state, until))).toBe(hashState(straight));
    }
    // Wear went on all along (P4-03): the plant has aged and the loaded city aged the same way.
    expect(state.buildings.find((b) => b.id === 1)!.wear).toBeGreaterThan(0);
  });

  it('a different seed or command log gives a different hash', () => {
    const base = run(42, YEAR);
    expect(run(43, YEAR)).not.toBe(base);
    expect(run(42, YEAR, SCRIPT.slice(1))).not.toBe(base);
  });

  it('replaying a session command log reproduces the session state', () => {
    const session = new GameSession(createNewGame({ seed: 7, size: 64 }), { speed: 1 });
    session.step(10);
    session.dispatch({ type: 'setTaxRate', zone: 'R', rate: 12 });
    session.dispatch(road(30, 1, 30, 62));
    // Nothing is built without power (P3-08): a gas plant on the road, away from the homes.
    session.dispatch({ type: 'placeBuilding', kind: 'gas_plant', x: 31, y: 44 });
    // P4-01: power goes by lines, not along the road: a line from the plant up to the zones below.
    session.dispatch({ type: 'buildPowerLine', path: Array.from({ length: 19 }, (_, k) => ({ x: 33, y: 43 - k })) });
    session.step(50);
    session.setSpeed(0);
    session.dispatch({ type: 'setTaxRate', zone: 'C', rate: 2 }); // applied immediately while paused
    session.dispatch({ type: 'zone', rect: { x: 31, y: 5, w: 3, h: 20 }, zone: 'R' });
    session.dispatch({ type: 'zone', rect: { x: 34, y: 5, w: 2, h: 20 }, zone: 'C' });
    expect(session.undo().result.ok).toBe(true); // P2-D52: the C zoning is reversed by a logged command
    session.setSpeed(2);
    session.dispatch({ type: 'bulldoze', rect: { x: 29, y: 10, w: 3, h: 2 } });
    session.step(100);
    // P2-D53: a fire station (1×2) put over the grown R district with Shift replaces the houses in the way.
    const { world } = session.state;
    const { w, h } = placeableSpec('fire_station');
    const footprint = Array.from({ length: w * h }, (_, k) => (6 + Math.floor(k / w)) * world.width + 32 + (k % w));
    const inTheWay = [...new Set(footprint.map((i) => world.building[i] ?? 0))].filter((id) => id !== 0);
    expect(inTheWay.length).toBeGreaterThan(0);
    session.dispatch({ type: 'placeBuilding', kind: 'fire_station', x: 32, y: 6, replace: true });
    session.step(30);
    expect(session.state.buildings.some((b) => b.kind === 'fire_station' && b.x === 32 && b.y === 6)).toBe(true);
    for (const id of inTheWay) expect(session.state.buildingIndex.has(id)).toBe(false);
    expect(session.commandLog.map((e) => e.cmd.type)).toEqual([
      'setTaxRate',
      'buildRoad',
      'placeBuilding',
      'buildPowerLine',
      'setTaxRate',
      'zone',
      'zone',
      'undo',
      'bulldoze',
      'placeBuilding',
    ]);

    const script = session.commandLog.map(({ tick, cmd }) => [tick, cmd] as [number, Command]);
    expect(run(7, session.state.tick, script)).toBe(hashState(session.state));
  });
});
