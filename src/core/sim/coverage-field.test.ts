import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import {
  buildField,
  coverageField,
  coverageSource,
  coverageSources,
  footprintStrength,
  plannedSource,
  sourceStrengthAt,
  stationFactor,
  strengthAt,
  withStations,
  type CoverageSource,
} from './coverage-field.ts';
import { curveFactor } from './funding.ts';

const ROW = HIGHWAY_ROW + 1;

/** A source of `kind` with its footprint at (x, y), at `factor`. */
function source(kind: 'police_post' | 'police_station' | 'police_headquarters' | 'fire_station' | 'fire_headquarters', x: number, y: number, factor = 1, id = 1): CoverageSource {
  const { w, h } = placeableSpec(kind);
  return coverageSource(kind, { x, y, w, h }, factor, id)!;
}

/** Strength of a field along the row through a source's centre, at `d` whole tiles east of the centre tile. */
function eastOf(s: CoverageSource, d: number): number {
  return sourceStrengthAt(s, Math.floor(s.cx) + d, Math.floor(s.cy));
}

describe('one station: linear fall-off from the centre to the edge strength at the radius (BALANCE §18, §21)', () => {
  it('police: its catalog strength at the centre, 0 at the radius and beyond', () => {
    for (const kind of ['police_post', 'police_station', 'police_headquarters'] as const) {
      const spec = placeableSpec(kind);
      // A 3×3 or 1×1 footprint has a centre tile; at d tiles east of it the strength is S · (1 − d / R).
      const s = source(kind, 40, 40);
      if (spec.w % 2 === 1 && spec.h % 2 === 1) {
        expect(eastOf(s, 0)).toBe(spec.strength);
        expect(eastOf(s, Math.floor(spec.radius / 2))).toBeCloseTo(spec.strength * (1 - Math.floor(spec.radius / 2) / spec.radius), 10);
      }
      expect(s.radius).toBe(spec.radius);
      expect(spec.strengthEdge).toBe(0);
    }
  });

  it('police_headquarters reaches 37 tiles (X47): strength above 0 at 36, the edge 0 at 37, nothing beyond', () => {
    const s = source('police_headquarters', 45, 45); // centre tile (46, 46)
    expect(s.radius).toBe(37);
    expect(eastOf(s, 36)).toBeCloseTo(300 / 37, 10);
    expect(eastOf(s, 37)).toBe(0);
    expect(eastOf(s, 38)).toBe(0);
    // On a 96×96 map the field has 300 at the centre and nothing at 38 tiles in any axis direction.
    const field = buildField('police', 96, 96, [s]);
    expect(strengthAt(field, 46, 46)).toBe(300);
    expect(strengthAt(field, 46 + 36, 46)).toBeGreaterThan(0);
    expect(strengthAt(field, 46, 46 - 38)).toBe(0);
    expect(strengthAt(field, 46 + 38, 46)).toBe(0);
  });

  it('the strength at the radius equals the edge strength: fire keeps 50 at its edge (200 → 50), 0 past it', () => {
    const s = source('fire_headquarters', 40, 40); // 3×2: centre (41.5, 41)
    const field = buildField('fire', 96, 96, [s]);
    // Tile (41, 41 + 37) has its centre at (41.5, 78.5): 37.5 away — outside; (41, 40 + 37) at 36.5 inside.
    const at = (x: number, y: number): number => strengthAt(field, x, y);
    const d = (x: number, y: number): number => Math.hypot(x + 0.5 - s.cx, y + 0.5 - s.cy);
    expect(d(41, 40 + 37)).toBeLessThanOrEqual(37);
    expect(at(41, 40 + 37)).toBeCloseTo(200 - 150 * (d(41, 40 + 37) / 37), 10);
    expect(at(41, 41 + 37)).toBe(0);
    // A source whose radius ends exactly on a tile centre: the edge strength there.
    const exact: CoverageSource = { id: 1, cx: 10.5, cy: 10.5, strength: 200, edge: 50, radius: 24 };
    expect(sourceStrengthAt(exact, 10 + 24, 10)).toBe(50);
    expect(sourceStrengthAt(exact, 10 + 25, 10)).toBe(0);
    expect(sourceStrengthAt({ ...exact, edge: 0 }, 10 + 24, 10)).toBe(0);
  });

  it('a footprint reads the mean of its tiles; off the map is 0', () => {
    const s = source('police_post', 10, 10);
    const field = buildField('police', 32, 32, [s]);
    const rect = { x: 10, y: 10, w: 2, h: 2 };
    const mean = (strengthAt(field, 10, 10) + strengthAt(field, 11, 10) + strengthAt(field, 10, 11) + strengthAt(field, 11, 11)) / 4;
    expect(footprintStrength(field, rect)).toBeCloseTo(mean, 12);
    expect(strengthAt(field, -1, 10)).toBe(0);
    expect(strengthAt(field, 10, 32)).toBe(0);
  });
});

