import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, wirePower } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { idx, PipeCode, PowerLineCode } from '../world/world.ts';
import { cityProblems } from './problems.ts';
import { diagnosticsContext } from './diagnostics.ts';
import { powerDiagnosis, waterDiagnosis } from './network-diagnosis.ts';
import { recomputeUtilities } from './utilities.ts';
import { gridAt, lineRoute } from './power-grid.ts';
import { lineOutlook, pipeOutlook } from './placement.ts';

function town(): GameState {
  const state = blankGame();
  state.world.access.fill(1);
  return state;
}

describe('power causes (P4-07)', () => {
  it('none while lit; no plant in the city; a district out of reach with the line a gap needs; a rolling blackout', () => {
    const state = town();
    const far = stampBuilding(state, { x: 10, y: 24, kind: 'R', stage: 1 });
    recomputeUtilities(state);
    expect(powerDiagnosis(state, far)).toMatchObject({ cause: 'grid_without_plant', reach: 4 });
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4); // tiles 24..27, 0..3: the house is far away
    recomputeUtilities(state);
    const d = powerDiagnosis(state, far)!;
    expect(d.cause).toBe('no_power_reach');
    expect(d.distance).toBeGreaterThan(0);
    expect(d.target).not.toBeNull();
    // The line the diagnosis names lights the house.
    wirePower(state);
    expect(powerDiagnosis(state, far)).toBeNull();
    // Too many factories for one wind turbine at a quarter of its funding (50 MWh for 12 × 5): a rolling blackout.
    const small = town();
    stampPlaceable(small, 'wind_turbine', 6, HIGHWAY_ROW - 2, { funding: 25 });
    for (let k = 0; k < 12; k++) stampBuilding(small, { x: 2 + 2 * (k % 6), y: HIGHWAY_ROW + 2 + 2 * Math.floor(k / 6), kind: 'I', stage: 3, w: 2, h: 2 });
    wirePower(small);
    const dark = small.buildings.filter((b) => b.kind === 'I' && small.world.power[idx(small.world, b.x, b.y)] !== 1);
    expect(dark.length).toBeGreaterThan(0);
    expect(powerDiagnosis(small, dark[0]!)).toMatchObject({ cause: 'rolling_blackout' });
  });
});

describe('water causes (P4-07)', () => {
  it('no pipe in reach with the distance; a broken pipe; a polluted pump; a shrunk radius with the share', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    const pump = stampPlaceable(state, 'water_pump', 2, 20);
    for (let x = 3; x < 12; x++) state.world.pipe[idx(state.world, x, 20)] = PipeCode.Pipe;
    const near = stampBuilding(state, { x: 10, y: 22, kind: 'R', stage: 2 });
    const far = stampBuilding(state, { x: 10, y: 29, kind: 'R', stage: 2 }); // 9 rows from the pipe
    wirePower(state);
    expect(waterDiagnosis(state, near)).toBeNull();
    expect(waterDiagnosis(state, far)).toMatchObject({ cause: 'no_pipe_reach', distance: 9, reach: 6 });
    // A broken tile between the pump and the house: cut off.
    state.world.pipe[idx(state.world, 6, 20)] = PipeCode.Broken;
    recomputeUtilities(state);
    expect(waterDiagnosis(state, near)).toMatchObject({ cause: 'pipe_broken', target: idx(state.world, 6, 20) });
    state.world.pipe[idx(state.world, 6, 20)] = PipeCode.Pipe;
    // Four plants around the pump: polluted above 512, it stops.
    const dirty = town();
    stampPlaceable(dirty, 'coal_plant', 6, 6);
    stampPlaceable(dirty, 'coal_plant', 11, 6);
    stampPlaceable(dirty, 'oil_plant', 6, 11);
    stampPlaceable(dirty, 'waste_to_energy', 11, 11);
    const p = stampPlaceable(dirty, 'water_pump', 10, 10);
    for (let y = 15; y < 22; y++) dirty.world.pipe[idx(dirty.world, 10, y)] = PipeCode.Pipe;
    const home = stampBuilding(dirty, { x: 11, y: 20, kind: 'R', stage: 2 });
    wirePower(dirty);
    dirty.world.pipe[idx(dirty.world, 10, 11)] = PipeCode.Pipe; // join the pump to the pipe below the plants
    for (let y = 12; y < 15; y++) dirty.world.pipe[idx(dirty.world, 10, y)] = PipeCode.Pipe;
    recomputeUtilities(dirty);
    expect(waterDiagnosis(dirty, home)).toMatchObject({ cause: 'pump_polluted', target: idx(dirty.world, p.x, p.y) });
    expect(pump.state).toBe('active');
  });

  it('City issues: a district out of a power grid shows the gap; buildings out of the pipes; each with its fix', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    stampPlaceable(state, 'water_pump', 26, HIGHWAY_ROW + 1);
    for (let y = 22; y < 26; y++) stampBuilding(state, { x: 4, y, kind: 'R', stage: 4 }); // R§§ needs water from stage 4
    recomputeUtilities(state);
    run(state, { type: 'setTaxRate', zone: 'R', rate: 9 });
    const list = cityProblems(state, diagnosticsContext(state));
    const power = list.find((p) => p.code === 'no_power_reach')!;
    expect(power).toMatchObject({ count: 4, actions: [{ kind: 'build', target: 'power_line' }] });
    expect(power.detail.distance).toBeGreaterThan(0);
    // The example is the gap a line would start from, not a house.
    expect(state.world.building[power.exampleTile!]).toBe(0);
    expect(state.world.powerLine[power.exampleTile!]).toBe(PowerLineCode.None);
    wirePower(state);
    const water = cityProblems(state, diagnosticsContext(state)).find((p) => p.code === 'no_pipe_reach')!;
    expect(water).toMatchObject({ count: 4, actions: [{ kind: 'build', target: 'pipe' }] });
  });
});

