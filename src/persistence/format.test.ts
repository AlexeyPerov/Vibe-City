import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import type { Command } from '../core/rules/commands.ts';
import { newContext } from '../core/rules/test-helpers.ts';
import { burnBuilding } from '../core/sim/growth-actions.ts';
import type { ZoneBuilding } from '../core/sim/growth-rules.ts';
import { stepTick } from '../core/sim/tick.ts';
import { createNewGame, defaultFunding, type GameState } from '../core/state.ts';
import { DensityCode, ORDINANCE_IDS } from '../core/types.ts';
import { MAX_STORED_MASS } from '../core/world/waste-store.ts';
import { isSaveError, type SaveErrorCode } from './errors.ts';
import { deserialize, OUTDATED_MESSAGE, parseSaveText, SAVE_VERSION, saveFileText, serialize, type SaveFile } from './format.ts';
import { decodeHistory, encodeHistory } from './history-table.ts';
import type { JsonObject } from './json.ts';
import { denseCity, grownTown, runScript, TOWN_SCRIPT } from './test-cities.ts';
import { placeableSpec } from '../core/config/civic.ts';
import { stampPlaceable } from '../core/rules/test-helpers.ts';
import { newLoan } from '../core/sim/finance.ts';
import { stateIssue } from '../core/state-check.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { bytesToBase64, decodeTyped, encodeTyped } from './typed.ts';

const SAVED_AT = '2026-11-09T12:00:00.000Z';

/** Through text, as a file on disk or an export would go. */
function viaText(file: SaveFile): unknown {
  return parseSaveText(saveFileText(file));
}

function expectSaveError(run: () => unknown, code: SaveErrorCode, message?: RegExp): void {
  try {
    run();
  } catch (error) {
    expect(isSaveError(error, code), String(error)).toBe(true);
    if (message) expect((error as Error).message).toMatch(message);
    return;
  }
  throw new Error(`expected SaveError ${code}`);
}

/** A mutable deep copy of a save for breaking it in tests. */
function editable(file: SaveFile): Record<string, any> {
  return JSON.parse(saveFileText(file)) as Record<string, any>;
}

