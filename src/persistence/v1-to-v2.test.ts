import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openLedger } from '../core/contracts.ts';
import { hashState } from '../core/hash.ts';
import { fork } from '../core/rng.ts';
import type { Command } from '../core/rules/commands.ts';
import { adaptationActive, adaptationScale } from '../core/sim/adaptation.ts';
import { computeStats } from '../core/sim/economy.ts';
import { stepTick } from '../core/sim/tick.ts';
import { proto2StateIssue } from '../core/state-check.ts';
import { defaultFunding, INCIDENT_SALT, V1_EXPENSE_LINES, type GameState } from '../core/state.ts';
import { DensityCode, isRciZone } from '../core/types.ts';
import { v1Projection, V1_HISTORY_MONTHS } from '../core/v1-projection.ts';
import { PROTO2_BUILDING_FIELDS } from '../core/world/buildings.ts';
import { isSaveError } from './errors.ts';
import { deserialize, parseSaveText, saveFileText, serialize, type SaveFile } from './format.ts';
import { decodeHistory } from './history-table.ts';
import type { JsonObject } from './json.ts';
import { migrate } from './migrations.ts';
import { decodeTable } from './table.ts';
import { grownTown, runScript } from './test-cities.ts';

const SAVED_AT = '2026-11-13T12:00:00.000Z';

/** The immutable first-prototype files (fixtures/saves/legacy/README.md) and the adaptation they get. */
const GOLDEN = [
  { file: 'golden-v1.json', tick: 3240, adaptation: { startTick: 3240, endTick: 3240 + 24 * 30 } },
  { file: 'golden-v1-midmonth.json', tick: 400, adaptation: { startTick: 390, endTick: 390 + 24 * 30 } },
] as const;

const goldenText = (file: string) => readFileSync(new URL(`../../fixtures/saves/legacy/${file}`, import.meta.url), 'utf8');
const golden = (file: string): JsonObject => parseSaveText(goldenText(file)) as JsonObject;

/** A budget row as the first prototype wrote it. */
function v1Row(r: JsonObject): JsonObject {
  const expenses = r.expenses as JsonObject;
  return {
    monthStartTick: r.monthStartTick,
    funds: r.funds,
    income: r.income,
    expenses: Object.fromEntries(V1_EXPENSE_LINES.map((line) => [line, expenses[line]])),
    population: r.population,
    demand: r.demand,
  };
}

/** A save as an interim proto-2 build wrote it (P2-00 … P2-06): version 1, history as JSON rows. */
function asInterimFile(file: SaveFile): JsonObject {
  const data = structuredClone(file) as unknown as JsonObject;
  const state = data.state as JsonObject;
  const economy = state.economy as JsonObject;
  economy.history = decodeHistory(economy.history, 'history');
  data.version = 1;
  state.version = 1;
  return data;
}

/** A save as the T20 code wrote it: the interim file without anything proto-2 added. */
function asV1File(file: SaveFile): JsonObject {
  const data = asInterimFile(file);
  const state = data.state as JsonObject;
  delete (state.world as { layers: JsonObject }).layers.density;
  const columns = (state.buildings as { columns: JsonObject }).columns;
  for (const field of PROTO2_BUILDING_FIELDS) delete columns[field];
  for (const key of ['options', 'incidents', 'adaptation', 'waste']) delete state[key];
  const economy = state.economy as JsonObject;
  for (const key of ['funding', 'loan', 'ledger']) delete economy[key];
  economy.history = (economy.history as JsonObject[]).slice(-V1_HISTORY_MONTHS).map(v1Row);
  if (economy.lastMonth) economy.lastMonth = v1Row(economy.lastMonth as JsonObject);
  return data;
}

function corruptedBy(data: unknown): string {
  try {
    deserialize(data);
  } catch (error) {
    if (isSaveError(error, 'corrupted')) return error.message;
    throw error;
  }
  throw new Error('loaded');
}

const viaText = (state: GameState) => deserialize(parseSaveText(saveFileText(serialize(state, SAVED_AT))));