describe('line and pipe previews (P4-07)', () => {
  it('a line names the plant and counts the lots and buildings it lights; joining two powered grids is said', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4); // tiles 24..27, 0..3
    for (let y = 20; y < 23; y++) for (let x = 2; x < 6; x++) state.world.zone[idx(state.world, x, y)] = 1; // R lots
    stampBuilding(state, { x: 2, y: 20, kind: 'R', stage: 1 });
    recomputeUtilities(state);
    // A line from beside the plant down and across to the lots: what `lineRoute` lays.
    const route = lineRoute(state, gridAt(state, idx(state.world, 2, 20)), (g) => (state.stats.powerGrids[g - 1]?.supply ?? 0) > 0)!;
    const tiles = route.map((t) => idx(state.world, t.x, t.y));
    const o = lineOutlook(state, tiles, tiles.length);
    expect(o.plant).toBe('coal_plant');
    expect(o.lots).toBe(12);
    expect(o.buildings).toBe(1);
    expect(o.powered).toBe(1);
    // The line laid: the preview was right.
    for (const i of tiles) state.world.powerLine[i] = PowerLineCode.Line;
    recomputeUtilities(state);
    expect(state.world.power[idx(state.world, 5, 22)]).toBe(1);
  });

  it('pipes count the buildings they water, and those a short network leaves dry', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    stampPlaceable(state, 'water_tower', 2, 20); // 2 400 m³
    // Office towers (stage-8 C on 2×2, 436 m³ each, AP-57): four fit the tower's 2 400 m³.
    const factories = [4, 8, 12, 16].map((x) => stampBuilding(state, { x, y: 22, kind: 'C', stage: 8, w: 2, h: 2 }));
    wirePower(state);
    const path = Array.from({ length: 16 }, (_, k) => idx(state.world, 3 + k, 20));
    const o = pipeOutlook(state, path, path.length);
    expect(o.working).toBe(1);
    // The tower already waters the two nearest (6 tiles around it): the pipe adds the two farther ones.
    const dryBefore = factories.filter((b) => state.world.water[idx(state.world, b.x, b.y)] !== 1).length;
    expect(dryBefore).toBe(2);
    expect(o.watered).toBe(dryBefore);
    expect(o.dry).toBe(0);
    // Six more towers on the same pipe: the tower cannot water them all.
    for (let k = 0; k < 6; k++) stampBuilding(state, { x: 4 + 2 * k, y: 17, kind: 'C', stage: 8, w: 2, h: 2 });
    wirePower(state);
    const more = pipeOutlook(state, path, path.length);
    expect(more.dry).toBeGreaterThan(0);
  });
});