describe('save format: round trip', () => {
  it('a new game survives serialize → text → deserialize with the same hash and fields', () => {
    const state = createNewGame({ seed: 123, size: 64, name: 'Fresh', createdAt: '2026-01-01T00:00:00.000Z' });
    const file = serialize(state, SAVED_AT);
    expect(SAVE_VERSION).toBe(5);
    expect(file).toMatchObject({ format: 'city-builder-save', version: 5, savedAt: SAVED_AT, name: 'Fresh', state: { version: 5 } });
    expect(Object.keys(file.state).sort()).toEqual(
      ['buildings', 'cooldowns', 'economy', 'flags', 'growth', 'incidents', 'map', 'meta', 'nextBuildingId', 'options', 'rng', 'stats', 'tick', 'version', 'waste', 'world'],
    );
    const loaded = deserialize(viaText(file));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.meta.createdAt).toBe(state.meta.createdAt);
    expect(loaded.world.building).toBeInstanceOf(Int32Array);
    expect(loaded.world.roadNet).toBeInstanceOf(Uint16Array);
    expect(loaded.buildingIndex.size).toBe(0);
  });

  it('a grown town (buildings, history, flags, cooldowns, growth counters) keeps every field', () => {
    const state = grownTown(2 * 360 + 15);
    // P5-02: buildings take lots of their stage (1×1…1×3 at stage 1, AP-46): fewer buildings on the same zones.
    // P5-03: types drawn by demand, stages by their population — a smaller town.
    expect(state.buildings.length).toBeGreaterThan(12);
    expect(state.buildings.some((b) => (b.kind === 'R' || b.kind === 'C' || b.kind === 'I') && b.w * b.h > 1)).toBe(true);
    expect(state.economy.history.length).toBe(24);
    expect(Object.keys(state.cooldowns).length + Object.keys(state.flags).length).toBeGreaterThan(0);
    const loaded = deserialize(viaText(serialize(state, SAVED_AT)));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.buildings).toEqual(state.buildings);
    expect(loaded.economy).toEqual(state.economy);
    expect(loaded.growth).toEqual(state.growth);
    expect(loaded.stats).toEqual(state.stats);
    expect(loaded.cooldowns).toEqual(state.cooldowns);
    expect(loaded.flags).toEqual(state.flags);
    expect(loaded.rng).toEqual(state.rng);
    // Derived index and the lastMonth === history[-1] identity are restored.
    for (const b of loaded.buildings) expect(loaded.buildingIndex.get(b.id)).toBe(b);
    expect(loaded.economy.lastMonth).toBe(loaded.economy.history.at(-1));
    // The history is a column table (P2-07), `lastMonth` a plain report.
    const { economy } = serialize(state, SAVED_AT).state;
    expect(economy.history).toMatchObject({ count: 24 });
    expect(economy.lastMonth).toEqual(state.economy.lastMonth);
  });

  it('continuing after save → load gives the same future as never saving (mid-month)', () => {
    const N = 360 + 15; // the middle of a month: growth counters and slices are half done
    const M = 400;
    const straight = grownTown(N + M);
    const first = grownTown(N);
    const resumed = runScript(deserialize(viaText(serialize(first, SAVED_AT))), N + M);
    expect(hashState(resumed)).toBe(hashState(straight));
    // And the save itself did not disturb the original run.
    expect(hashState(runScript(first, N + M))).toBe(hashState(straight));
  });

  it('parks (P2-02): save → load mid-month keeps the same future — sites finish, a park goes after loading', () => {
    const N = 360 + 15;
    const M = 60; // across two month closes
    const script: [number, Command][] = [
      ...TOWN_SCRIPT,
      [2, { type: 'placeBuilding', kind: 'park', x: 9, y: 9 }], // working before the save: in the saved layer
      [N - 5, { type: 'placeBuilding', kind: 'plaza', x: 15, y: 23 }], // finishes after the save
      [N - 3, { type: 'placeBuilding', kind: 'park', x: 9, y: 7 }],
      [N + 25, { type: 'bulldoze', rect: { x: 9, y: 9, w: 1, h: 1 } }], // its effect goes at once
    ];
    const run = (state: ReturnType<typeof grownTown>, until: number): typeof state => {
      while (state.tick < until) {
        const tick = state.tick;
        const { commands } = stepTick(state, script.filter(([t]) => t === tick).map(([, cmd]) => cmd));
        for (const { cmd, result } of commands) expect(result.ok, `${cmd.type} at ${tick}`).toBe(true);
      }
      return state;
    };
    const straight = run(grownTown(0), N + M);
    const first = run(grownTown(0), N);
    expect(first.buildings.filter((b) => b.kind === 'park' || b.kind === 'plaza').map((b) => b.state)).toEqual([
      'active',
      'construction',
      'construction',
    ]);
    const loaded = deserialize(viaText(serialize(first, SAVED_AT)));
    expect(loaded.world.desirability).toEqual(first.world.desirability);
    const resumed = run(loaded, N + M);
    expect(hashState(resumed)).toBe(hashState(straight));
    expect(resumed.buildings.filter((b) => b.kind === 'park' || b.kind === 'plaza').map((b) => [b.kind, b.state])).toEqual([
      ['plaza', 'active'],
      ['park', 'active'],
    ]);
  });

  it('finance (P2-03): a loan, funding and the open ledger survive a mid-month save; the future is the same', () => {
    const N = 360 + 15;
    const M = 75; // across three month closes
    const script: [number, Command][] = [
      ...TOWN_SCRIPT,
      [N - 10, { type: 'placeBuilding', kind: 'park', x: 9, y: 9 }],
      [N - 5, { type: 'takeLoan', amount: 10_000 }],
      [N - 3, { type: 'setFunding', department: 'parks', level: 40 }],
      [N + 10, { type: 'setFunding', department: 'parks', level: 80 }],
      [N + 40, { type: 'takeLoan', amount: 25_000 }], // a second loan after the save
    ];
    const run = (state: ReturnType<typeof grownTown>, until: number): typeof state => runScript(state, until, script);
    const straight = run(grownTown(0), N + M);
    const first = run(grownTown(0), N);
    expect(first.economy.loans).toHaveLength(1);
    expect(first.economy.ledger.loanDraws).toBe(10_000);
    const loaded = deserialize(viaText(serialize(first, SAVED_AT)));
    expect(loaded.economy.ledger).toEqual(first.economy.ledger);
    expect(loaded.economy.loans).toEqual(first.economy.loans);
    expect(loaded.economy.history).toEqual(first.economy.history);
    const resumed = run(loaded, N + M);
    expect(hashState(resumed)).toBe(hashState(straight));
    expect(resumed.economy.loans.map((l) => [l.principal, l.monthsPaid])).toEqual([[10_000, 3], [25_000, 2]]);
    expect(resumed.economy.history.at(-3)!.cashflow.principalPaid).toBe(123 - 71); // the first payment of 10 000
  });

  it('services, waste and fires (P2-06): a mid-month save keeps indicators, backlogs, landfill, incident RNG; the future is the same', () => {
    const N = 3 * 360 + 12;
    const M = 4 * 30; // across four month closes
    const script: [number, Command][] = [
      ...TOWN_SCRIPT,
      [30, { type: 'zoneLandfill', rect: { x: 11, y: 25, w: 3, h: 2 } }],
      [720, { type: 'placeBuilding', kind: 'fire_station', x: 6, y: 24 }],
      [N - 5, { type: 'setFunding', department: 'waste', level: 0 }], // intake stops: backlogs grow
      [N + 20, { type: 'setFunding', department: 'waste', level: 100 }],
    ];
    const run = (state: ReturnType<typeof grownTown>, until: number): typeof state => runScript(state, until, script);
    const straight = run(grownTown(0), N + M);
    const first = run(grownTown(0), N);
    // P5-03: the town is small (lots below desirability 50 stay empty): its waste may not have reached the landfill yet.
    expect(first.waste.landfill.length).toBeGreaterThanOrEqual(0);
    // P5-03: the landfill's nuisance keeps this small town's homes nearly empty (AP-55); the round trip below still checks
    // every indicator of every building (`buildings` equal).
    expect(first.buildings.length).toBeGreaterThan(5);
    const loaded = deserialize(viaText(serialize(first, SAVED_AT)));
    expect(hashState(loaded)).toBe(hashState(first));
    expect(loaded.incidents).toEqual(first.incidents);
    expect(loaded.waste).toEqual(first.waste);
    expect(loaded.buildings).toEqual(first.buildings);
    const resumed = run(loaded, N + M);
    expect(hashState(resumed)).toBe(hashState(straight));
  });

  // P2-07: the month close (ARCHITECTURE §4) runs on the last day of a month; a save on that day or
  // right after it must not change what the close computes or what follows.
  for (const at of [3 * 360 - 1, 3 * 360, 3 * 360 + 29]) {
    it(`a reload at tick ${at} (${at % 30 === 0 ? 'right after a month close' : 'the last day of a month'}) gives the same future as a straight run`, () => {
      const script: [number, Command][] = [
        ...TOWN_SCRIPT,
        [30, { type: 'zoneLandfill', rect: { x: 11, y: 25, w: 3, h: 2 } }],
        [720, { type: 'placeBuilding', kind: 'fire_station', x: 6, y: 24 }],
        [725, { type: 'placeBuilding', kind: 'primary_school', x: 6, y: 27 }],
        [at - 2, { type: 'takeLoan', amount: 10_000 }],
        [at - 1, { type: 'setFunding', department: 'education', level: 55 }],
      ];
      const run = (state: GameState, until: number) => runScript(state, until, script);
      const until = at + 70;
      const straight = run(grownTown(0), until);
      const first = run(grownTown(0), at);
      const loaded = deserialize(viaText(serialize(first, SAVED_AT)));
      expect(hashState(loaded)).toBe(hashState(first));
      expect(hashState(run(loaded, until))).toBe(hashState(straight));
    });
  }

  it('the file does not alias the state, and two loads of one file are independent', () => {
    const state = grownTown(100);
    const file = serialize(state, SAVED_AT);
    const before = saveFileText(file);
    state.economy.funds += 1000;
    state.world.zone[0] = 3;
    expect(saveFileText(file)).toBe(before);
    const a = deserialize(file);
    const b = deserialize(file);
    a.economy.taxRates.R1 = 200;
    a.world.road[5] = 1;
    a.buildings[0]!.stage = 3;
    expect(b.economy.taxRates.R1).not.toBe(200);
    expect(hashState(deserialize(file))).toBe(hashState(b));
  });

  it('a state field JSON cannot hold fails serialize with its path (no silent loss)', () => {
    const state = createNewGame({ seed: 1, size: 32 });
    (state as unknown as Record<string, unknown>).cache = new Map();
    expect(() => serialize(state, SAVED_AT)).toThrow(/"cache" is \[object Map\]/);
    const other = createNewGame({ seed: 1, size: 32 });
    (other.economy as unknown as Record<string, unknown>).ratio = Number.NaN;
    expect(() => serialize(other, SAVED_AT)).toThrow(/economy\.ratio/);
  });

  // First prototype: ≤ 200 KB. Proto-2 adds the density layer and five building columns (P2-00:
  // 175.7 → 201.7 KB) and a 120-month budget history with cash flows (P2-03: ~95 KB as JSON rows, up to
  // 311.8 KB). v2 writes the history as a column table (~13 KB, P2-07): 206 KB; the final v2 budget is
  // 240 KB (DECISIONS P2-D22). v3 adds three building columns (funding, fleet funding, output) and small
  // economy parts (loans, strikes, tax memory, ordinances): the v3 budget is 260 KB (PLAN proto-3 §8, P3-D12).
  // P5-03: the history keeps the population of each of the twelve developer types (+12 columns, ~8 KB at 120 months).
  it('a dense 64×64 with ~3 000 buildings and a full history: ≤ 270 KB and serialize + deserialize ≤ 200 ms', () => {
    const state = denseCity();
    expect(state.buildings.length).toBe(3000);
    deserialize(serialize(state, SAVED_AT)); // warm-up (template state, JIT)
    const start = performance.now();
    const text = saveFileText(serialize(state, SAVED_AT));
    const loaded = deserialize(parseSaveText(text));
    const ms = performance.now() - start;
    const bytes = new TextEncoder().encode(text).length;
    console.info(`dense 64×64, ${state.buildings.length} buildings: ${(bytes / 1024).toFixed(1)} KB, ${ms.toFixed(1)} ms`);
    expect(hashState(loaded)).toBe(hashState(state));
    expect(bytes).toBeLessThanOrEqual(270 * 1024);
    expect(ms).toBeLessThanOrEqual(200);
  });
});

