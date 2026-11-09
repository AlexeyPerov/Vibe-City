// A list of flat records (buildings) stored by columns: whole numbers become the smallest typed array
// that holds them, strings an enum (distinct values + codes), anything else a plain JSON column.
// ~18 bytes per building instead of ~130 as JSON objects: what keeps a dense 64×64 save under 200 KB.

import { corrupted } from './errors.ts';
import { isPlainObject } from './json.ts';
import { decodeTyped, encodeTyped, TYPED_ARRAYS, type TypedArrayName, type TypedBlob } from './typed.ts';

export type Column =
  /** Numbers. */
  | TypedBlob
  /** Strings: `values[codes[i]]`. */
  | { type: 'enum'; values: string[]; codes: TypedBlob }
  /** Anything else JSON can hold (booleans, null, objects, mixed). */
  | { type: 'json'; values: unknown[] };

export interface RecordTable {
  count: number;
  /** Column order is the field order of the records. */
  columns: Record<string, Column>;
}

type Row = Record<string, unknown>;

/** The smallest integer array for `[min, max]`, or `null` when only Float64 fits. */
function intType(min: number, max: number): TypedArrayName | null {
  if (min >= 0) {
    if (max <= 0xff) return 'Uint8Array';
    if (max <= 0xffff) return 'Uint16Array';
    if (max <= 0xffff_ffff) return 'Uint32Array';
    return null;
  }
  if (min >= -0x80 && max <= 0x7f) return 'Int8Array';
  if (min >= -0x8000 && max <= 0x7fff) return 'Int16Array';
  if (min >= -0x8000_0000 && max <= 0x7fff_ffff) return 'Int32Array';
  return null;
}

function numberColumn(values: number[], path: string): TypedBlob {
  let min = 0;
  let max = 0;
  let integers = true;
  for (const v of values) {
    if (!Number.isFinite(v)) throw new TypeError(`serialize: ${path} holds a non-finite number`);
    if (!Number.isInteger(v)) integers = false;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const type = (integers && intType(min, max)) || 'Float64Array';
  return encodeTyped(TYPED_ARRAYS[type].from(values));
}

function enumColumn(values: string[]): Column {
  const distinct: string[] = [];
  const codeOf = new Map<string, number>();
  const codes = values.map((v) => {
    let code = codeOf.get(v);
    if (code === undefined) {
      code = distinct.length;
      codeOf.set(v, code);
      distinct.push(v);
    }
    return code;
  });
  const type = intType(0, distinct.length) ?? 'Uint32Array';
  return { type: 'enum', values: distinct, codes: encodeTyped(TYPED_ARRAYS[type].from(codes)) };
}

/**
 * Encodes records that all have the same fields. `copyJson` checks and copies values of JSON columns.
 * Records with different field sets are a programming error (they would not survive a round trip).
 */
export function encodeTable(
  records: readonly object[],
  path: string,
  copyJson: (value: unknown, path: string) => unknown,
): RecordTable {
  const first = records[0];
  if (first === undefined) return { count: 0, columns: {} };
  const keys = Object.keys(first);
  records.forEach((record, i) => {
    const own = Object.keys(record);
    if (own.length !== keys.length || own.some((k) => !keys.includes(k))) {
      throw new TypeError(`serialize: ${path}[${i}] has other fields than ${path}[0]`);
    }
  });
  const columns: Record<string, Column> = {};
  for (const key of keys) {
    const values = records.map((r) => (r as Row)[key]);
    const columnPath = `${path}.${key}`;
    if (values.every((v) => typeof v === 'number')) columns[key] = numberColumn(values as number[], columnPath);
    else if (values.every((v) => typeof v === 'string')) columns[key] = enumColumn(values as string[]);
    else columns[key] = { type: 'json', values: values.map((v, i) => copyJson(v, `${path}[${i}].${key}`)) };
  }
  return { count: records.length, columns };
}

function decodeColumn(column: unknown, count: number, path: string): ArrayLike<unknown> {
  if (!isPlainObject(column)) throw corrupted(`${path}: expected a column`);
  if (column.type === 'json') {
    if (!Array.isArray(column.values) || column.values.length !== count) throw corrupted(`${path}: expected ${count} values`);
    return structuredClone(column.values) as unknown[];
  }
  if (column.type === 'enum') {
    const { values } = column;
    if (!Array.isArray(values) || !values.every((v) => typeof v === 'string')) throw corrupted(`${path}: bad enum values`);
    const codes = decodeTyped(column.codes, `${path}.codes`, { length: count });
    return Array.from(codes, (code) => {
      const value = values[code];
      if (value === undefined) throw corrupted(`${path}: enum code ${code} out of range`);
      return value;
    });
  }
  return decodeTyped(column, path, { length: count });
}

/** Records back from `encodeTable`, fields in column order. */
export function decodeTable(table: unknown, path: string): Row[] {
  if (!isPlainObject(table) || !isPlainObject(table.columns)) throw corrupted(`${path}: expected { count, columns }`);
  const { count, columns: data } = table as { count: unknown; columns: Row };
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw corrupted(`${path}.count: bad count`);
  const keys = Object.keys(data);
  if (count > 0 && keys.length === 0) throw corrupted(`${path}: records without columns`);
  if (keys.includes('__proto__')) throw corrupted(`${path}: bad column name`);
  const columns = keys.map((key) => decodeColumn(data[key], count, `${path}.${key}`));
  const rows: Row[] = [];
  for (let i = 0; i < count; i++) {
    const row: Row = {};
    keys.forEach((key, c) => {
      row[key] = columns[c]![i];
    });
    rows.push(row);
  }
  return rows;
}
