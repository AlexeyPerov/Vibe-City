import { describe, expect, it } from 'vitest';
import { isSaveError } from './errors.ts';
import { copyJson } from './json.ts';
import { decodeTable, encodeTable, type Column } from './table.ts';
import { base64ToBytes, bytesToBase64, decodeTyped, encodeTyped } from './typed.ts';

describe('typed arrays in base64', () => {
  it('round-trips bytes of every length and every array type', () => {
    for (let n = 0; n < 20; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff);
      expect(base64ToBytes(bytesToBase64(bytes), 'x')).toEqual(bytes);
    }
    const big = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) & 0xff);
    expect(base64ToBytes(bytesToBase64(big), 'x')).toEqual(big);
    for (const array of [
      new Int32Array([0, -1, 2_000_000_000, -2_000_000_000]),
      new Uint16Array([0, 1, 65535]),
      new Float64Array([0.1, -0, 1e300, -2.5]),
      new Int8Array([-128, 127]),
    ]) {
      const back = decodeTyped(encodeTyped(array), 'x');
      expect(back).toBeInstanceOf(array.constructor);
      expect(Array.from(back)).toEqual(Array.from(array));
    }
  });

  it('rejects anything but strict base64 and checks type and length', () => {
    for (const text of ['A', 'AAA', 'AA=A', 'AA AA', '****', 'AAAA\n']) {
      expect(() => base64ToBytes(text, 'p'), text).toThrow(/p: not valid base64/);
    }
    const blob = encodeTyped(new Uint16Array([1, 2, 3]));
    expect(() => decodeTyped(blob, 'p', { type: 'Int32Array' })).toThrow(/expected Int32Array/);
    expect(() => decodeTyped(blob, 'p', { length: 4 })).toThrow(/expected 4 values/);
    expect(() => decodeTyped({ type: 'Uint16Array', base64: bytesToBase64(new Uint8Array(3)) }, 'p')).toThrow(/whole/);
    expect(() => decodeTyped({ type: 'BigInt64Array', base64: '' }, 'p')).toThrow(/expected \{ type, base64 \}/);
  });
});

describe('record tables', () => {
  const rows = [
    { id: 1, kind: 'R', x: 3, delta: -5, ratio: 0.5, big: 4_000_000_000, tags: ['a'], ok: true },
    { id: 300, kind: 'power_plant', x: 255, delta: 7, ratio: 2, big: 0, tags: [], ok: false },
    { id: 70_000, kind: 'R', x: 0, delta: 0, ratio: -1.25, big: 1, tags: null, ok: true },
  ];

  it('picks the smallest array per column and decodes back to equal records', () => {
    const table = encodeTable(rows, 't', copyJson);
    expect(table.count).toBe(3);
    const types = Object.fromEntries(Object.entries(table.columns).map(([k, c]) => [k, (c as Column).type]));
    expect(types).toEqual({
      id: 'Uint32Array',
      kind: 'enum',
      x: 'Uint8Array',
      delta: 'Int8Array',
      ratio: 'Float64Array',
      big: 'Uint32Array',
      tags: 'json',
      ok: 'json',
    });
    expect(table.columns.kind).toMatchObject({ values: ['R', 'power_plant'] });
    const back = decodeTable(JSON.parse(JSON.stringify(table)), 't');
    expect(back).toEqual(rows);
    expect(Object.keys(back[0]!)).toEqual(Object.keys(rows[0]!));
  });

  it('an empty list is an empty table', () => {
    expect(decodeTable(encodeTable([], 't', copyJson), 't')).toEqual([]);
  });

  it('records with different fields or values JSON cannot hold do not encode', () => {
    expect(() => encodeTable([{ a: 1 }, { b: 1 }], 't', copyJson)).toThrow(/t\[1\] has other fields/);
    expect(() => encodeTable([{ a: Number.POSITIVE_INFINITY }], 't', copyJson)).toThrow(/non-finite/);
    expect(() => encodeTable([{ a: new Set() }], 't', copyJson)).toThrow(/t\[0\]\.a/);
  });

  it('a broken table is corrupted', () => {
    const table = JSON.parse(JSON.stringify(encodeTable(rows, 't', copyJson))) as Record<string, any>;
    for (const broken of [
      null,
      { count: -1, columns: {} },
      { count: 2, columns: {} },
      { ...table, count: 4 },
      { ...table, columns: { ...table.columns, kind: { type: 'enum', values: [1], codes: table.columns.kind.codes } } },
      { ...table, columns: { ...table.columns, tags: { type: 'json', values: [] } } },
      { ...table, columns: { ...table.columns, ['__proto__']: table.columns.x } },
    ]) {
      try {
        decodeTable(broken, 't');
        throw new Error(`decoded ${JSON.stringify(broken)?.slice(0, 80)}`);
      } catch (error) {
        expect(isSaveError(error, 'corrupted'), String(error)).toBe(true);
      }
    }
  });
});