describe('stations add up', () => {
  it('two stations side by side: every tile gets the sum of both', () => {
    const a = source('police_station', 10, 10, 1, 1);
    const b = source('police_station', 13, 10, 1, 2);
    const both = buildField('police', 64, 64, [a, b]);
    const one = buildField('police', 64, 64, [a]);
    const other = buildField('police', 64, 64, [b]);
    for (const [x, y] of [
      [12, 11],
      [20, 10],
      [5, 30],
      [33, 12],
    ] as const) {
      expect(strengthAt(both, x, y)).toBeCloseTo(strengthAt(one, x, y) + strengthAt(other, x, y), 10);
    }
    // Between them both reach: more than either alone, up to twice a centre.
    expect(strengthAt(both, 13, 11)).toBeGreaterThan(strengthAt(one, 13, 11));
    expect(strengthAt(both, 13, 11)).toBeLessThanOrEqual(400);
  });
});

describe('funding, strikes and roads scale strength and radius (AP-17)', () => {
  it('the factor: funding curve × strike × no-road factor of the service', () => {
    expect(stationFactor('police_station', 100, 1, true)).toBe(1);
    expect(stationFactor('police_station', 50, 1, true)).toBe(0.5);
    expect(stationFactor('police_station', 120, 1, true)).toBeCloseTo(1.1, 12);
    expect(stationFactor('police_station', 110, 1, true)).toBeCloseTo(curveFactor('coverage', 110), 12);
    expect(stationFactor('police_station', 100, BALANCE.strikes.efficiency, true)).toBe(0.2);
    expect(stationFactor('police_station', 50, 0.2, true)).toBeCloseTo(0.1, 12);
    // Police needs no road; fire works at 0.8 without one (BALANCE §19, from P3-06).
    expect(stationFactor('police_station', 100, 1, false)).toBe(1);
    expect(stationFactor('fire_station', 100, 1, false)).toBe(0.8);
    expect(() => stationFactor('clinic', 100, 1, true)).toThrow(/no coverage field/);
  });

  it('funding 50 % halves strength and radius; a strike leaves 20 % of both', () => {
    const full = source('police_headquarters', 45, 45);
    const half = source('police_headquarters', 45, 45, stationFactor('police_headquarters', 50, 1, true));
    const strike = source('police_headquarters', 45, 45, stationFactor('police_headquarters', 100, 0.2, true));
    expect([half.strength, half.radius, half.edge]).toEqual([150, 18.5, 0]);
    expect([strike.strength, strike.radius]).toEqual([60, 37 * 0.2]);
    expect(eastOf(half, 18)).toBeGreaterThan(0);
    expect(eastOf(half, 19)).toBe(0);
    expect(eastOf(strike, 7)).toBeGreaterThan(0);
    expect(eastOf(strike, 8)).toBe(0);
    // Everywhere weaker than at full funding.
    for (const d of [0, 5, 10, 18]) expect(eastOf(half, d)).toBeLessThan(eastOf(full, d));
    expect(coverageSource('police_station', { x: 0, y: 0, w: 3, h: 2 }, 0, 1)).toBeNull();
  });
});