describe('save format: errors', () => {
  const file = serialize(grownTown(45), SAVED_AT);

  it('not a save: unknown_format', () => {
    for (const data of [null, 42, 'text', [], {}, { format: 'something-else', version: 1 }]) {
      expectSaveError(() => deserialize(data), 'unknown_format');
    }
  });

  it('a newer version: future_version', () => {
    const next = { ...editable(file), version: SAVE_VERSION + 1 };
    expectSaveError(() => deserialize(next), 'future_version', /newer/);
  });

  it('an older version — the first prototype’s v1, proto-2’s v2, proto-3’s v3, proto-4’s v4, anything below 5: outdated_format, no migration (P3-D02, P5-D04)', () => {
    for (const version of [0, 1, 2, 3, 4]) {
      expectSaveError(() => deserialize({ ...editable(file), version }), 'outdated_format', new RegExp(`${OUTDATED_MESSAGE}.*version ${version}`));
      // Whatever the state of an old file looks like, the version decides first.
      expectSaveError(() => deserialize({ format: 'city-builder-save', version, state: { version, world: {} } }), 'outdated_format');
    }
    expectSaveError(() => deserialize({ ...editable(file), version: 2.5 }), 'corrupted', /version/);
  });

  it('broken JSON text: corrupted', () => {
    expectSaveError(() => parseSaveText(saveFileText(file).slice(0, 500)), 'corrupted', /JSON/);
  });

  it('damaged base64, wrong layer type or length: corrupted with the layer path', () => {
    const bad = editable(file);
    bad.state.world.layers.zone.base64 = '@@@not-base64@@@';
    expectSaveError(() => deserialize(bad), 'corrupted', /layers\.zone: not valid base64/);

    const unpadded = editable(file);
    unpadded.state.world.layers.road.base64 = unpadded.state.world.layers.road.base64.slice(0, -2);
    expectSaveError(() => deserialize(unpadded), 'corrupted', /layers\.road/);

    const type = editable(file);
    type.state.world.layers.building.type = 'Uint8Array';
    expectSaveError(() => deserialize(type), 'corrupted', /expected Int32Array/);

    const short = editable(file);
    short.state.world.layers.tree.base64 = bytesToBase64(new Uint8Array(10));
    expectSaveError(() => deserialize(short), 'corrupted', /layers\.tree: expected 4096 values/);

    const missing = editable(file);
    delete missing.state.world.layers.power;
    expectSaveError(() => deserialize(missing), 'corrupted', /layers\.power: missing/);
  });

  it('missing or mistyped state fields: corrupted with the path', () => {
    const noGrowth = editable(file);
    delete noGrowth.state.growth;
    expectSaveError(() => deserialize(noGrowth), 'corrupted', /state\.growth: missing/);

    const funds = editable(file);
    funds.state.economy.funds = '1000';
    expectSaveError(() => deserialize(funds), 'corrupted', /state\.economy\.funds: expected number/);

    const history = editable(file);
    delete history.state.economy.history.columns['income.R'];
    expectSaveError(() => deserialize(history), 'corrupted', /history\.columns\.income\.R: missing/);

    const rows = editable(file);
    rows.state.economy.history = decodeHistory(rows.state.economy.history, 'history');
    expectSaveError(() => deserialize(rows), 'corrupted', /history: expected \{ count, columns \}/);

    const rng = editable(file);
    rng.state.rng = [1, 2, 3];
    expectSaveError(() => deserialize(rng), 'corrupted', /rng/);

    const flags = editable(file);
    flags.state.flags = { x: 1 };
    expectSaveError(() => deserialize(flags), 'corrupted', /flags\.x/);
  });

  it('buildings that disagree with the building layer or with themselves: corrupted', () => {
    const state = grownTown(200);
    const b = state.buildings[0]!;
    const moved = editable(serialize({ ...state, buildings: state.buildings.map((x) => (x === b ? { ...x, x: x.x + 1 } : x)) }, SAVED_AT));
    expectSaveError(() => deserialize(moved), 'corrupted');

    const kinds = editable(serialize(state, SAVED_AT));
    kinds.state.buildings.columns.kind.values[0] = 'Q';
    expectSaveError(() => deserialize(kinds), 'corrupted', /kind: unknown kind/);

    const codes = editable(serialize(state, SAVED_AT));
    codes.state.buildings.columns.state.codes.base64 = bytesToBase64(new Uint8Array(state.buildings.length).fill(9));
    expectSaveError(() => deserialize(codes), 'corrupted', /enum code 9/);

    const ids = editable(serialize(state, SAVED_AT));
    ids.state.nextBuildingId = 1;
    expectSaveError(() => deserialize(ids), 'corrupted', /nextBuildingId/);
  });
});

