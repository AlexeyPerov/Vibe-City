import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, run } from '../core/rules/test-helpers.ts';
import { place, roadColumn, zoneRect } from '../core/sim/growth-fixtures.ts';
import { BALANCE } from '../core/config/balance.ts';
import { MAP_KINDS, MapCell, type MapData, type MapKind, type MapView } from '../core/sim/maps.ts';
import { createWorld, idx } from '../core/world/world.ts';
import {
  CATEGORY_COLORS,
  COVERAGE_KEYS,
  hasViews,
  isDataMode,
  LANDFILL_RAMP,
  MAP_CELL_COLORS,
  RISK_RAMP,
  WASTE_FULL_EXCESS,
  CITY_ALPHA,
  DENSITY_ALPHA,
  DENSITY_COLORS,
  densityTileColor,
  LANDFILL_COLOR,
  isOverlayMode,
  LAND_ALPHA,
  nextOverlayMode,
  OVERLAY_KINDS,
  overlayLegend,
  overlayTileColor,
  POLLUTION_RAMP,
  rampColor,
  tileCategory,
  type OverlayMode,
} from './overlay-modes.ts';

const rgb = (color: number): number[] => [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff].map((c) => c / 255);

describe('overlay modes', () => {
  it('O cycles through every mode and back to none', () => {
    const seen: OverlayMode[] = [];
    let mode: OverlayMode = 'none';
    do {
      mode = nextOverlayMode(mode);
      seen.push(mode);
    } while (mode !== 'none');
    expect(seen).toEqual([...OVERLAY_KINDS, 'none']);
    expect(isOverlayMode('power')).toBe(true);
    expect(isOverlayMode('traffic')).toBe(false);
  });

  it('legends: three categories for access/power/water, an ascending 0..100 scale for the fields', () => {
    expect(overlayLegend('access')).toEqual({
      sections: [
        {
          kind: 'categories',
          items: [
            { key: 'good', color: '#3ccf6e' },
            { key: 'partial', color: '#ffb02e' },
            { key: 'bad', color: '#f0483e' },
          ],
        },
      ],
    });
    for (const mode of ['pollution', 'desirability'] as const) {
      const legend = overlayLegend(mode).sections[0]!;
      if (legend.kind !== 'scale') throw new Error('scale expected');
      expect(legend.key).toBe(mode);
      const at = legend.stops.map((s) => s.at);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect([legend.min, legend.max]).toEqual([0, 100]);
      expect(legend.stops.at(-1)?.at).toBe(100);
    }
  });
});

describe('tile categories', () => {
  it('access: connected roads and tiles in reach are good, a cut-off road and its surroundings partial', () => {
    const state = blankGame();
    const { world } = state;
    roadColumn(state, 10, HIGHWAY_ROW + 1, HIGHWAY_ROW + 3);
    run(state, { type: 'buildRoad', path: [{ x: 20, y: 20 }, { x: 21, y: 20 }] });
    expect(tileCategory('access', world, 3, HIGHWAY_ROW)).toBe('good'); // the highway
    expect(tileCategory('access', world, 10, HIGHWAY_ROW + 2)).toBe('good');
    expect(tileCategory('access', world, 12, HIGHWAY_ROW + 4)).toBe('good');
    expect(tileCategory('access', world, 20, 20)).toBe('partial');
    expect(tileCategory('access', world, 20, 23)).toBe('partial');
    expect(tileCategory('access', world, 20, 24)).toBe('bad');
    expect(tileCategory('access', world, 3, 25)).toBe('bad');
  });

  it('power and water: served, on the network without it, off the network', () => {
    const state = blankGame();
    const { world } = state;
    expect(tileCategory('power', world, 3, 6)).toBe('partial'); // by the highway, but no plant
    expect(tileCategory('power', world, 3, 25)).toBe('bad');
    place(state, 'power_plant', 24, 5);
    expect(tileCategory('power', world, 3, 6)).toBe('good');
    expect(tileCategory('water', world, 3, 6)).toBe('partial');
    place(state, 'water_pump', 22, 5);
    expect(tileCategory('water', world, 3, 6)).toBe('good');
    expect(tileCategory('water', world, 3, 25)).toBe('bad');
  });
});

describe('tile colours', () => {
  it('categorical: the category colour, stronger on tiles of the city', () => {
    const state = blankGame();
    zoneRect(state, 'R', 3, 6);
    const out = new Float32Array(8);
    overlayTileColor('access', state.world, 3, 6, out, 0);
    overlayTileColor('access', state.world, 5, 25, out, 4);
    expect([...out.slice(0, 3)]).toEqual(rgb(CATEGORY_COLORS.good).map((c) => Math.fround(c)));
    expect(out[3]).toBeCloseTo(CITY_ALPHA);
    expect([...out.slice(4, 7)]).toEqual(rgb(CATEGORY_COLORS.bad).map((c) => Math.fround(c)));
    expect(out[7]).toBeCloseTo(LAND_ALPHA.bad);
  });

  it('gradients: clean land is untinted, values between stops are interpolated', () => {
    const out = new Float32Array(4);
    rampColor(POLLUTION_RAMP, 0, out, 0);
    expect(out[3]).toBe(0);
    rampColor(POLLUTION_RAMP, 100, out, 0);
    expect([...out.slice(0, 3)]).toEqual(rgb(0x7d1d63).map((c) => Math.fround(c)));
    const ramp = [
      { at: 0, color: 0x000000, alpha: 0 },
      { at: 100, color: 0xff8000, alpha: 1 },
    ];
    rampColor(ramp, 50, out, 0);
    expect(out[0]).toBeCloseTo(127.5 / 255);
    expect(out[1]).toBeCloseTo(64 / 255);
    expect(out[2]).toBe(0);
    expect(out[3]).toBeCloseTo(0.5);
    rampColor(ramp, 140, out, 0);
    expect(out[3]).toBe(1);

    const state = blankGame();
    state.world.pollution[idx(state.world, 4, 9)] = 60;
    overlayTileColor('pollution', state.world, 4, 9, out, 0);
    expect(out[3]).toBeGreaterThan(0.6);
  });
});

