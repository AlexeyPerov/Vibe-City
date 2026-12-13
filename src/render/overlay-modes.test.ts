import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, wire } from '../core/rules/test-helpers.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { place, roadColumn, zoneRect } from '../core/sim/growth-fixtures.ts';
import { BALANCE } from '../core/config/balance.ts';
import { MAP_KINDS, MAP_VIEWS, MapCell, mapViewsOf, type MapData, type MapKind, type MapView } from '../core/sim/maps.ts';
import { createWorld, idx } from '../core/world/world.ts';
import {
  MIN_RAMP_DISTANCE,
  paletteFailures,
  rgbOf,
  samePatternPairs,
  VISIONS,
  visionDistance,
  type PaletteState,
} from './color-vision.ts';
import {
  CATEGORY_COLORS,
  CATEGORY_PATTERNS,
  cssColor,
  COVERAGE_KEYS,
  DESIRABILITY_RAMP,
  EDUCATION_RAMP,
  HEALTH_RAMP,
  LANDFILL_ALPHA,
  MAP_CELL_ALPHA,
  MAP_CELL_PATTERNS,
  PARKS_RAMP,
  POLICE_RAMP,
  FIRE_FIELD_RAMP,
  FLAMMABILITY_FULL,
  FLAMMABILITY_RAMP,
  LAND_GRADIENT_SHARE,
  patternCode,
  patternCss,
  SCENE_DIM,
  TILE_PATTERNS,
  WASTE_RAMP,
  DENSITY_LEVELS,
  type LegendItem,
  type MapLegendKey,
  type RampStop,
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
  POLLUTION_FULL,
  POLLUTION_RAMP,
  WATER_POLLUTION_CLEAN,
  WATER_POLLUTION_FULL,
  WATER_POLLUTION_RAMP,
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
            { key: 'good', color: '#2fbfa8', pattern: 'none' },
            { key: 'partial', color: '#ffbf2e', pattern: 'none' },
            { key: 'bad', color: '#e04a2a', pattern: 'stripes' },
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
      // Pollution on the SC4 scale (P3-08): to a coal plant's 200, open beyond; desirability 0..100.
      expect([legend.min, legend.max]).toEqual([0, mode === 'pollution' ? POLLUTION_FULL : 100]);
      expect(legend.open).toBe(mode === 'pollution');
      expect(legend.stops.at(-1)?.at).toBe(100); // in percent of the scale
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

  it('power (P4-01): in reach of a powered grid with spare, in reach without power for it, out of reach of any powered grid', () => {
    const state = blankGame();
    const { world } = state;
    zoneRect(state, 'R', 3, 6);
    expect(tileCategory('power', world, 3, 6)).toBe('bad'); // no plant anywhere
    const plant = place(state, 'coal_plant', 24, 5); // (24..27, 5..8)
    expect(tileCategory('power', world, 3, 6)).toBe('bad'); // 21 tiles off: a grid without a plant
    expect(tileCategory('power', world, 20, 9)).toBe('good'); // 4 off the plant
    expect(tileCategory('power', world, 19, 9)).toBe('bad'); // 5 off
    wire(state);
    expect(tileCategory('power', world, 3, 6)).toBe('good');
    // A plant without spare power: everything in its reach is partial, its own footprint still works.
    plant.funding = 1; // 60 MWh for three stage-3 works of 4×6 (P5-02: 120 jobs, 28 MWh each)
    for (const x of [16, 20, 24]) stampBuilding(state, { x, y: 10, kind: 'I', stage: 3, w: 4, h: 6 });
    recomputeUtilities(state);
    expect(tileCategory('power', world, 20, 9)).toBe('partial');
    expect(tileCategory('power', world, 24, 5)).toBe('good');
  });

  it('water (P4-02): watered by a working network, piped without water, no pipe within 6 tiles', () => {
    const state = blankGame();
    const { world } = state;
    place(state, 'coal_plant', 24, 5);
    run(state, { type: 'buildPipe', path: Array.from({ length: 20 }, (_, k) => ({ x: 3 + k, y: 6 })) });
    expect(tileCategory('water', world, 3, 6)).toBe('partial'); // piped, no pump
    place(state, 'water_pump', 23, 6); // beside the pipe, beside the plant
    expect(tileCategory('water', world, 3, 6)).toBe('good');
    expect(tileCategory('water', world, 3, 12)).toBe('good');
    expect(tileCategory('water', world, 3, 13)).toBe('bad');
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
    rampColor(POLLUTION_RAMP, POLLUTION_FULL, out, 0);
    expect([...out.slice(0, 3)]).toEqual(rgb(POLLUTION_RAMP.at(-1)!.color).map((c) => Math.fround(c)));
    rampColor(POLLUTION_RAMP, 255, out, 0); // the layer goes on to 255: the darkest stop holds
    expect([...out.slice(0, 3)]).toEqual(rgb(POLLUTION_RAMP.at(-1)!.color).map((c) => Math.fround(c)));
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
    place(state, 'coal_plant', 20, 20);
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

  it('water pollution (P4-04): a signed scale with 0 in the middle, −300 to 512+; the water buildings; 0 untinted', () => {
    const legend = overlayLegend('water_pollution');
    const scale = legend.sections[0]!;
    expect(scale).toMatchObject({ kind: 'scale', key: 'waterPollution', min: -300, max: 512, ticks: [-300, 0, 512], open: true });
    if (scale.kind !== 'scale') throw new Error('no scale');
    expect(scale.stops[0]!.at).toBe(0);
    expect(scale.stops.at(-1)!.at).toBe(100);
    expect(scale.stops.find((s) => s.color === cssColor(0xfff3b0))?.at).toBeCloseTo(50 + 50 / 512, 10);
    expect(legend.sections[1]).toMatchObject({ kind: 'categories', items: [{ key: 'facility' }, { key: 'facility_down' }] });
    const out = new Float32Array(4);
    rampColor(WATER_POLLUTION_RAMP, 0, out, 0);
    expect(out[3]).toBe(0);
    rampColor(WATER_POLLUTION_RAMP, -300, out, 0);
    expect(out[3]).toBeGreaterThan(0.7);
  });

  it('legends: coverage categories or a result scale with units; parks and waste scales', () => {
    const coverage = overlayLegend('education', 'coverage').sections;
    expect(coverage).toHaveLength(1);
    if (coverage[0]!.kind !== 'categories') throw new Error('categories expected');
    expect(coverage[0]!.items.map((i) => i.key)).toEqual([...COVERAGE_KEYS, 'facility', 'facility_down']);
    // Police and fire coverage is the strength of their field (P3-05, P3-06): a scale, full from 100, open above.
    const police = overlayLegend('police', 'coverage').sections;
    expect(police.map((s) => s.kind)).toEqual(['scale', 'categories']);
    expect(police[0]).toMatchObject({ key: 'police', min: 0, max: BALANCE.crime.suppression.full, open: true });
    const fire = overlayLegend('fire', 'coverage').sections;
    expect(fire.map((s) => s.kind)).toEqual(['scale', 'categories']);
    expect(fire[0]).toMatchObject({ key: 'fireStrength', min: 0, max: BALANCE.fire.extinguish.full, open: true });
    expect(overlayLegend('fire', 'result').sections[0]).toMatchObject({ key: 'fire', min: 0, max: 100 });
    // Fire hazard (P3-12): flammability on the SC4 scale 0–255 with whole ticks, the striped hotspot, the stations.
    const hazard = overlayLegend('fire', 'hazard').sections;
    expect(hazard.map((s) => s.kind)).toEqual(['scale', 'categories']);
    expect(hazard[0]).toMatchObject({ key: 'flammability', min: 0, max: 255, ticks: [0, 128, 255], open: false });
    expect(FLAMMABILITY_FULL).toBe(BALANCE.fire.max);
    if (hazard[1]!.kind !== 'categories') throw new Error('categories expected');
    expect(hazard[1]!.items.map((i) => [i.key, i.pattern])).toEqual([['hotspot', 'stripes'], ['facility', 'none'], ['facility_down', 'stripes']]);
    // Another map has no hazard view: its legend is the coverage one.
    expect(overlayLegend('police', 'hazard')).toEqual(overlayLegend('police', 'coverage'));
    const result = overlayLegend('police', 'result').sections;
    expect(result.map((s) => s.kind)).toEqual(['scale', 'categories']);
    expect(result[0]).toMatchObject({ key: 'crime', min: 0, max: 100 });
    expect(overlayLegend('health', 'result').sections[0]).toMatchObject({ key: 'health', max: 100 });
    expect(overlayLegend('parks').sections[0]).toMatchObject({ key: 'parks', max: BALANCE.parks.cap.R });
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
    const d = data('fire', 'result', cells, values);
    overlayTileColor('fire', world, 0, 0, out, 0, d);
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(MAP_CELL_COLORS.served).map((v) => Math.round(v * 255)));
    overlayTileColor('fire', world, 1, 0, out, 0, d);
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(MAP_CELL_COLORS.out_of_range).map((v) => Math.round(v * 255)));
    overlayTileColor('fire', world, 2, 0, out, 0, d);
    expect(out[3]).toBeCloseTo(RISK_RAMP.at(-1)!.alpha, 5);
    overlayTileColor('fire', world, 3, 0, out, 0, d);
    expect(out[3]).toBeCloseTo(LANDFILL_RAMP.at(-1)!.alpha, 5);
    // The fire field's coverage view (P3-06): its strength on the fire field ramp.
    overlayTileColor('fire', world, 2, 0, out, 0, data('fire', 'coverage', cells, values));
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(FIRE_FIELD_RAMP.at(-1)!.color).map((v) => Math.round(v * 255)));
    overlayTileColor('fire', world, 0, 1, out, 0, d);
    expect(out[3]).toBe(0);
    // Data of another map, or none, draws nothing.
    overlayTileColor('police', world, 0, 0, out, 0, d);
    expect(out[3]).toBe(0);
    overlayTileColor('fire', world, 0, 0, out, 0, null);
    expect(out[3]).toBe(0);
    // Police coverage (P3-05): strength on the police ramp, lighter on bare land; the result view is crime.
    const field = data('police', 'coverage', cells, values);
    overlayTileColor('police', world, 2, 0, out, 0, field);
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(POLICE_RAMP.at(-1)!.color).map((v) => Math.round(v * 255)));
    expect(out[3]).toBeCloseTo(POLICE_RAMP.at(-1)!.alpha * LAND_GRADIENT_SHARE, 5);
    overlayTileColor('police', world, 2, 0, out, 0, data('police', 'result', cells, values));
    expect(out[3]).toBeCloseTo(RISK_RAMP.at(-1)!.alpha, 5);
    // Fire hazard (P3-12): flammability on its ramp; inside a hotspot striped, buildings and empty tiles alike.
    const hazard = data('fire', 'hazard', [MapCell.value, MapCell.value, MapCell.hotspot, ...Array(13).fill(0)], [255, 40, 15, ...Array(13).fill(0)]);
    hazard.hot = Uint8Array.from([0, 1, 1, ...Array(13).fill(0)]);
    expect(overlayTileColor('fire', world, 0, 0, out, 0, hazard)).toBe(patternCode('none'));
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(FLAMMABILITY_RAMP.at(-1)!.color).map((v) => Math.round(v * 255)));
    expect(overlayTileColor('fire', world, 1, 0, out, 0, hazard)).toBe(patternCode('stripes'));
    expect(overlayTileColor('fire', world, 2, 0, out, 0, hazard)).toBe(patternCode('stripes'));
    expect([...out.slice(0, 3)].map((v) => Math.round(v * 255))).toEqual(rgb(MAP_CELL_COLORS.hotspot).map((v) => Math.round(v * 255)));
    expect(out[3]).toBeCloseTo(MAP_CELL_ALPHA.hotspot, 5);
  });
});