/** A 32×32 town with a police station at (2, ROW). */
function town(): { state: GameState; id: number } {
  const state = blankGame();
  const b = stampPlaceable(state, 'police_station', 2, ROW);
  return { state, id: b.id };
}

describe('the field of a city', () => {
  it('finished stations above 0 % funding; sites give nothing; funding and strikes act through the sources', () => {
    const { state, id } = town();
    stampPlaceable(state, 'police_post', 20, 20, { state: 'construction', readyAt: 45 });
    expect(coverageSources(state, 'police').map((s) => s.id)).toEqual([id]);
    expect(coverageSources(state, 'police')[0]).toMatchObject({ cx: 3.5, cy: ROW + 1, strength: 200, edge: 0, radius: 24 });
    expect(run(state, { type: 'setBuildingFunding', id, funding: 50 }).result.ok).toBe(true);
    expect(coverageSources(state, 'police')[0]).toMatchObject({ strength: 100, radius: 12 });
    state.economy.strikes.police = { untilTick: 999 };
    const striking = coverageSources(state, 'police')[0]!;
    expect(striking.strength).toBeCloseTo(20, 10);
    expect(striking.radius).toBeCloseTo(2.4, 10);
    state.economy.strikes.police = null;
    run(state, { type: 'setBuildingFunding', id, funding: 0 });
    expect(coverageSources(state, 'police')).toEqual([]);
    expect(coverageField(state, 'police').strength.every((v) => v === 0)).toBe(true);
  });

  it('is rebuilt only when its stations change, not on every call or tick', () => {
    const { state, id } = town();
    const first = coverageField(state, 'police');
    expect(coverageField(state, 'police')).toBe(first);
    state.tick += 30;
    stampBuilding(state, { x: 10, y: ROW }); // a house changes no station
    expect(coverageField(state, 'police')).toBe(first);
    run(state, { type: 'setBuildingFunding', id, funding: 50 });
    const second = coverageField(state, 'police');
    expect(second).not.toBe(first);
    expect(strengthAt(second, 3, ROW)).toBeLessThan(strengthAt(first, 3, ROW));
    stampPlaceable(state, 'police_post', 20, 20);
    const third = coverageField(state, 'police');
    expect(third).not.toBe(second);
    expect(strengthAt(third, 20, 20)).toBe(100);
    // Fire has its own field, untouched by police.
    expect(coverageField(state, 'fire').sources).toEqual([]);
  });

  it('is derived: reading it changes neither the hash nor the RNG', () => {
    const { state } = town();
    const before = hashState(state);
    const rng = [...state.rng];
    coverageField(state, 'police');
    coverageField(state, 'fire');
    expect(hashState(state)).toBe(before);
    expect([...state.rng]).toEqual(rng);
  });
});

describe('preview with a new station', () => {
  it('a planned station at the funding a new one starts with; the field with it adds its strength, the city field stays', () => {
    const { state } = town();
    const base = coverageField(state, 'police');
    const baseCopy = new Float64Array(base.strength);
    const planned = plannedSource(state, { kind: 'police_post', x: 20, y: 20, funding: 100 })!;
    expect(planned).toMatchObject({ id: state.nextBuildingId, cx: 20.5, cy: 20.5, strength: 100, radius: 12 });
    const after = withStations(state, 'police', [planned]);
    for (const [x, y] of [
      [20, 20],
      [12, 14],
      [3, ROW],
      [31, 31],
    ] as const) {
      expect(strengthAt(after, x, y)).toBeCloseTo(strengthAt(base, x, y) + sourceStrengthAt(planned, x, y), 10);
    }
    expect(after.sources.map((s) => s.id)).toEqual([...base.sources.map((s) => s.id), planned.id]);
    expect(base.strength).toEqual(baseCopy);
    expect(coverageField(state, 'police')).toBe(base);
    expect(withStations(state, 'police', [])).toBe(base);
    expect(plannedSource(state, { kind: 'police_post', x: 20, y: 20, funding: 0 })).toBeNull();
  });
});