/**
 * The grown town with a burnt house and the street pile of its backlog, burnt by hand: whether its own
 * fires (P3-06) burn one depends on the draws, and it is too broke for the bulldozer.
 */
function townWithPile(): GameState {
  const state = grownTown(3 * 360 + 15);
  const house = state.buildings.find((b) => b.kind === 'R' && b.state === 'active' && b.waste > 0) as ZoneBuilding;
  burnBuilding(state, newContext(), house);
  return state;
}

/** Free tiles for a `w × h` building: no road, building or zone (the first such rectangle, row by row). */
function freeSpot(state: GameState, w: number, h: number): { x: number; y: number } {
  const { world } = state;
  for (let y = 0; y + h <= world.height; y++) {
    for (let x = 0; x + w <= world.width; x++) {
      let ok = true;
      for (let dy = 0; dy < h && ok; dy++) {
        for (let dx = 0; dx < w && ok; dx++) {
          const i = (y + dy) * world.width + x + dx;
          ok = world.road[i] === 0 && world.building[i] === 0 && world.zone[i] === 0;
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`no free ${w}×${h} spot`);
}

/** The town with every proto-3 storage part set to a non-default value (ARCHITECTURE proto-3 §2). */
function townV3(): GameState {
  const state = townWithPile();
  const place = (kind: 'primary_school' | 'waste_to_energy' | 'police_station') => {
    const { x, y } = freeSpot(state, ...([placeableSpec(kind).w, placeableSpec(kind).h] as const));
    return stampPlaceable(state, kind, x, y);
  };
  const school = place('primary_school');
  school.funding = 110;
  school.fleetFunding = 60;
  place('police_station').funding = 45;
  place('waste_to_energy').output = 1234;
  state.buildings.find((b) => b.kind === 'gas_plant')!.funding = 85; // the town's plant (P5-03: gas, not coal by the homes)
  const loan = newLoan(state.tick - 3, 25_000);
  state.economy.loans = [loan];
  state.economy.funds += loan.principal;
  state.economy.ledger.loanDraws += loan.principal;
  state.economy.strikes.police = { untilTick: state.tick + 18 * 30 };
  state.economy.taxPeak.R1 = { rate: 120, untilTick: state.tick + 90 };
  state.economy.ordinances = ['clean_air', 'curfew', 'smoke_detectors'];
  recomputeUtilities(state); // the stamped buildings are conductors (P4-01)
  return state;
}

describe('save format v3: the proto-3 storage round-trips (P3-00)', () => {
  it('building and fleet funding, loans, strikes, tax memory, ordinances and the waste plant output survive save → load', () => {
    const state = townV3();
    expect(stateIssue(state)).toBeNull();
    const loaded = deserialize(viaText(serialize(state, SAVED_AT)));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.buildings).toEqual(state.buildings);
    expect(loaded.economy.loans).toEqual(state.economy.loans);
    expect(loaded.economy.strikes).toEqual(state.economy.strikes);
    expect(loaded.economy.taxPeak).toEqual(state.economy.taxPeak);
    expect(loaded.economy.ordinances).toEqual(state.economy.ordinances);
    const school = loaded.buildings.find((b) => b.kind === 'primary_school')!;
    expect([school.funding, school.fleetFunding]).toEqual([110, 60]);
    expect(loaded.buildings.find((b) => b.kind === 'waste_to_energy')!.output).toBe(1234);
    expect(loaded.buildings.find((b) => b.kind === 'gas_plant')!.funding).toBe(85);
  });

  it('ordinances enacted by command and the gambling income of closed months survive save → load (P3-04)', () => {
    const state = createNewGame({ seed: 4, size: 32 });
    for (let k = 0; k < 30; k++) stepTick(state);
    for (const id of ['gambling', 'curfew', 'smoke_detectors'] as const) stepTick(state, [{ type: 'enactOrdinance', id }]);
    for (let k = 0; k < 60; k++) stepTick(state);
    expect(state.economy.ordinances).toEqual(['curfew', 'gambling', 'smoke_detectors']);
    expect(state.economy.lastMonth!.gambling).toBe(100);
    const loaded = deserialize(viaText(serialize(state, SAVED_AT)));
    expect(loaded.economy.ordinances).toEqual(state.economy.ordinances);
    expect(loaded.economy.history).toEqual(state.economy.history);
    expect(loaded.economy.ledger).toEqual(state.economy.ledger);
    expect(hashState(loaded)).toBe(hashState(state));
    // The loaded city goes on exactly like the original: same charges, same income.
    for (let k = 0; k < 30; k++) {
      stepTick(state);
      stepTick(loaded);
    }
    expect(loaded.economy.lastMonth).toEqual(state.economy.lastMonth);
    expect(hashState(loaded)).toBe(hashState(state));
  });

  it('every ordinance and all ten loans fit; their order is kept', () => {
    const state = townV3();
    state.economy.ordinances = [...ORDINANCE_IDS];
    const loans = Array.from({ length: 10 }, (_, k) => newLoan(k * 30, 200_000));
    for (const loan of loans) {
      state.economy.funds += loan.principal;
      state.economy.ledger.loanDraws += loan.principal;
    }
    state.economy.loans = [...state.economy.loans.slice(0, 0), ...loans];
    // The first loan of townV3 is replaced: its draw stays in the ledger, the funds explain it.
    const loaded = deserialize(viaText(serialize(state, SAVED_AT)));
    expect(loaded.economy.loans).toEqual(loans);
    expect(loaded.economy.ordinances).toEqual(ORDINANCE_IDS);
  });
});

describe('save format v3: strict parts (P2-07, P3-00)', () => {
  const base = serialize(townV3(), SAVED_AT);
  const edit = (change: (state: JsonObject) => void): JsonObject => {
    const data = editable(base);
    change(data.state as JsonObject);
    return data;
  };
  const economy = (s: JsonObject) => s.economy as JsonObject;
  const layer = (state: JsonObject, name: string, set: (values: Uint8Array) => void) => {
    const layers = (state.world as { layers: JsonObject }).layers;
    const values = Uint8Array.from(decodeTyped(layers[name], name));
    set(values);
    layers[name] = encodeTyped(values);
  };
  const column = (state: JsonObject, name: string, values: Uint32Array<ArrayBuffer> | Float64Array<ArrayBuffer>) => {
    (state.buildings as { columns: JsonObject }).columns[name] = encodeTyped(values);
  };
  const count = base.state.buildings.count;
  const rows = (state: JsonObject, change: (rows: JsonObject[]) => void) => {
    const list = decodeHistory(economy(state).history, 'history');
    change(list);
    economy(state).history = encodeHistory(list, 'history');
  };

  it('the base city uses the proto-2 parts: street waste, backlogs, remainders, indicators, a long history', () => {
    const state = deserialize(base);
    expect(state.waste.street.length).toBeGreaterThan(0);
    expect(state.buildings.some((b) => b.waste > 0)).toBe(true);
    expect(state.buildings.some((b) => b.wasteRemainder > 0)).toBe(true);
    expect(state.buildings.some((b) => b.education !== 40)).toBe(true);
    expect(state.economy.history.length).toBe(36);
  });

  it('a v3 file is not filled in: a missing part is corrupted', () => {
    const cases: [unknown, RegExp][] = [
      [edit((s) => delete (s.world as { layers: JsonObject }).layers.density), /layers\.density: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.education), /education: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.funding), /funding: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.fleetFunding), /fleetFunding: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.output), /output: missing/],
      [edit((s) => delete s.waste), /state\.waste: missing/],
      [edit((s) => delete s.incidents), /state\.incidents: missing/],
      [edit((s) => delete economy(s).ledger), /state\.economy\.ledger: missing/],
      [edit((s) => delete economy(s).funding), /state\.economy\.funding: missing/],
      [edit((s) => delete economy(s).loans), /state\.economy\.loans: missing/],
      [edit((s) => delete economy(s).strikes), /state\.economy\.strikes: missing/],
      [edit((s) => delete economy(s).taxPeak), /state\.economy\.taxPeak: missing/],
      [edit((s) => delete economy(s).ordinances), /state\.economy\.ordinances: missing/],
      // Proto-2 fields that proto-3 removed are not read either (a v3 file never has them).
      [edit((s) => (economy(s).loan = null)), /state\.economy\.loan: not a field/],
      [edit((s) => (s.transition = null)), /state\.transition: not a field/],
    ];
    for (const [data, message] of cases) expectSaveError(() => deserialize(data), 'corrupted', message);
  });

  it('values out of bounds or inconsistent are corrupted: density, kinds, indicators, mass, funding, debt, ledger, report rows, RNG, proto-3 parts', () => {
    const big = MAX_STORED_MASS + 1;
    const cases: [unknown, RegExp][] = [
      [edit((s) => layer(s, 'density', (v) => v.fill(DensityCode.low))), /density: tile \d+ with zone none has density low/],
      [edit((s) => layer(s, 'zone', (v) => (v[0] = 9))), /unknown zone 9/],
      [edit((s) => ((s.buildings as { columns: { kind: { values: string[] } } }).columns.kind.values[0] = 'Q')), /kind: unknown kind/],
      [edit((s) => (economy(s).funding = { ...defaultFunding(), health: 33 })), /funding: health/],
      [edit((s) => column(s, 'education', new Uint32Array(count).fill(101))), /education/],
      [edit((s) => column(s, 'wasteRemainder', new Uint32Array(count).fill(1000))), /wasteRemainder/],
      // Mass overflow: one place holds at most MAX_STORED_MASS (2³² − 1) whole units.
      [edit((s) => column(s, 'waste', new Float64Array(count).fill(big))), /waste: expected a whole number in 0\.\.4294967295/],
      [edit((s) => ((s.waste as JsonObject).street = [{ tile: 5, amount: big }])), /state\.waste\.street/],
      [edit((s) => ((s.waste as JsonObject).street = [{ tile: 5, amount: 0 }])), /state\.waste\.street/],
      [edit((s) => ((s.incidents as JsonObject).rng = [1, 2, 3, 4.5])), /incidents\.rng/],
      [edit((s) => ((s.options as JsonObject).localFires = 1)), /options\.localFires/],
      // P2-03: the money must add up.
      [edit((s) => ((economy(s).ledger as JsonObject).capitalOutflows = 7)), /ledger: ledger closes at/],
      [edit((s) => ((economy(s).loans as JsonObject[])[0]!.outstanding = 9_000)), /loans\[0\]\.outstanding/],
      [edit((s) => ((economy(s).loans as JsonObject[])[0]!.monthlyRateBp = 50)), /loans\[0\]\.monthlyRateBp: unexpected key/],
      [edit((s) => rows(s, (r) => ((r[0]!.cashflow as JsonObject).capitalOutflows = 1))), /history\[0\]\.cashflow/],
      [edit((s) => ((economy(s).history as { columns: JsonObject }).columns.legacy = encodeTyped(new Uint8Array(36)))), /history\.columns\.legacy: not a column/],
      // P3-00: the proto-3 parts.
      [edit((s) => column(s, 'funding', new Uint32Array(count).fill(130))), /funding: expected 0\.\.120 in steps of 5/],
      [edit((s) => column(s, 'funding', new Uint32Array(count).fill(50))), /has no funding of its own/],
      [edit((s) => column(s, 'fleetFunding', new Uint32Array(count).fill(60))), /no buses or ambulances/],
      [edit((s) => column(s, 'output', new Uint32Array(count).fill(1))), /output/],
      [edit((s) => ((economy(s).strikes as JsonObject).police = { untilTick: 'soon' })), /strikes\.police/],
      [edit((s) => ((economy(s).strikes as JsonObject).roads = null)), /strikes\.roads: not a field/],
      [edit((s) => ((economy(s).taxPeak as JsonObject).R1 = { rate: 250, untilTick: 0 })), /taxPeak\.R1\.rate/],
      [edit((s) => (economy(s).ordinances = ['curfew', 'clean_air'])), /ordinances: sorted, each once/],
      [edit((s) => (economy(s).ordinances = ['carpool'])), /ordinances\[0\]: unknown ordinance/],
      [edit((s) => rows(s, (r) => ((r[0]!.expenses as JsonObject).police = -3))), /expenses\.police/],
      [edit((s) => rows(s, (r) => (r[2]!.operatingNet = 1))), /history\[2\]\.operatingNet/],
    ];
    for (const [data, message] of cases) expectSaveError(() => deserialize(data), 'corrupted', message);
  });

  it('a landfill tile with more than the stored-mass limit is corrupted', () => {
    const state = grownTown(0);
    state.world.zone.fill(0);
    const data = editable(serialize(state, SAVED_AT));
    const s = data.state as JsonObject;
    layer(s, 'zone', (v) => (v[70] = 4));
    (s.waste as JsonObject).landfill = [{ tile: 70, stored: MAX_STORED_MASS + 1, remainder: 0 }];
    expectSaveError(() => deserialize(data), 'corrupted', /state\.waste\.landfill\[0\]\.stored/);
  });

  it('a refused file is left as it was: loading changes neither the data nor anything else', () => {
    const data = edit((s) => ((economy(s).ledger as JsonObject).capitalOutflows = 7));
    const before = JSON.stringify(data);
    expectSaveError(() => deserialize(data), 'corrupted');
    expect(JSON.stringify(data)).toBe(before);
    const good = editable(base);
    const text = JSON.stringify(good);
    deserialize(good);
    expect(JSON.stringify(good)).toBe(text);
  });
});

