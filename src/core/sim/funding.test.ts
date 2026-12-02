import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { PLACEABLE_KINDS, placeableSpec } from '../config/civic.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';
import { blankGame, run, stampPlaceable } from '../rules/test-helpers.ts';
import { defaultFunding } from '../state.ts';
import { DEPARTMENTS, type PlaceableKind } from '../types.ts';
import {
  curveFactor,
  departmentLevel,
  fundingCurveOf,
  fundingEffect,
  fundingKey,
  fundingOf,
  initialFunding,
  meanFunding,
  strikeFactor,
  wholeUnits,
} from './funding.ts';

const LEVELS: number[] = [];
for (let f = 0; f <= 120; f += 5) LEVELS.push(f);

describe('funding curves (AP-17)', () => {
  it('every curve is monotone, linear below 100 %, exactly 1 at 100 % and at most 1 + bonus at 120 %', () => {
    for (const curve of ['coverage', 'places', 'fleet', 'output'] as const) {
      const values = LEVELS.map((f) => curveFactor(curve, f));
      for (let k = 1; k < values.length; k++) expect(values[k]!, `${curve} ${LEVELS[k]}`).toBeGreaterThanOrEqual(values[k - 1]!);
      for (const f of [0, 25, 50, 85, 100]) expect(curveFactor(curve, f)).toBe(f / 100);
      expect(curveFactor(curve, 120)).toBeCloseTo(1 + BALANCE.fundingCurves[curve].bonus, 12);
    }
    expect(() => curveFactor('coverage', -5)).toThrow(RangeError);
  });

  it('police and fire: strength and radius +10 % at 120 %, diminishing (+7.5 % at 110 %)', () => {
    expect(curveFactor('coverage', 120)).toBeCloseTo(1.1, 12);
    expect(curveFactor('coverage', 110)).toBeCloseTo(1.075, 12);
    // Diminishing return: the second 10 % above 100 buys less than the first.
    expect(curveFactor('coverage', 120) - curveFactor('coverage', 110)).toBeLessThan(curveFactor('coverage', 110) - 1);
    for (const kind of ['police_post', 'police_station', 'police_headquarters', 'fire_station', 'fire_headquarters'] as const) {
      expect(fundingCurveOf(kind)).toBe('coverage');
      expect(fundingEffect(kind, 120)).toBeLessThanOrEqual(1.1 + 1e-12);
      expect(fundingEffect(kind, 50)).toBe(0.5);
    }
  });

  it('schools and health: places hardly grow after 110 %; buses and ambulances set the radius by their own curve', () => {
    expect(curveFactor('places', 110)).toBeGreaterThan(1.09);
    expect(curveFactor('places', 120) - curveFactor('places', 110)).toBeLessThan(0.01);
    for (const kind of ['primary_school', 'secondary_school', 'clinic', 'medical_center'] as const) {
      expect(fundingCurveOf(kind)).toBe('places');
      expect(fundingCurveOf(kind, 'fleet')).toBe('fleet');
      expect(fundingEffect(kind, 120, 'fleet')).toBeCloseTo(1.1, 12);
      expect(fundingEffect(kind, 40, 'fleet')).toBe(0.4);
    }
    expect(() => fundingEffect('police_station', 100, 'fleet')).toThrow(RangeError);
  });

  it('stations: output falls below 100 % and does not rise above it; parks and waste are proportional', () => {
    for (const kind of ['wind_turbine', 'gas_plant', 'coal_plant', 'oil_plant'] as const) {
      expect(fundingCurveOf(kind)).toBe('output');
      expect(fundingEffect(kind, 60)).toBe(0.6);
      expect(fundingEffect(kind, 120)).toBe(1);
    }
    // Water buildings follow the water department on the same `output` curve since proto-4 (AP-37, P4-00).
    for (const kind of ['water_tower', 'water_pump'] as const) {
      expect(fundingCurveOf(kind)).toBe('output');
      expect(fundingEffect(kind, 50)).toBe(0.5);
      expect(fundingEffect(kind, 120)).toBe(1);
    }
    for (const kind of ['park', 'plaza', 'recycling_center', 'waste_to_energy'] as const) {
      expect(fundingCurveOf(kind)).toBeNull();
      expect(fundingEffect(kind, 35)).toBe(0.35);
    }
  });

  it('wholeUnits rounds down after snapping binary noise', () => {
    expect(wholeUnits(250, 0.7)).toBe(175);
    expect(wholeUnits(2500, 0.5 * 0.2)).toBe(250);
    expect(wholeUnits(2500, curveFactor('coverage', 110))).toBe(2687);
  });
});