describe('colour vision (P2-D59)', () => {
  const VIEWS: readonly MapView[] = MAP_VIEWS;
  const KEY_OF_CELL: Partial<Record<number, MapLegendKey>> = {
    [MapCell.served]: 'served',
    [MapCell.over_capacity]: 'over_capacity',
    [MapCell.out_of_range]: 'out_of_range',
    [MapCell.not_working]: 'not_working',
    [MapCell.no_road]: 'no_road',
    [MapCell.reached]: 'reached',
    [MapCell.facility]: 'facility',
    [MapCell.facility_down]: 'facility_down',
    [MapCell.clean]: 'clean',
    [MapCell.hotspot]: 'hotspot',
  };
  const isCategory = (key: LegendItem['key']): key is 'good' | 'partial' | 'bad' => key === 'good' || key === 'partial' || key === 'bad';
  const hexColor = (css: string): number => Number.parseInt(css.slice(1), 16);
  /** The opacity a legend item's state is drawn with on a tile of the city. */
  const alphaOf = (key: LegendItem['key']): number => (isCategory(key) ? CITY_ALPHA : MAP_CELL_ALPHA[key as MapLegendKey]);

  /** Every map and view with the categorical states its legend lists (the density map has its own test). */
  function categoricalMaps(): { name: string; states: PaletteState[] }[] {
    const maps: { name: string; states: PaletteState[] }[] = [];
    for (const mode of OVERLAY_KINDS) {
      if (mode === 'density') continue;
      for (const view of hasViews(mode) && (MAP_KINDS as readonly string[]).includes(mode) ? mapViewsOf(mode as MapKind) : (['coverage'] as const)) {
        const states = overlayLegend(mode, view)
          .sections.flatMap((section) => (section.kind === 'categories' ? section.items : []))
          .map((item) => ({ key: item.key, color: rgbOf(hexColor(item.color)), alpha: alphaOf(item.key), pattern: item.pattern }));
        if (states.length > 1) maps.push({ name: `${mode}/${view}`, states });
      }
    }
    return maps;
  }

  it('every map: states with the same pattern stay apart in normal vision and under protanopia, deuteranopia, tritanopia', () => {
    const maps = categoricalMaps();
    expect(maps.map((m) => m.name)).toEqual(
      expect.arrayContaining(['access/coverage', 'power/coverage', 'water/coverage', 'police/coverage', 'fire/hazard', 'waste/coverage']),
    );
    for (const { name, states } of maps) expect(paletteFailures(samePatternPairs(states, SCENE_DIM)), name).toEqual([]);
  });

  it('the states where nothing serves a tile carry stripes; served, partial and working stations do not', () => {
    expect(CATEGORY_PATTERNS).toEqual({ good: 'none', partial: 'none', bad: 'stripes' });
    const striped = Object.entries(MAP_CELL_PATTERNS).filter(([, p]) => p === 'stripes').map(([k]) => k);
    expect(striped.sort()).toEqual(['facility_down', 'hotspot', 'no_road', 'not_working', 'out_of_range']);
  });

  it('the old red / green palette misses the bar it now clears', () => {
    const old = (key: string, color: number, pattern = 'none'): PaletteState => ({ key, color: rgbOf(color), alpha: CITY_ALPHA, pattern });
    const failures = paletteFailures(samePatternPairs([old('good', 0x3ccf6e), old('partial', 0xffb02e), old('bad', 0xf0483e)], SCENE_DIM));
    expect(failures.some((f) => f.includes('protanopia'))).toBe(true);
    expect(failures.some((f) => f.includes('deuteranopia'))).toBe(true);
    expect(failures.some((f) => f.includes('normal'))).toBe(false);
  });

  it('legend swatches show the colour and the pattern the map draws for the same state', () => {
    // Map cells: every key a legend lists, through the function that colours the tiles.
    const world = createWorld(4, 4);
    const out = new Float32Array(4);
    const byKey = new Map<string, LegendItem>();
    for (const mode of OVERLAY_KINDS) {
      for (const view of VIEWS) for (const s of overlayLegend(mode, view).sections) if (s.kind === 'categories') for (const item of s.items) byKey.set(`${mode}:${item.key}`, item);
    }
    for (const [cellText, key] of Object.entries(KEY_OF_CELL)) {
      const cell = Number(cellText);
      const cells = Array(16).fill(0);
      cells[0] = cell;
      const data: MapData = { kind: 'education', view: 'coverage', cells: Uint8Array.from(cells), values: new Float32Array(16) };
      const code = overlayTileColor('education', world, 0, 0, out, 0, data);
      const item = byKey.get(`education:${key}`) ?? byKey.get(`waste:${key}`) ?? byKey.get(`fire:${key}`);
      expect(item, key).toBeDefined();
      expect(cssColor((Math.round(out[0]! * 255) << 16) | (Math.round(out[1]! * 255) << 8) | Math.round(out[2]! * 255)), key).toBe(item!.color);
      expect(code, key).toBe(patternCode(item!.pattern));
      expect(out[3], key).toBeCloseTo(MAP_CELL_ALPHA[key!], 6);
    }
    // Categories: a served lot, a lot out of reach (a striped city tile) and bare land out of reach (untinted, no stripes).
    const state = blankGame();
    zoneRect(state, 'R', 3, 6);
    zoneRect(state, 'R', 5, 25);
    const legend = overlayLegend('power').sections[0]!;
    if (legend.kind !== 'categories') throw new Error('categories expected');
    place(state, 'coal_plant', 24, 5);
    wire(state, [{ x: 5, y: 25 }]); // P4-01: a line to the first lot; the far one stays out of reach
    const good = overlayTileColor('power', state.world, 3, 6, out, 0);
    expect(cssColor(CATEGORY_COLORS.good)).toBe(legend.items.find((i) => i.key === 'good')!.color);
    expect(good).toBe(patternCode('none'));
    const bad = overlayTileColor('power', state.world, 5, 25, out, 0);
    expect(bad).toBe(patternCode(legend.items.find((i) => i.key === 'bad')!.pattern));
    expect(bad).toBe(patternCode('stripes'));
    expect(overlayTileColor('power', state.world, 8, 25, out, 0)).toBe(patternCode('none'));
    expect(out[3]).toBe(0);
    // Ramps and the density map have no patterns.
    state.world.pollution[idx(state.world, 4, 9)] = 80;
    expect(overlayTileColor('pollution', state.world, 4, 9, out, 0)).toBe(0);
    expect(overlayTileColor('density', state.world, 3, 6, out, 0)).toBe(0);
  });

  it('pattern codes and the CSS of the legend swatches', () => {
    expect(TILE_PATTERNS.map(patternCode)).toEqual([0, 1, 2]);
    expect(patternCss('none')).toBeNull();
    expect(patternCss('stripes')).toMatch(/^repeating-linear-gradient\(135deg, rgb\(0 0 0 \/ 0\.55\) 0 2px, transparent 2px 5px\)$/);
    expect(patternCss('cross')!.match(/repeating-linear-gradient/g)).toHaveLength(2);
  });

  /** Colour of a ramp at `value` (as `rampColor` draws it). */
  function rampRgb(ramp: readonly RampStop[], value: number): [number, number, number] {
    const out = new Float32Array(4);
    rampColor(ramp, value, out, 0);
    return [out[0]!, out[1]!, out[2]!];
  }

  it('every ramp: its five legend ticks stay apart pairwise under every colour vision (the ends never fold together)', () => {
    const ramps: Record<string, readonly RampStop[]> = {
      pollution: POLLUTION_RAMP,
      desirability: DESIRABILITY_RAMP,
      risk: RISK_RAMP,
      education: EDUCATION_RAMP,
      health: HEALTH_RAMP,
      parks: PARKS_RAMP,
      police: POLICE_RAMP,
      fireField: FIRE_FIELD_RAMP,
      flammability: FLAMMABILITY_RAMP,
      waste: WASTE_RAMP,
      landfill: LANDFILL_RAMP,
    };
    for (const [name, ramp] of Object.entries(ramps)) {
      // From the first visible stop: pollution 0 and parks 0 are untinted on purpose.
      const first = ramp[0]!.alpha === 0 ? ramp[1]! : ramp[0]!;
      const last = ramp.at(-1)!;
      const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => rampRgb(ramp, first.at + (last.at - first.at) * t));
      for (const vision of VISIONS) {
        for (let i = 0; i < ticks.length; i++) {
          for (let j = i + 1; j < ticks.length; j++) {
            expect(visionDistance(ticks[i]!, ticks[j]!, vision), `${name} ${vision} ticks ${i}/${j}`).toBeGreaterThanOrEqual(MIN_RAMP_DISTANCE);
          }
        }
      }
    }
    // Water pollution (P4-04) is signed: clean water from the treatment plant (−300) and dirty water up to the pumps'
    // limit (512) stay apart at every tick on both sides of 0, which is untinted.
    const water = [WATER_POLLUTION_CLEAN, WATER_POLLUTION_CLEAN / 2, 100, 300, WATER_POLLUTION_FULL].map((v) => rampRgb(WATER_POLLUTION_RAMP, v));
    for (const vision of VISIONS) {
      for (let i = 0; i < water.length; i++) {
        for (let j = i + 1; j < water.length; j++) {
          expect(visionDistance(water[i]!, water[j]!, vision), `water ${vision} ticks ${i}/${j}`).toBeGreaterThanOrEqual(MIN_RAMP_DISTANCE);
        }
      }
    }
    // The old desirability ramp (red → yellow → green) folded: its red and green ends met for deuteranopes.
    const old: RampStop[] = [
      { at: 0, color: 0xd42f3a, alpha: 0.66 },
      { at: 50, color: 0xf3d548, alpha: 0.62 },
      { at: 100, color: 0x16a37a, alpha: 0.68 },
    ];
    expect(visionDistance(rampRgb(old, 0), rampRgb(old, 100), 'deuteranopia')).toBeLessThan(20);
    expect(visionDistance(rampRgb(DESIRABILITY_RAMP, 0), rampRgb(DESIRABILITY_RAMP, 100), 'deuteranopia')).toBeGreaterThan(40);
  });

  it('density map: zones apart at every level, levels apart within a zone, landfill apart from all', () => {
    const level = (zone: 'R' | 'C' | 'I', k: number): PaletteState => ({
      key: `${zone}${DENSITY_LEVELS[k]}`,
      color: rgbOf(DENSITY_COLORS[zone][k]!),
      alpha: DENSITY_ALPHA[k]!,
      pattern: 'none',
    });
    const landfill: PaletteState = { key: 'landfill', color: rgbOf(LANDFILL_COLOR), alpha: LANDFILL_ALPHA, pattern: 'none' };
    for (let k = 0; k < 3; k++) {
      expect(paletteFailures(samePatternPairs([level('R', k), level('C', k), level('I', k)], SCENE_DIM)), `level ${k}`).toEqual([]);
    }
    for (const zone of ['R', 'C', 'I'] as const) {
      const levels = [0, 1, 2].map((k) => level(zone, k));
      // Levels are steps of one ramp: their colours apart, like ramp ticks.
      expect(paletteFailures(samePatternPairs(levels, SCENE_DIM), MIN_RAMP_DISTANCE, 0), zone).toEqual([]);
      for (const l of levels) expect(paletteFailures(samePatternPairs([landfill, l], SCENE_DIM)), `landfill/${l.key}`).toEqual([]);
    }
  });
});