describe('v1 → v2 migration of the golden v1 files (P2-07, GAME_DESIGN §6)', () => {
  for (const g of GOLDEN) {
    it(`${g.file}: buildings, money, date, seed, taxes, history and RNG kept; neutral proto-2 parts; adaptation ${g.adaptation.startTick}–${g.adaptation.endTick}`, () => {
      const data = golden(g.file);
      const before = JSON.stringify(data);
      const file = data.state as JsonObject;
      const state = deserialize(data);
      expect(JSON.stringify(data)).toBe(before); // the migration works on a copy

      expect(state.version).toBe(2);
      expect(state.tick).toBe(g.tick);
      expect(state.meta).toEqual(file.meta);
      expect(state.rng).toEqual(file.rng);
      for (const key of ['nextBuildingId', 'growth', 'stats', 'flags', 'cooldowns'] as const) expect(state[key], key).toEqual(file[key]);
      const economy = file.economy as JsonObject;
      for (const key of ['funds', 'taxRates', 'effectiveTaxRates', 'demand', 'deficitStreak'] as const) {
        expect(state.economy[key], key).toEqual(economy[key]);
      }
      expect(v1Projection(state).buildings).toEqual(decodeTable(file.buildings, 'buildings'));
      expect(state.buildings.length).toBeGreaterThan(100);

      // Legacy rows: the v1 values, the new lines at 0, no invented cash flow.
      const rows = economy.history as JsonObject[];
      expect(state.economy.history.map((r) => v1Row(r as unknown as JsonObject))).toEqual(rows);
      for (const row of state.economy.history) {
        expect(row).toMatchObject({ legacy: true, cashflow: null, populationForTaxes: row.population, populationEnd: row.population });
        expect(row.expenses.police + row.expenses.waste + row.expenses.loanInterest).toBe(0);
        expect(row.operatingNet).toBe(row.income.R + row.income.C + row.income.I - row.expenses.roads - row.expenses.power - row.expenses.water);
      }
      expect(state.economy.lastMonth).toBe(state.economy.history.at(-1));

      const { zone, density } = state.world;
      for (let i = 0; i < zone.length; i++) {
        expect(density[i], `tile ${i}`).toBe(isRciZone(zone[i] ?? 0) ? DensityCode.high : DensityCode.none);
      }
      for (const b of state.buildings) {
        expect(b).toMatchObject({ education: 40, health: 50, waste: 0, wasteRemainder: 0 });
        expect(b.abandonCause).toBe(b.state === 'abandoned' ? 'decline' : 'none');
      }
      expect(state.economy.funding).toEqual(defaultFunding());
      expect(state.economy.loan).toBeNull();
      expect(state.economy.ledger).toEqual(openLedger(economy.funds as number));
      expect(state.options).toEqual({ localFires: true });
      expect(state.incidents.rng).toEqual(fork(state.meta.seed, INCIDENT_SALT));
      expect(state.waste).toEqual({ street: [], landfill: [] });
      expect(state.adaptation).toEqual(g.adaptation);
      expect(proto2StateIssue(state)).toBeNull();
    });
  }

  it('the migrated file is a complete v2 file: the strict v2 reader takes it without any migration', () => {
    const migrated = migrate(golden('golden-v1-midmonth.json') as never, 2);
    expect(migrated.version).toBe(2);
    const state = migrated.state as JsonObject;
    expect(state.version).toBe(2);
    expect(Object.keys((state.world as { layers: JsonObject }).layers)).toContain('density');
    expect(Object.keys((state.buildings as { columns: JsonObject }).columns)).toEqual(expect.arrayContaining([...PROTO2_BUILDING_FIELDS]));
    expect((state.economy as JsonObject).history).toMatchObject({ count: 13 }); // the months closed by tick 400
    const strict = deserialize(migrated, { migrations: {} });
    expect(hashState(strict)).toBe(hashState(deserialize(golden('golden-v1-midmonth.json'))));
  });

  it('a migrated city loses nothing at once: through the 24 months of adaptation no fire, no lost building or resident, no new charge', () => {
    const state = deserialize(golden('golden-v1.json'));
    const start = { population: computeStats(state).population, active: state.buildings.filter((b) => b.state === 'active').length, funds: state.economy.funds };
    expect(adaptationScale(state)).toBe(0);
    while (adaptationActive(state)) {
      stepTick(state);
      expect(state.buildings.some((b) => b.abandonCause === 'fire'), `fire at ${state.tick}`).toBe(false);
    }
    expect(state.tick).toBe(GOLDEN[0].adaptation.endTick);
    expect(adaptationScale(state)).toBe(1);
    expect(state.stats.population).toBeGreaterThanOrEqual(start.population);
    expect(state.buildings.filter((b) => b.state === 'active').length).toBeGreaterThanOrEqual(start.active);
    expect(state.economy.funds).toBeGreaterThan(start.funds);
    // Waste is made (the ramp), and with no landfill in a v1 city it waits on the street for collection.
    expect(state.buildings.some((b) => b.waste > 0)).toBe(true);
  });

  it('the mid-month city goes on: the next close writes a full row from the funds of the migration, old rows stay legacy', () => {
    const state = deserialize(golden('golden-v1-midmonth.json'));
    const funds = state.economy.funds;
    while (state.tick < 420) stepTick(state);
    const row = state.economy.lastMonth!;
    expect(row.monthStartTick).toBe(390);
    expect(row.legacy).toBe(false);
    expect(row.cashflow!.openingFunds).toBe(funds);
    expect(row.cashflow!.closingFunds).toBe(row.funds);
    expect(state.economy.history.slice(0, -1).every((r) => r.legacy)).toBe(true);
    expect(proto2StateIssue(state)).toBeNull();
  });
});

