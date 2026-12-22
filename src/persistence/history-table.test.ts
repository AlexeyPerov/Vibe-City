import { describe, expect, it } from 'vitest';
import { EXPENSE_LINES } from '../core/config/civic.ts';
import type { MonthReport } from '../core/state.ts';
import { isSaveError } from './errors.ts';
import { decodeHistory, encodeHistory, HISTORY_COLUMNS } from './history-table.ts';
import type { JsonObject } from './json.ts';
import { denseCity, grownTown } from './test-cities.ts';
import { encodeTyped } from './typed.ts';

const PATH = 'state.economy.history';

function corruptedBy(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (isSaveError(error, 'corrupted')) return error.message;
    throw error;
  }
  throw new Error('no error');
}

describe('budget history as a column table (P2-07)', () => {
  it('rows of a real city come back equal: cash flows and float demand (no legacy rows since v3)', () => {
    const town = grownTown(3 * 360 + 15);
    const rows = town.economy.history;
    expect(rows.some((r) => !Number.isInteger(r.demand.R) || !Number.isInteger(r.demand.C) || !Number.isInteger(r.demand.I))).toBe(true);
    const table = encodeHistory(rows, PATH);
    expect(table.count).toBe(rows.length);
    expect(Object.keys(table.columns)).toEqual(HISTORY_COLUMNS);
    expect(HISTORY_COLUMNS).not.toContain('legacy');
    const back = decodeHistory(JSON.parse(JSON.stringify(table)), PATH);
    expect(back).toEqual(rows);
    // Typed columns, not JSON: whole numbers in the smallest array, demand as Float64.
    const float = (['R', 'C', 'I'] as const).find((z) => rows.some((r) => !Number.isInteger(r.demand[z])))!;
    expect(table.columns[`demand.${float}`]).toMatchObject({ type: 'Float64Array' });
    expect(table.columns['expenses.police']).toMatchObject({ type: 'Uint8Array' });
  });

  it('a full 120-month history takes a fraction of its JSON size; an empty history stays empty', () => {
    const { history } = denseCity(200).economy;
    expect(history).toHaveLength(120);
    const json = JSON.stringify(history, null, 2).length;
    const table = JSON.stringify(encodeHistory(history, PATH), null, 2).length;
    expect(table).toBeLessThan(json / 4);
    expect(encodeHistory([], PATH)).toEqual({ count: 0, columns: {} });
    expect(decodeHistory({ count: 0, columns: {} }, PATH)).toEqual([]);
  });

  it('negative funds and large whole numbers survive', () => {
    const [row] = grownTown(45).economy.history;
    const poor: MonthReport = { ...row!, funds: -1_234_567, operatingNet: -9_999_999 };
    poor.cashflow = { ...row!.cashflow, openingFunds: 3_000_000_000, closingFunds: -1_234_567 };
    expect(decodeHistory(encodeHistory([poor, row!], PATH), PATH)).toEqual([poor, row]);
  });

  it('rows of another shape are corrupted with the path', () => {
    const [row] = grownTown(45).economy.history as unknown as JsonObject[];
    const cases: [unknown, RegExp][] = [
      ['text', /history\[0\]: expected a month report/],
      [{ ...row, income: undefined }, /history\[0\]\.income: expected an object/],
      [{ ...row, extra: 1 }, /history\[0\]\.extra: not a field of the report/],
      [{ ...row, expenses: { ...(row!.expenses as JsonObject), parking: 3 } }, /expenses\.parking: not a field/],
      [{ ...row, demand: { R: 1, C: 2 } }, /demand\.I: missing/],
      [{ ...row, cashflow: null }, /cashflow: expected an object/],
      [{ ...row, legacy: false }, /history\[0\]\.legacy: not a field of the report/],
    ];
    const missing: JsonObject = { ...row };
    delete missing.populationEnd;
    cases.push([missing, /populationEnd: missing/]);
    for (const [bad, message] of cases) expect(corruptedBy(() => encodeHistory([bad], PATH))).toMatch(message);
  });

  it('a damaged table is corrupted: missing or unknown columns (the legacy flag of v2 included), wrong lengths', () => {
    const rows = grownTown(100).economy.history;
    const edit = (change: (columns: JsonObject) => void): unknown => {
      const table = JSON.parse(JSON.stringify(encodeHistory(rows, PATH))) as { columns: JsonObject };
      change(table.columns);
      return table;
    };
    const n = rows.length;
    const cases: [unknown, RegExp][] = [
      [edit((c) => delete c['income.R']), /history\.columns\.income\.R: missing/],
      [edit((c) => (c.bonus = encodeTyped(new Uint8Array(n)))), /history\.columns\.bonus: not a column/],
      [edit((c) => (c.legacy = encodeTyped(new Uint8Array(n)))), /history\.columns\.legacy: not a column/],
      [edit((c) => (c.funds = encodeTyped(new Int32Array(n + 1)))), /history\.funds: expected \d+ values/],
      [{ rows }, /history: expected \{ count, columns \}/],
    ];
    for (const [table, message] of cases) expect(corruptedBy(() => decodeHistory(table, PATH))).toMatch(message);
  });

  it('every expense line has its column', () => {
    for (const line of EXPENSE_LINES) expect(HISTORY_COLUMNS).toContain(`expenses.${line}`);
  });
});
