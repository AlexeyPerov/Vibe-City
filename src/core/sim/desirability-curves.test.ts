import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { curveTerm, factorTerm, garbageTerm } from './desirability-curves.ts';

const D = BALANCE.desirability;

describe('desirability term curves (GAME_DESIGN proto-3 §8, AP-11)', () => {
  it('a nuisance: 0 at the tolerance, −minus at `bad`, the same slope up to +plus, flat beyond', () => {
    const air = { tolerance: 20, bad: 150 };
    expect(curveTerm(20, air, 50, 50)).toBe(0);
    expect(curveTerm(150, air, 50, 50)).toBe(-50);
    expect(curveTerm(85, air, 50, 50)).toBe(-25);
    expect(curveTerm(400, air, 50, 50)).toBe(-50);
    expect(curveTerm(0, air, 50, 50)).toBeCloseTo((50 * 20) / 130);
    expect(curveTerm(-110, air, 50, 50)).toBe(50); // clean air from parks and trees: the whole plus
    expect(curveTerm(-500, air, 50, 50)).toBe(50);
  });

  it('an indicator: `bad` below the tolerance', () => {
    const health = { tolerance: 50, bad: 0 };
    expect(curveTerm(0, health, 8, 8)).toBe(-8);
    expect(curveTerm(25, health, 8, 8)).toBe(-4);
    expect(curveTerm(75, health, 8, 8)).toBe(4);
    expect(curveTerm(100, health, 8, 8)).toBe(8);
  });

  it('a half range gives nothing on its missing side, and never −0', () => {
    const garbage = { tolerance: 0, bad: 20 };
    expect(curveTerm(-5, garbage, 0, 50)).toBe(0);
    expect(Object.is(curveTerm(-5, garbage, 0, 50), -0)).toBe(false);
    expect(Object.is(curveTerm(10, garbage, 50, 0), -0)).toBe(false);
    expect(curveTerm(5, { tolerance: 5, bad: 5 }, 10, 10)).toBe(0);
  });

  it('factorTerm reads the range of the zone: air R ±50, C ±15, I ±5', () => {
    for (const zone of ['R', 'C', 'I'] as const) {
      expect(factorTerm('air', zone, D.curves.air.bad)).toBe(-D.range[zone].air.minus);
      expect(factorTerm('crime', zone, D.curves.crime.bad)).toBe(-D.range[zone].crime.minus);
    }
    expect(D.range.R.air.minus).toBe(50);
    expect(D.range.C.air.minus).toBe(15);
    expect(D.range.I.air.minus).toBe(5);
  });

  it('garbage: no plus for a clean street, the whole minus from `curves.garbage.bad` units', () => {
    expect(garbageTerm('R', 0)).toBe(0);
    expect(garbageTerm('R', -3)).toBe(0);
    expect(garbageTerm('R', D.curves.garbage.bad / 2)).toBe(-D.range.R.garbage.minus / 2);
    expect(garbageTerm('R', 10 * D.curves.garbage.bad)).toBe(-D.range.R.garbage.minus);
    expect(garbageTerm('I', D.curves.garbage.bad)).toBe(-D.range.I.garbage.minus);
  });
});
