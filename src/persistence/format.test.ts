import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import type { Command } from '../core/rules/commands.ts';
import { newContext } from '../core/rules/test-helpers.ts';
import { burnBuilding } from '../core/sim/growth-actions.ts';
import type { ZoneBuilding } from '../core/sim/growth-rules.ts';
import { stepTick } from '../core/sim/tick.ts';
import { createNewGame, defaultFunding, type GameState } from '../core/state.ts';
import { DensityCode } from '../core/types.ts';
import { MAX_STORED_MASS } from '../core/world/waste-store.ts';
import { isSaveError, type SaveErrorCode } from './errors.ts';
import { deserialize, parseSaveText, SAVE_VERSION, saveFileText, serialize, type SaveFile } from './format.ts';
import { decodeHistory, encodeHistory } from './history-table.ts';
import type { JsonObject } from './json.ts';
import { denseCity, grownTown, runScript, TOWN_SCRIPT } from './test-cities.ts';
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
    expect(SAVE_VERSION).toBe(2);
    expect(file).toMatchObject({ format: 'city-builder-save', version: 2, savedAt: SAVED_AT, name: 'Fresh', state: { version: 2, adaptation: null } });
    const loaded = deserialize(viaText(file));
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.meta.createdAt).toBe(state.meta.createdAt);
    expect(loaded.world.building).toBeInstanceOf(Int32Array);
    expect(loaded.world.roadNet).toBeInstanceOf(Uint16Array);
    expect(loaded.buildingIndex.size).toBe(0);
  });

  it('a grown town (buildings, history, flags, cooldowns, growth counters) keeps every field', () => {
    const state = grownTown(2 * 360 + 15);
    expect(state.buildings.length).toBeGreaterThan(20);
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
    // v2 writes the history as a column table (P2-07), `lastMonth` as a plain report.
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
      [N - 5, { type: 'takeLoan' }],
      [N - 3, { type: 'setFunding', department: 'parks', level: 40 }],
      [N + 10, { type: 'setFunding', department: 'parks', level: 80 }],
      [N + 40, { type: 'takeLoan' }], // refused: one loan at a time
    ];
    const run = (state: ReturnType<typeof grownTown>, until: number): typeof state => runScript(state, until, script);
    const straight = run(grownTown(0), N + M);
    const first = run(grownTown(0), N);
    expect(first.economy.loan).not.toBeNull();
    expect(first.economy.ledger.loanDraws).toBe(10_000);
    const loaded = deserialize(viaText(serialize(first, SAVED_AT)));
    expect(loaded.economy.ledger).toEqual(first.economy.ledger);
    expect(loaded.economy.loan).toEqual(first.economy.loan);
    expect(loaded.economy.history).toEqual(first.economy.history);
    const resumed = run(loaded, N + M);
    expect(hashState(resumed)).toBe(hashState(straight));
    expect(resumed.economy.loan?.monthsPaid).toBe(3);
    expect(resumed.economy.history.slice(-3).map((r) => r.cashflow!.principalPaid)).toEqual([166, 166, 166]);
  });

  it('services, waste and fires (P2-06): a mid-month save keeps indicators, backlogs, landfill, incident RNG; the future is the same', () => {
    const N = 3 * 360 + 12;
    const M = 4 * 30; // across four month closes
    const script: [number, Command][] = [
      ...TOWN_SCRIPT,
      [30, { type: 'zoneLandfill', rect: { x: 11, y: 25, w: 3, h: 1 } }],
      [720, { type: 'placeBuilding', kind: 'fire_station', x: 6, y: 24 }],
      [N - 5, { type: 'setFunding', department: 'waste', level: 0 }], // intake stops: backlogs grow
      [N + 20, { type: 'setFunding', department: 'waste', level: 100 }],
    ];
    const run = (state: ReturnType<typeof grownTown>, until: number): typeof state => runScript(state, until, script);
    const straight = run(grownTown(0), N + M);
    const first = run(grownTown(0), N);
    expect(first.waste.landfill.length).toBeGreaterThan(0);
    expect(first.buildings.some((b) => b.kind === 'R' && b.education !== 40)).toBe(true);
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
        [30, { type: 'zoneLandfill', rect: { x: 11, y: 25, w: 3, h: 1 } }],
        [720, { type: 'placeBuilding', kind: 'fire_station', x: 6, y: 24 }],
        [725, { type: 'placeBuilding', kind: 'school', x: 6, y: 27 }],
        [at - 2, { type: 'takeLoan' }],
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
    a.economy.taxRates.R = 20;
    a.world.road[5] = 1;
    a.buildings[0]!.level = 3;
    expect(b.economy.taxRates.R).not.toBe(20);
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
  // 240 KB (DECISIONS P2-D22; the stress-64 fixture with real waste and indicator columns is ~210 KB).
  it('a dense 64×64 with ~3 000 buildings and a full history: ≤ 240 KB and serialize + deserialize ≤ 200 ms', () => {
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
    expect(bytes).toBeLessThanOrEqual(240 * 1024);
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

  it('a version without a migration path: unknown_format', () => {
    expectSaveError(() => deserialize({ ...editable(file), version: 0 }), 'unknown_format', /migration/);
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
 * The grown town with a burnt house and the street pile of its backlog. Its own fires stopped making
 * one: a town of ~340 residents is below the population ramp that local fires follow (P2-D56), and
 * it is too broke for the bulldozer.
 */
function townWithPile(): GameState {
  const state = grownTown(3 * 360 + 15);
  const house = state.buildings.find((b) => b.kind === 'R' && b.state === 'active' && b.waste > 0) as ZoneBuilding;
  burnBuilding(state, newContext(), house);
  return state;
}

describe('save format v2: strict proto-2 parts (P2-07)', () => {
  const base = serialize(townWithPile(), SAVED_AT);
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

  it('a v2 file is not filled in: a missing proto-2 part is corrupted', () => {
    const cases: [unknown, RegExp][] = [
      [edit((s) => delete (s.world as { layers: JsonObject }).layers.density), /layers\.density: missing/],
      [edit((s) => delete (s.buildings as { columns: JsonObject }).columns.education), /education: missing/],
      [edit((s) => delete s.waste), /state\.waste: missing/],
      [edit((s) => delete s.adaptation), /state\.adaptation: missing/],
      [edit((s) => delete s.incidents), /state\.incidents: missing/],
      [edit((s) => delete economy(s).ledger), /state\.economy\.ledger: missing/],
      [edit((s) => delete economy(s).funding), /state\.economy\.funding: missing/],
      [edit((s) => delete (economy(s).history as { columns: JsonObject }).columns.legacy), /history\.columns\.legacy: missing/],
    ];
    for (const [data, message] of cases) expectSaveError(() => deserialize(data), 'corrupted', message);
  });

  it('values out of bounds or inconsistent are corrupted: density, kinds, indicators, mass, funding, debt, ledger, report rows, RNG, adaptation', () => {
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
      [edit((s) => (s.adaptation = { startTick: 900, endTick: 300 })), /state\.adaptation/],
      [edit((s) => (s.adaptation = { startTick: 0, endTick: 720, extra: 1 })), /state\.adaptation/],
      // P2-03: the money must add up.
      [edit((s) => ((economy(s).ledger as JsonObject).capitalOutflows = 7)), /ledger: ledger closes at/],
      [edit((s) => (economy(s).loan = { principal: 10_000, outstanding: 9_000, termMonths: 60, monthlyRateBp: 50, monthsPaid: 2, takenTick: 0 })), /loan\.outstanding/],
      [edit((s) => rows(s, (r) => ((r[0]!.cashflow as JsonObject).capitalOutflows = 1))), /history\[0\]\.cashflow/],
      [edit((s) => rows(s, (r) => (r[1]!.legacy = true))), /history\[1\]\.cashflow\.openingFunds: a legacy row has no cash flow/],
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
