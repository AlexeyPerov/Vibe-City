// The budget history of a save as a column table (P2-07, DECISIONS P2-D22): up to 120 closed months
// (P2-03) as JSON objects were ~95 KB of a dense 64×64 save; as columns of typed arrays they are ~20 KB.
// A report is flattened into one record by a fixed schema — `income.R`, `expenses.police`,
// `cashflow.openingFunds`, … — and encoded like the building list (table.ts). Values are copied as they
// are (demand stays a float, funds may be negative); the loader checks them afterwards (template shape,
// `monthReportIssue`).

import { EXPENSE_LINES } from '../core/config/civic.ts';
import type { MonthCashflow } from '../core/contracts.ts';
import type { MonthReport } from '../core/state.ts';
import { DEVELOPER_TYPES } from '../core/types.ts';
import { corrupted } from './errors.ts';
import { copyJson, isPlainObject, type JsonObject } from './json.ts';
import { decodeTable, encodeTable, type RecordTable } from './table.ts';

const ZONES = ['R', 'C', 'I'] as const;

/** Every field of the cash flow: TypeScript fails here when `MonthCashflow` gains or loses one. */
const CASHFLOW_FIELDS = Object.keys({
  openingFunds: true,
  taxes: true,
  gambling: true,
  loanDraws: true,
  capitalOutflows: true,
  operatingExpenses: true,
  principalPaid: true,
  closingFunds: true,
} as const satisfies Record<keyof MonthCashflow, true>);

/**
 * Every field of `MonthReport` with the keys of its nested record (`null` — a plain value). TypeScript
 * fails here when the report gains or loses a field, so the table never silently drops one.
 */
const REPORT_SCHEMA = {
  monthStartTick: null,
  funds: null,
  income: ZONES,
  expenses: EXPENSE_LINES,
  population: null,
  demand: ZONES,
  populationByType: DEVELOPER_TYPES,
  populationForTaxes: null,
  populationEnd: null,
  gambling: null,
  operatingNet: null,
  cashflow: CASHFLOW_FIELDS,
} as const satisfies Record<keyof MonthReport, readonly string[] | null>;

type Field = keyof typeof REPORT_SCHEMA;
const FIELDS = Object.keys(REPORT_SCHEMA) as Field[];

/** The column names of the table, in order. */
export const HISTORY_COLUMNS: readonly string[] = FIELDS.flatMap((field) => {
  const keys = REPORT_SCHEMA[field];
  return keys === null ? [field] : keys.map((key) => `${field}.${key}`);
});

function flatten(row: unknown, path: string): JsonObject {
  if (!isPlainObject(row)) throw corrupted(`${path}: expected a month report`);
  const extra = Object.keys(row).find((key) => !Object.hasOwn(REPORT_SCHEMA, key));
  if (extra !== undefined) throw corrupted(`${path}.${extra}: not a field of the report`);
  const out: JsonObject = {};
  for (const field of FIELDS) {
    const keys = REPORT_SCHEMA[field];
    const value = row[field];
    if (!Object.hasOwn(row, field)) throw corrupted(`${path}.${field}: missing`);
    if (keys === null) {
      out[field] = value;
      continue;
    }
    if (!isPlainObject(value)) throw corrupted(`${path}.${field}: expected an object`);
    const unknown = Object.keys(value).find((key) => !(keys as readonly string[]).includes(key));
    if (unknown !== undefined) throw corrupted(`${path}.${field}.${unknown}: not a field of the report`);
    for (const key of keys) {
      if (!Object.hasOwn(value, key)) throw corrupted(`${path}.${field}.${key}: missing`);
      out[`${field}.${key}`] = value[key];
    }
  }
  return out;
}

/**
 * The history as a column table. Rows of another shape are `corrupted`; `serialize` passes rows of a
 * valid state, which always fit.
 */
export function encodeHistory(rows: readonly unknown[], path: string): RecordTable {
  return encodeTable(
    rows.map((row, k) => flatten(row, `${path}[${k}]`)),
    path,
    copyJson,
  );
}

/** Report objects back from `encodeHistory`. Columns other than `HISTORY_COLUMNS` are `corrupted`. */
export function decodeHistory(table: unknown, path: string): JsonObject[] {
  const records = decodeTable(table, path);
  if (records.length > 0) {
    const keys = Object.keys(records[0]!);
    const missing = HISTORY_COLUMNS.find((column) => !keys.includes(column));
    if (missing !== undefined) throw corrupted(`${path}.columns.${missing}: missing`);
    const extra = keys.find((key) => !HISTORY_COLUMNS.includes(key));
    if (extra !== undefined) throw corrupted(`${path}.columns.${extra}: not a column of the history`);
  }
  return records.map((record) => {
    const row: JsonObject = {};
    for (const field of FIELDS) {
      const keys = REPORT_SCHEMA[field];
      if (keys === null) {
        row[field] = record[field];
        continue;
      }
      row[field] = Object.fromEntries(keys.map((key) => [key, record[`${field}.${key}`]]));
    }
    return row;
  });
}
