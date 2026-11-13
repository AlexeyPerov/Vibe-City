// The one migration of proto-2: a version 1 save file becomes a version 2 file (P2-07, GAME_DESIGN
// proto-2 §6, ARCHITECTURE §6). It works on the JSON of the file — the copy `migrate` made — and adds
// what version 1 lacks with neutral values, keeping everything the file has:
// - the density layer: `high` on R/C/I tiles (their stages and merges stay allowed), `none` elsewhere;
// - the proto-2 building columns: neutral indicators, no waste, `abandonCause: decline` on abandoned;
// - the proto-2 state parts (`PROTO2_STATE_PATHS`): funding 100%, no loan, a ledger that opens with the
//   funds of the file, options, an incident RNG forked from the seed (the old RNG is untouched), an empty
//   waste store;
// - budget rows without a cash flow become `legacy` (nothing is invented about what moved through the
//   funds) and the history is written as the v2 column table (history-table.ts);
// - a first-prototype city gets the 24-month adaptation from the start of the month it was migrated in
//   (`adaptationFrom`), saved from now on and never restarted.
// Version 1 also covers the interim files proto-2 builds wrote before v2 (P2-00 … P2-06, DECISIONS
// P2-D11): they have the proto-2 parts — all or, from the earliest builds, some — and `adaptation: null`.
// Such a city was played under proto-2 rules: it gets no adaptation, only the parts it lacks. A file
// without the `adaptation` key is a first-prototype one. Buildings, money, date, seed, taxes, history
// and the simulation RNG are not touched (the golden v1 tests compare the v1 projection hash).
// Whatever looks wrong is left for the checks of `deserialize`, which report it as `corrupted`.

import { EXPENSE_LINES } from '../core/config/civic.ts';
import { adaptationFrom } from '../core/sim/adaptation.ts';
import { proto2StateDefault, PROTO2_STATE_PATHS } from '../core/state.ts';
import type { BuildingState } from '../core/types.ts';
import { neutralBuildingFields, PROTO2_BUILDING_FIELDS } from '../core/world/buildings.ts';
import { legacyDensityLayer } from '../core/world/density.ts';
import { encodeHistory } from './history-table.ts';
import { copyJson, isPlainObject, type JsonObject } from './json.ts';
import type { VersionedFile } from './migrations.ts';
import { decodeTable, encodeTable } from './table.ts';
import { decodeTyped, encodeTyped } from './typed.ts';

function isTick(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

/** The density layer from the zone layer, when the world has none. */
function addDensityLayer(world: unknown): void {
  if (!isPlainObject(world) || !isPlainObject(world.layers) || Object.hasOwn(world.layers, 'density')) return;
  const { width, height, layers } = world;
  if (typeof width !== 'number' || typeof height !== 'number' || !Object.hasOwn(layers, 'zone')) return;
  const zone = decodeTyped(layers.zone, 'state.world.layers.zone', { type: 'Uint8Array', length: width * height });
  layers.density = encodeTyped(Uint8Array.from(legacyDensityLayer(zone)));
}

/** Neutral proto-2 columns of the building table, when it lacks them. */
function addBuildingColumns(state: JsonObject): void {
  const table = state.buildings;
  if (!isPlainObject(table) || !isPlainObject(table.columns) || table.count === 0) return;
  const columns = table.columns;
  if (PROTO2_BUILDING_FIELDS.every((field) => Object.hasOwn(columns, field))) return;
  const records = decodeTable(table, 'state.buildings');
  for (const record of records) {
    const neutral = neutralBuildingFields(record.state as BuildingState);
    for (const field of PROTO2_BUILDING_FIELDS) {
      if (!Object.hasOwn(record, field)) record[field] = neutral[field];
    }
  }
  state.buildings = encodeTable(records, 'state.buildings', copyJson);
}

function sumNumbers(record: JsonObject): number {
  let total = 0;
  for (const value of Object.values(record)) if (typeof value === 'number') total += value;
  return total;
}

/**
 * A budget row written before P2-03 (no `legacy` field) becomes a legacy row, in place: the new
 * expense lines at 0, both populations equal to `population`, the operating result from its income and
 * expenses, and no cash flow — what moved through the funds that month is not known (GAME_DESIGN §6).
 * A row of another shape is left alone for the checks.
 */
export function toLegacyReport(row: unknown): void {
  if (!isPlainObject(row) || Object.hasOwn(row, 'legacy')) return;
  const { income, expenses, population } = row;
  if (!isPlainObject(income) || !isPlainObject(expenses) || typeof population !== 'number') return;
  for (const line of EXPENSE_LINES) if (!Object.hasOwn(expenses, line)) expenses[line] = 0;
  row.populationForTaxes = population;
  row.populationEnd = population;
  row.operatingNet = sumNumbers(income) - sumNumbers(expenses);
  row.cashflow = null;
  row.legacy = true;
}

/** The neutral proto-2 parts the state lacks (`PROTO2_STATE_PATHS`), in place. */
function addStateParts(state: JsonObject): void {
  const { meta, economy } = state;
  const seed = isPlainObject(meta) && typeof meta.seed === 'number' ? meta.seed : 0;
  const funds = isPlainObject(economy) && typeof economy.funds === 'number' ? economy.funds : 0;
  for (const path of PROTO2_STATE_PATHS) {
    let parent: unknown = state;
    for (const key of path.slice(0, -1)) parent = isPlainObject(parent) ? parent[key] : undefined;
    const key = path[path.length - 1]!;
    if (isPlainObject(parent) && !Object.hasOwn(parent, key)) {
      parent[key] = copyJson(proto2StateDefault(path, seed, funds), path.join('.'));
    }
  }
}

/** Version 1 → version 2 (see the top of the file). Changes `file` in place and returns it. */
export function migrateV1ToV2(file: VersionedFile): VersionedFile {
  const { state } = file;
  if (isPlainObject(state)) {
    const firstPrototype = !Object.hasOwn(state, 'adaptation');
    addDensityLayer(state.world);
    addBuildingColumns(state);
    addStateParts(state);
    if (firstPrototype) state.adaptation = isTick(state.tick) ? adaptationFrom(state.tick) : null;
    const { economy } = state;
    if (isPlainObject(economy)) {
      toLegacyReport(economy.lastMonth);
      if (Array.isArray(economy.history)) {
        for (const row of economy.history) toLegacyReport(row);
        economy.history = encodeHistory(economy.history, 'state.economy.history');
      }
    }
    // A literal: a later v2 → v3 step starts from what this one wrote.
    if (state.version === 1) state.version = 2;
  }
  file.version = 2;
  return file;
}