describe('a migrated city in v2 saves (P2-07)', () => {
  const SCRIPT: [number, Command][] = [
    [405, { type: 'setFunding', department: 'waste', level: 50 }],
    [410, { type: 'takeLoan' }],
    [430, { type: 'zoneLandfill', rect: { x: 21, y: 5, w: 3, h: 1 } }],
    [470, { type: 'setFunding', department: 'police', level: 25 }],
  ];
  const run = (state: GameState, until: number) => runScript(state, until, SCRIPT);

  it('reloading keeps funding, loan, waste and the adaptation: nothing goes back to the defaults, the grace is not restarted', () => {
    const state = run(deserialize(golden('golden-v1-midmonth.json')), 400 + 5 * 30 + 7);
    expect(state.economy.funding.waste).toBe(50);
    expect(state.economy.loan).not.toBeNull();
    expect(state.buildings.some((b) => b.waste > 0 || b.wasteRemainder > 0)).toBe(true);
    expect(state.waste.landfill.length).toBeGreaterThan(0);
    const once = viaText(state);
    const twice = viaText(once);
    for (const loaded of [once, twice]) {
      expect(hashState(loaded)).toBe(hashState(state));
      expect(loaded.adaptation).toEqual(GOLDEN[1].adaptation);
      expect(loaded.economy.funding).toEqual(state.economy.funding);
      expect(loaded.economy.loan).toEqual(state.economy.loan);
      expect(loaded.economy.ledger).toEqual(state.economy.ledger);
      expect(loaded.waste).toEqual(state.waste);
      expect(loaded.buildings).toEqual(state.buildings);
      expect(loaded.incidents).toEqual(state.incidents);
    }
  });

  for (const at of [415, 449, 450, 1109, 1110]) {
    it(`a reload at tick ${at} (${at % 30 === 0 ? 'right after a month close' : at % 30 === 29 ? 'the last day of a month' : 'mid-month'}${at >= 1109 ? ', end of the adaptation' : ''}) gives the same future as a straight run`, () => {
      const until = at + 75;
      const straight = run(deserialize(golden('golden-v1-midmonth.json')), until);
      const first = run(deserialize(golden('golden-v1-midmonth.json')), at);
      const resumed = run(viaText(first), until);
      expect(hashState(resumed)).toBe(hashState(straight));
    });
  }
});

