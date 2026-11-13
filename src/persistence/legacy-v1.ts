// Interim reading of v1 saves while proto-2 grows (P2-00 → P2-07). A file written before proto-2 has
// no density layer, no proto-2 building columns and no proto-2 state fields: the loader fills what is
// absent with neutral values — density `high` on R/C/I (GAME_DESIGN proto-2 §6), neutral building
// fields, the defaults of `PROTO2_STATE_PATHS` (a ledger that opens with the funds of the file), and
// budget rows marked `legacy` without an invented cash flow (P2-03) — so old cities, the fixtures and
// the golden v1 keep loading and keep their v1 projection (`core/v1-projection.ts`). Whatever is
// present is checked as strictly as the rest of the file. P2-07 replaces this with the one v1 → v2
// migration (version 2, the adaptation window, legacy history rows) and makes v2 files complete.

import { EXPENSE_LINES } from '../core/config/civic.ts';
import { proto2StateDefault, PROTO2_STATE_PATHS } from '../core/state.ts';
import type { BuildingState } from '../core/types.ts';
import { neutralBuildingFields, PROTO2_BUILDING_FIELDS } from '../core/world/buildings.ts';
import { legacyDensityLayer } from '../core/world/density.ts';
import type { LayerName, World } from '../core/world/world.ts';
import { copyJson, isPlainObject, type JsonObject } from './json.ts';

/** Derives the proto-2 layers a v1 world lacks (`missing`) from its v1 layers. */
export function fillLegacyLayers(world: World, missing: readonly LayerName[]): void {
  for (const name of missing) {
    if (name === 'density') world.density.set(legacyDensityLayer(world.zone));
    else throw new Error(`No v1 default for layer ${name}`);
  }
}

/** Adds the neutral proto-2 fields a decoded v1 building record lacks (in place). */
export function fillLegacyBuildingFields(records: Record<string, unknown>[]): void {
  for (const record of records) {
    const neutral = neutralBuildingFields(record.state as BuildingState);
    for (const field of PROTO2_BUILDING_FIELDS) {
      if (!Object.hasOwn(record, field)) record[field] = neutral[field];
    }
  }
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
 * A row of another shape is left alone for the shape check.
 */
export function fillLegacyReport(row: unknown): void {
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

/**
 * Adds the neutral proto-2 parts a v1 state (its JSON part) lacks, in place. A parent that is not an
 * object is left alone: the shape check reports it.
 */
export function fillLegacyState(state: JsonObject): void {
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
  if (isPlainObject(economy)) {
    if (Array.isArray(economy.history)) for (const row of economy.history) fillLegacyReport(row);
    fillLegacyReport(economy.lastMonth);
  }
}