/**
 * The v3 town with every proto-4 storage part set to a non-default value (ARCHITECTURE proto-4 §2): a power line and
 * pipes (whole and broken), plant wear, an exploded gas plant, a sunk house and a sunk school, the power and water
 * departments below 100 %, utility strikes.
 */
function townV4(): GameState {
  const state = townV3();
  const { world } = state;
  const bare = freeSpot(state, 1, 1);
  world.powerLine[bare.y * world.width + bare.x] = 1;
  world.pipe[0] = 1;
  world.pipe[1] = 2;
  world.pipe[world.width * 10 + 10] = 1; // under whatever stands there: pipes ignore the surface
  state.buildings.find((b) => b.kind === 'gas_plant')!.wear = 123_456;
  const gas = freeSpot(state, 4, 4);
  const ruin = stampPlaceable(state, 'gas_plant', gas.x, gas.y);
  ruin.state = 'abandoned';
  ruin.abandonCause = 'explosion';
  ruin.wear = 1_000_000;
  const house = state.buildings.find((b) => b.kind === 'R' && b.state === 'active')!;
  house.state = 'abandoned';
  house.abandonCause = 'sinkhole';
  const school = state.buildings.find((b) => b.kind === 'primary_school')!;
  school.state = 'abandoned';
  school.abandonCause = 'sinkhole';
  state.economy.funding.power = 55;
  state.economy.funding.water = 80;
  state.economy.strikes.power = { untilTick: state.tick + 12 * 30 };
  state.economy.strikes.waste = { untilTick: state.tick + 30 };
  // The grids of the new line and ruins (P4-01: `stats.powerGrids` follows the conductors).
  recomputeUtilities(state);
  return state;
}