describe('which funding a building has (P3-02)', () => {
  it('kinds with funding of their own are police, fire, schools, health, power plants and the waste-to-energy plant', () => {
    const own = PLACEABLE_KINDS.filter((k) => placeableSpec(k).buildingFunding).sort();
    const expected: PlaceableKind[] = [
      'police_post', 'police_station', 'police_headquarters', 'fire_station', 'fire_headquarters',
      'primary_school', 'secondary_school', 'clinic', 'medical_center',
      'wind_turbine', 'gas_plant', 'coal_plant', 'oil_plant', 'waste_to_energy',
    ];
    expect(own).toEqual([...expected].sort());
  });

  it('a new building starts at its department level (staff and fleet); a power plant and the rest at 100', () => {
    const funding = { ...defaultFunding(), education: 70, police: 40, parks: 30, waste: 55 };
    expect(initialFunding(funding, 'primary_school')).toEqual({ funding: 70, fleetFunding: 70 });
    expect(initialFunding(funding, 'police_station')).toEqual({ funding: 40, fleetFunding: 100 });
    expect(initialFunding(funding, 'waste_to_energy')).toEqual({ funding: 55, fleetFunding: 100 });
    expect(initialFunding(funding, 'park')).toEqual({ funding: 100, fleetFunding: 100 });
    expect(initialFunding(funding, 'coal_plant')).toEqual({ funding: 100, fleetFunding: 100 });
    expect(initialFunding(funding, 'R')).toEqual({ funding: 100, fleetFunding: 100 });
  });

  it('placeBuilding gives the new building its department level', () => {
    const state = blankGame({ funds: 100_000 });
    expect(run(state, { type: 'setFunding', department: 'health', level: 115 }).result.ok).toBe(true);
    expect(run(state, { type: 'placeBuilding', kind: 'clinic', x: 10, y: 12 }).result.ok).toBe(true);
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'clinic', funding: 115, fleetFunding: 115 });
  });

  it('fundingOf: its own, else its department, else 100; the budget level is the mean of the buildings', () => {
    const state = blankGame();
    const a = stampPlaceable(state, 'police_station', 2, 10);
    const b = stampPlaceable(state, 'police_station', 6, 10, { state: 'construction', readyAt: 90 });
    const park = stampPlaceable(state, 'park', 10, 10);
    const pump = stampPlaceable(state, 'water_pump', 12, 10);
    applyDepartmentFunding(state, 'parks', 40);
    a.funding = 80;
    b.funding = 105;
    expect([fundingOf(state, a), fundingOf(state, b), fundingOf(state, park), fundingOf(state, pump)]).toEqual([80, 105, 40, 100]);
    expect(meanFunding(state, 'police')).toBe(92.5);
    expect(meanFunding(state, 'police', true)).toBe(80); // the one finished
    expect(departmentLevel(state, 'police')).toBe(93);
    expect(departmentLevel(state, 'fire')).toBe(100); // no building: the department's own level
    expect(meanFunding(state, 'fire')).toBeNull();
    for (const d of DEPARTMENTS) expect(departmentLevel(state, d)).toBeGreaterThanOrEqual(0);
  });

  it('fundingKey changes with any department or building funding, strikeFactor with a strike', () => {
    const state = blankGame();
    const station = stampPlaceable(state, 'police_station', 2, 10);
    const keys = new Set([fundingKey(state)]);
    station.funding = 90;
    keys.add(fundingKey(state));
    applyDepartmentFunding(state, 'parks', 60);
    keys.add(fundingKey(state));
    expect(keys.size).toBe(3);
    expect(strikeFactor(state, 'police')).toBe(1);
    state.economy.strikes.police = { untilTick: 999 };
    expect(strikeFactor(state, 'police')).toBe(BALANCE.strikes.efficiency);
    expect(strikeFactor(state, 'fire')).toBe(1);
  });
});