describe('density map (P2-08)', () => {
  it('tints R/C/I in their zone colour, stronger when denser; landfill brown; other land untinted', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: 10, w: 1, h: 1 }, zone: 'R', density: 'low' });
    run(state, { type: 'zone', rect: { x: 11, y: 10, w: 1, h: 1 }, zone: 'R', density: 'high' });
    run(state, { type: 'zone', rect: { x: 12, y: 10, w: 1, h: 1 }, zone: 'I', density: 'medium' });
    run(state, { type: 'zoneLandfill', rect: { x: 13, y: 10, w: 1, h: 1 } });
    const out = new Float32Array(4);
    const at = (x: number): number[] => {
      densityTileColor(world, idx(world, x, 10), out, 0);
      return [...out];
    };
    expect(at(10).slice(0, 3)).toEqual(rgb(DENSITY_COLORS.R[0]).map((c) => Math.fround(c)));
    expect(at(10)[3]).toBeCloseTo(DENSITY_ALPHA[0], 6);
    expect(at(11).slice(0, 3)).toEqual(rgb(DENSITY_COLORS.R[2]).map((c) => Math.fround(c)));
    expect(at(11)[3]!).toBeGreaterThan(at(10)[3]!);
    expect(at(12).slice(0, 3)).toEqual(rgb(DENSITY_COLORS.I[1]).map((c) => Math.fround(c)));
    expect(at(13).slice(0, 3)).toEqual(rgb(LANDFILL_COLOR).map((c) => Math.fround(c)));
    expect(at(14)[3]).toBe(0);
    // The overlay mode reads the same function, built lots included (density does not care about buildings).
    place(state, 'power_plant', 20, 20);
    overlayTileColor('density', world, 11, 10, out, 0);
    expect(out[3]).toBeCloseTo(DENSITY_ALPHA[2], 6);
  });

  it('legend: low, medium, high and landfill', () => {
    const legend = overlayLegend('density').sections[0]!;
    if (legend.kind !== 'categories') throw new Error('categories expected');
    expect(legend.items.map((i) => i.key)).toEqual(['low', 'medium', 'high', 'landfill']);
  });
});

describe('P2-11 maps', () => {
  function data(kind: MapKind, view: MapView, cells: number[], values: number[]): MapData {
    return { kind, view, cells: Uint8Array.from(cells), values: Float32Array.from(values) };
  }

  it('legends: coverage categories or a result scale with units; parks and waste scales', () => {
    const coverage = overlayLegend('police', 'coverage').sections;
    expect(coverage).toHaveLength(1);
    if (coverage[0]!.kind !== 'categories') throw new Error('categories expected');
    expect(coverage[0]!.items.map((i) => i.key)).toEqual([...COVERAGE_KEYS, 'facility', 'facility_down']);
    const result = overlayLegend('police', 'result').sections;
    expect(result.map((s) => s.kind)).toEqual(['scale', 'categories']);
    expect(result[0]).toMatchObject({ key: 'crime', min: 0, max: 100 });
    expect(overlayLegend('health', 'result').sections[0]).toMatchObject({ key: 'health', max: 100 });
    expect(overlayLegend('parks').sections[0]).toMatchObject({ key: 'parks', max: BALANCE.parks.cap });
    const waste = overlayLegend('waste').sections.filter((s) => s.kind === 'scale');
    expect(waste.map((s) => s.kind === 'scale' && [s.key, s.max, s.open])).toEqual([
      ['waste', WASTE_FULL_EXCESS, true],
      ['landfill', 100, false],
    ]);
    for (const mode of MAP_KINDS) expect(isDataMode(mode)).toBe(true);
    expect(hasViews('police')).toBe(true);
    expect(hasViews('parks')).toBe(false);
  });

  it('colours: categories by cell, values on the map ramp, landfills on the fill ramp, nothing without data', () => {
    const world = createWorld(4, 4);
    const out = new Float32Array(4);
    const rgb = (c: number): number[] => [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff].map((v) => v / 255);
    const cells = [MapCell.served, MapCell.out_of_range, MapCell.value, MapCell.landfill, MapCell.none, ...Array(11).fill(0)];
    const values = [0, 0, 100, 100, 0, ...Array(11).fill(0)];
    const d = data('police', 'coverage', cells, values);
    overlayTileColor('police', world, 0, 0, out, 0, d);
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(MAP_CELL_COLORS.served).map((v) => Math.round(v * 255)));
    overlayTileColor('police', world, 1, 0, out, 0, d);
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(MAP_CELL_COLORS.out_of_range).map((v) => Math.round(v * 255)));
    overlayTileColor('police', world, 2, 0, out, 0, d);
    expect(out[3]).toBeCloseTo(RISK_RAMP.at(-1)!.alpha, 5);
    overlayTileColor('police', world, 3, 0, out, 0, d);
    expect(out[3]).toBeCloseTo(LANDFILL_RAMP.at(-1)!.alpha, 5);
    overlayTileColor('police', world, 0, 1, out, 0, d);
    expect(out[3]).toBe(0);
    // Data of another map, or none, draws nothing.
    overlayTileColor('fire', world, 0, 0, out, 0, d);
    expect(out[3]).toBe(0);
    overlayTileColor('police', world, 0, 0, out, 0, null);
    expect(out[3]).toBe(0);
  });
});