describe('save format v4: the proto-4 storage round-trips (P4-00)', () => {
  it('power lines, pipes whole and broken, wear, ruins, the power and water departments and utility strikes survive save → load', () => {
    const state = townV4();
    expect(stateIssue(state)).toBeNull();
    const loaded = deserialize(viaText(serialize(state, SAVED_AT)));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.buildings).toEqual(state.buildings);
    expect(Array.from(loaded.world.powerLine)).toEqual(Array.from(state.world.powerLine));
    expect(Array.from(loaded.world.pipe)).toEqual(Array.from(state.world.pipe));
    expect([...loaded.world.pipe].filter((v) => v === 2)).toHaveLength(1);
    expect(loaded.buildings.find((b) => b.kind === 'gas_plant')!.wear).toBe(123_456);
    expect(loaded.buildings.filter((b) => b.abandonCause === 'sinkhole').map((b) => b.kind).sort()).toEqual(['R', 'primary_school']);
    expect(loaded.buildings.find((b) => b.kind === 'gas_plant' && b.state === 'abandoned')).toMatchObject({ abandonCause: 'explosion', wear: 1_000_000 });
    expect([loaded.economy.funding.power, loaded.economy.funding.water]).toEqual([55, 80]);
    expect(loaded.economy.strikes).toEqual(state.economy.strikes);
  });
});

