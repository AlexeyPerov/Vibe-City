// The numbers of proto-5 (P5-00, PLAN proto-5 K20): every section of PROTO5_BALANCE follows a comment with its sources
// (DECISIONS proto-3 P3-D06, kept by P5-D03), no section overrides an earlier stage's key, and the SC4 tables are
// consistent with themselves — the checks the reference made on the guide's OCR (research 03: columns sum to 100).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEVELOPER_TYPES, ZONE_DENSITIES, ZONE_KEYS } from '../types.ts';
import { PROTO2_BALANCE } from './balance-proto2.ts';
import { PROTO3_BALANCE } from './balance-proto3.ts';
import { PROTO4_BALANCE } from './balance-proto4.ts';
import { PROTO5_BALANCE } from './balance-proto5.ts';

const SOURCE = /BALANCE §\d+|research \d+|\bX\d+\b|AP-\d+/;
const P = PROTO5_BALANCE;
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

describe('balance-proto5 sources (K20)', () => {
  const text = readFileSync(new URL('./balance-proto5.ts', import.meta.url), 'utf8');
  const body = text.slice(text.indexOf('export const PROTO5_BALANCE = {'));

  it.each(Object.keys(PROTO5_BALANCE))('section %s follows a comment with its sources', (key) => {
    const at = body.indexOf(`\n  ${key}: `);
    expect(at, key).toBeGreaterThan(0);
    const before = body.slice(0, at);
    const comment = before.slice(before.lastIndexOf('/**'));
    expect(comment.trimEnd().endsWith('*/'), key).toBe(true);
    expect(comment, key).toMatch(SOURCE);
  });

  it('names only proto-5 approximations (AP-39 and up) or borrowed proto-3 shapes', () => {
    const named = [...body.matchAll(/AP-(\d+)/g)].map((m) => Number(m[1]));
    // AP-11 — proto-3's desirability curve shapes, reused by AP-53; AP-02, AP-08, AP-12 (proto-3) and AP-31 (proto-4) —
    // the income, use and pollution rows that `stageFigures` spreads over the stages (AP-57, P5-02).
    const borrowed = new Set([2, 8, 11, 12, 31]);
    for (const n of named) expect(n >= 39 || borrowed.has(n), `AP-${n}`).toBe(true);
  });

  it('overrides no section of the earlier stages', () => {
    const earlier = new Set([...Object.keys(PROTO2_BALANCE), ...Object.keys(PROTO3_BALANCE), ...Object.keys(PROTO4_BALANCE)]);
    for (const key of Object.keys(PROTO5_BALANCE)) expect(earlier.has(key), key).toBe(false);
  });
});

describe('balance-proto5 tables (BALANCE §10–§13)', () => {
  it('every developer type sits in its zone, and a zone and density allow only types of that zone', () => {
    expect(Object.keys(P.developers.types)).toEqual([...DEVELOPER_TYPES]);
    for (const zone of ZONE_KEYS) {
      for (const density of ZONE_DENSITIES) {
        for (const type of P.developers.allowed[zone][density]) expect(P.developers.types[type].zone, `${zone} ${density} ${type}`).toBe(zone);
      }
      expect(P.developers.types[P.developers.defaults[zone]].zone).toBe(zone);
    }
    // Farms only on I low density, and only there (BALANCE §10 P).
    expect(P.developers.allowed.I.low).toEqual(['IA']);
    expect(P.developers.allowed.I.medium).not.toContain('IA');
  });

  it('a type displaces only poorer types of its own zone', () => {
    for (const type of DEVELOPER_TYPES) {
      const own = P.developers.types[type];
      for (const other of P.developers.displaces[type]) {
        const them = P.developers.types[other];
        expect(them.zone, `${type} → ${other}`).toBe(own.zone);
        expect(them.wealth, `${type} → ${other}`).toBeLessThanOrEqual(own.wealth);
      }
    }
  });

  it('stage thresholds ascend, and each table opens stages 2…max of its zone', () => {
    for (const [name, table] of Object.entries(P.stages.thresholds)) {
      for (let k = 1; k < table.length; k++) expect(table[k]!, `${name}[${k}]`).toBeGreaterThan(table[k - 1]!);
    }
    for (const type of DEVELOPER_TYPES) {
      const spec = P.developers.types[type];
      if (spec.thresholds === null) continue;
      expect(P.stages.thresholds[spec.thresholds].length + 1, type).toBe(P.stages.max[spec.zone]);
    }
    // The guide's rounded 1 100 / 26 000 are stages 4 and 7 of the base table (research 03, D).
    expect(P.stages.thresholds.base[2]).toBe(1114);
    expect(P.stages.thresholds.base[5]).toBe(25952);
  });

  it('the R/Co stage shares sum to 100 on every row, rows ascend by population', () => {
    let last = -1;
    for (const [population, shares] of P.stages.sharesRCo) {
      expect(population).toBeGreaterThan(last);
      last = population;
      expect(sum(shares), `${population}`).toBe(100);
    }
  });

  it('the job matrices: each employer splits its workers 100 %, each resident column sums to 100 without farms', () => {
    for (const [type, split] of Object.entries(P.typeDemand.workforce)) expect(sum(split), type).toBe(100);
    for (let column = 0; column < 12; column++) {
      const total = Object.entries(P.typeDemand.business)
        .filter(([type]) => type !== 'IA')
        .reduce((acc, [, row]) => acc + row[column]!, 0);
      expect(total, `column ${column}`).toBe(100);
    }
    // The guide's example: 40 R§§ residents of EQ band 2 need 20 jobs — 1 Cs§, 4 Cs§§, 6 Co§§, 1 Co§§§, 2 ID, 6 IM.
    const jobs = 40 * P.typeDemand.jobsPerResident;
    const of = (type: keyof typeof P.typeDemand.business) => (jobs * P.typeDemand.business[type][5]!) / 100;
    expect([of('Cs1'), of('Cs2'), of('Co2'), of('Co3'), of('ID'), of('IM')]).toEqual([1, 4, 6, 1, 2, 6]);
  });

  it('desirability rows have a [max, min] for each of the twelve types, max ≥ min', () => {
    const { order, proximityRadius: _r, ...factors } = P.typeDesirability;
    expect([...order].sort()).toEqual([...DEVELOPER_TYPES].sort());
    for (const [factor, rows] of Object.entries(factors)) {
      expect(rows.length, factor).toBe(12);
      for (const [max, min] of rows) expect(max, factor).toBeGreaterThanOrEqual(min);
    }
  });
});
