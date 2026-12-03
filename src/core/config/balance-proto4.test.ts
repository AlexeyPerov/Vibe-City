// The source rule of proto-4's numbers (PLAN proto-4 K17, DECISIONS proto-3 P3-D06 kept by P4-D01): every section of
// PROTO4_BALANCE follows a comment that names where its numbers come from — a BALANCE section, a research file, a
// contradiction X… resolved in DECISIONS or an approximation AP-… of the registry (AP-25 and up are proto-4's).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PROTO4_BALANCE } from './balance-proto4.ts';

const SOURCE = /BALANCE §\d+|research \d+|\bX\d+\b|AP-\d+/;

describe('balance-proto4 sources (K17)', () => {
  const text = readFileSync(new URL('./balance-proto4.ts', import.meta.url), 'utf8');
  const body = text.slice(text.indexOf('export const PROTO4_BALANCE = {'));

  it.each(Object.keys(PROTO4_BALANCE))('section %s follows a comment with its sources', (key) => {
    const at = body.indexOf(`\n  ${key}: `);
    expect(at, key).toBeGreaterThan(0);
    // The doc comment right above the section: from its `/**` to the section's line.
    const before = body.slice(0, at);
    const comment = before.slice(before.lastIndexOf('/**'));
    expect(comment.trimEnd().endsWith('*/'), key).toBe(true);
    expect(comment, key).toMatch(SOURCE);
  });

  it('every approximation of proto-4 it names is in its registry range (AP-25 and up)', () => {
    const named = [...body.matchAll(/AP-(\d+)/g)].map((m) => Number(m[1]));
    // AP-04 (the strike curve's shape) and AP-12, AP-17 (proto-3's air and output curves) are borrowed shapes.
    const borrowed = new Set([4, 12, 17]);
    for (const n of named) expect(n >= 25 || borrowed.has(n), `AP-${n}`).toBe(true);
  });
});