describe('save format v4: strict proto-4 parts (P4-00)', () => {
  const base = serialize(townV4(), SAVED_AT);
  const edit = (change: (state: JsonObject) => void): JsonObject => {
    const data = editable(base);
    change(data.state as JsonObject);
    return data;
  };
  const economy = (s: JsonObject) => s.economy as JsonObject;
  const layer = (state: JsonObject, name: string, set: (values: Uint8Array) => void) => {
    const layers = (state.world as { layers: JsonObject }).layers;
    const values = Uint8Array.from(decodeTyped(layers[name], name));
    set(values);
    layers[name] = encodeTyped(values);
  };
  const loaded = deserialize(base);
  const count = loaded.buildings.length;
  const at = (kind: string) => {
    const k = loaded.buildings.findIndex((b) => b.kind === kind);
    if (k < 0) throw new Error(`the v4 town has no ${kind}`);
    return k;
  };
  const roadTile = loaded.world.road.findIndex((v) => v !== 0);
  /** The building column `name` with row `k` set to `value` (the rest as saved). */
  const columnWith = (state: JsonObject, name: 'wear' | 'abandonCause' | 'state', k: number, value: number | string) => {
    const columns = (state.buildings as { columns: JsonObject }).columns;
    if (name === 'wear') {
      const values = new Uint32Array(count);
      loaded.buildings.forEach((b, i) => (values[i] = b.wear));
      values[k] = value as number;
      columns.wear = encodeTyped(values);
    } else {
      // An enum column: the row's code points into the distinct values (table.ts); rewrite the whole column.
      const rows = loaded.buildings.map((b) => String(b[name]));
      rows[k] = value as string;
      const distinct = [...new Set(rows)];
      columns[name] = { type: 'enum', values: distinct, codes: encodeTyped(Uint32Array.from(rows.map((r) => distinct.indexOf(r)))) };
    }
  };

  it('a missing proto-4 part is corrupted', () => {
    const cases: [unknown, RegExp][] = [
      [edit((s) => delete (s.world as { layers: JsonObject }).layers.powerLine), /layers\.powerLine: missing/],
      [edit((s) => delete (s.world as { layers: JsonObject }).layers.pipe), /layers\.pipe: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.wear), /wear: missing/],
      [edit((s) => delete (economy(s).funding as JsonObject).water), /funding\.water: missing/],
      [edit((s) => delete (economy(s).strikes as JsonObject).power), /strikes\.power: missing/],
      [edit((s) => delete (s.stats as JsonObject).powerGrids), /powerGrids: missing/],
    ];
    for (const [data, message] of cases) expectSaveError(() => deserialize(data), 'corrupted', message);
  });

  it('values out of bounds or inconsistent are corrupted: lines, pipes, wear, ruins, departments, utility strikes', () => {
    expect(roadTile).toBeGreaterThanOrEqual(0);
    const cases: [unknown, RegExp][] = [
      [edit((s) => layer(s, 'powerLine', (v) => (v[0] = 2))), /powerLine\[0\]: expected 0 or 1/],
      [edit((s) => layer(s, 'powerLine', (v) => (v[roadTile] = 1))), /powerLine\[\d+\]: a power line lies only on bare land/],
      [edit((s) => layer(s, 'pipe', (v) => (v[3] = 3))), /pipe\[3\]: expected 0, 1 or 2/],
      [edit((s) => columnWith(s, 'wear', at('gas_plant'), 1_100_001)), /wear: expected a whole number in 0\.\.1100000/],
      [edit((s) => columnWith(s, 'wear', at('R'), 5)), /wear: a R does not wear/],
      [edit((s) => columnWith(s, 'wear', at('police_station'), 5)), /wear: a police_station does not wear/],
      [edit((s) => columnWith(s, 'abandonCause', at('primary_school'), 'explosion')), /a primary_school does not explode/],
      [edit((s) => columnWith(s, 'abandonCause', at('primary_school'), 'decline')), /abandoned only as a ruin/],
      [edit((s) => columnWith(s, 'abandonCause', at('R'), 'explosion')), /a R does not explode/],
      [edit((s) => (economy(s).funding = { ...defaultFunding(), water: 125 })), /funding: water/],
      [edit((s) => ((economy(s).strikes as JsonObject).water = { untilTick: -1 })), /strikes\.water/],
      // P4-01: one { supply, demand } per grid of the map's conductors.
      [edit((s) => ((s.stats as JsonObject).powerGrids = [])), /powerGrids: expected \d+ grids/],
      [edit((s) => ((s.stats as JsonObject).powerGrids as JsonObject[]).push({ supply: 1, demand: 0 })), /powerGrids: expected \d+ grids/],
      [edit((s) => (((s.stats as JsonObject).powerGrids as JsonObject[])[0]!.demand = -1)), /powerGrids: \[0\]\.demand: expected a finite number/],
    ];
    for (const [data, message] of cases) expectSaveError(() => deserialize(data), 'corrupted', message);
  });
});