describe('interim v1 files of proto-2 builds before v2 (P2-D11)', () => {
  it('a full interim file is the same proto-2 city: no adaptation, exactly the state it was written from', () => {
    const town = grownTown(2 * 360 + 15);
    const loaded = deserialize(asInterimFile(serialize(town, SAVED_AT)));
    expect(loaded.adaptation).toBeNull();
    expect(hashState(loaded)).toBe(hashState(town));
  });

  it('parts an early build did not write yet are filled; rows without `legacy` become legacy; still no adaptation', () => {
    const town = grownTown(200);
    const data = asInterimFile(serialize(town, SAVED_AT));
    const state = data.state as JsonObject;
    const economy = state.economy as JsonObject;
    delete state.waste;
    delete economy.loan;
    delete economy.ledger;
    const fields = ['populationForTaxes', 'populationEnd', 'operatingNet', 'cashflow', 'legacy'];
    for (const row of economy.history as JsonObject[]) for (const key of fields) delete row[key];
    for (const key of fields) delete (economy.lastMonth as JsonObject)[key];
    const loaded = deserialize(data);
    expect(loaded.adaptation).toBeNull();
    expect(loaded.waste).toEqual({ street: [], landfill: [] });
    expect(loaded.economy.loan).toBeNull();
    expect(loaded.economy.ledger).toEqual(openLedger(town.economy.funds));
    expect(loaded.economy.history.every((r) => r.legacy && r.cashflow === null)).toBe(true);
    expect(loaded.economy.lastMonth).toBe(loaded.economy.history.at(-1));
    expect(hashState(v1Projection(loaded))).toBe(hashState(v1Projection(town)));
  });

  it('a first-prototype copy of a proto-2 city (no `adaptation` key) is a v1 city: it gets the adaptation', () => {
    const town = grownTown(2 * 360 + 15);
    const loaded = deserialize(asV1File(serialize(town, SAVED_AT)));
    expect(loaded.adaptation).toEqual({ startTick: 720, endTick: 1440 });
    expect(hashState(v1Projection(loaded))).toBe(hashState(v1Projection(town)));
  });
});

describe('a broken v1 file stays corrupted: the migration hides no damage', () => {
  const edit = (change: (state: JsonObject) => void): unknown => {
    const data = golden('golden-v1-midmonth.json');
    change(data.state as JsonObject);
    return data;
  };
  const economy = (s: JsonObject) => s.economy as JsonObject;

  it('reports the path of what is wrong', () => {
    const cases: [unknown, RegExp][] = [
      [edit((s) => (((s.world as JsonObject).layers as JsonObject).zone = { type: 'Uint8Array', base64: '@@' })), /layers\.zone: not valid base64/],
      [edit((s) => ((s.buildings as JsonObject).columns = 'none')), /state\.buildings: expected \{ count, columns \}/],
      [edit((s) => delete (economy(s).history as JsonObject[])[3]!.income), /history\[3\]\.income: missing/],
      [edit((s) => (((economy(s).history as JsonObject[])[0]!.expenses as JsonObject).roads = 'many')), /history\[0\]\.expenses\.roads/],
      [edit((s) => (economy(s).history = 'none')), /history: expected \{ count, columns \}/],
      [edit((s) => (s.tick = -5)), /state\.tick/],
      [edit((s) => (s.version = 7)), /state\.version: expected 2/],
      [edit((s) => ((s.meta as JsonObject).seed = 'x')), /state\.meta\.seed/],
    ];
    for (const [data, message] of cases) expect(corruptedBy(data)).toMatch(message);
    expect(corruptedBy({ format: 'city-builder-save', version: 1, state: 'nothing' })).toMatch(/state: expected an object/);
  });

  it('an unknown building kind in a v1 file is corrupted', () => {
    const data = golden('golden-v1-midmonth.json');
    const columns = ((data.state as JsonObject).buildings as { columns: { kind: { values: string[] } } }).columns;
    columns.kind.values[0] = 'Q';
    expect(corruptedBy(data)).toMatch(/kind: unknown kind/);
  });
});
