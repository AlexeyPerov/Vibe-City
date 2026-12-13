import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, wirePower } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { edgeValue, stampEdgeSource, stampEdgeSourceTo } from './edge-field.ts';
import { airField } from './air.ts';
import { recomputeDesirability } from './fields.ts';
import { allocateServices } from './services.ts';
import { healthTarget, updateHealth } from './social.ts';
import { recomputeUtilities } from './utilities.ts';
import { mapData, MapCell } from './maps.ts';
import { cityProblems } from './problems.ts';
import { diagnosticsContext } from './diagnostics.ts';
import {
  buildingWaterOf,
  footprintWaterPollution,
  pumpPolluted,
  treatmentWorks,
  waterHealthTerm,
  waterPollutionAt,
  waterPollutionField,
} from './water-pollution.ts';

const WP = BALANCE.waterPollution;
const T = BALANCE.stations.water;

/** A town with road access everywhere (no roads needed: these tests are about the water). */
function town(): GameState {
  const state = blankGame();
  state.world.access.fill(1);
  return state;
}

describe('the field (P4-04, P4-D09, BALANCE §17 P)', () => {
  it('a coal plant: 150 on its lot, ~107 four tiles from its edge, nothing at 14; two plants add up; nothing leaves the map', () => {
    const state = town();
    const plant = stampPlaceable(state, 'coal_plant', 0, HIGHWAY_ROW + 2); // against the map's left edge
    recomputeUtilities(state);
    expect(buildingWaterOf(state, plant)).toEqual({ strength: 150, edge: 0, radius: 14 });
    const row = HIGHWAY_ROW + 3;
    expect(waterPollutionAt(state, 2, row)).toBe(150);
    expect(waterPollutionAt(state, 3 + 4, row)).toBeCloseTo(150 * (1 - 4 / 14), 3);
    expect(Math.round(waterPollutionAt(state, 7, row))).toBe(107);
    expect(waterPollutionAt(state, 3 + 14, row)).toBe(0);
    expect(waterPollutionAt(state, 3 + 13, row)).toBeGreaterThan(0);
    // A second plant beside it: the field is the sum.
    const one = waterPollutionAt(state, 12, row);
    stampPlaceable(state, 'coal_plant', 20, HIGHWAY_ROW + 2);
    recomputeUtilities(state);
    expect(waterPollutionAt(state, 12, row)).toBeCloseTo(one + 150 * (1 - 8 / 14), 2);
    expect(waterPollutionField(state)).toHaveLength(32 * 32);
  });

  it('the treatment plant: −300 on its lot, −275 at 24 tiles, −250 at 48, 0 at 49; air and parks stamp as before', () => {
    const size = 120;
    const field = new Float64Array(size * size);
    const lot = { x: 0, y: 0, w: 7, h: 6 };
    stampEdgeSourceTo(size, size, field, lot, T.water_treatment.strength, T.water_treatment.edge, T.water_treatment.radius);
    const at = (d: number): number => field[0 * size + 6 + d]!;
    expect(at(0)).toBe(-300);
    expect(at(24)).toBe(-275);
    expect(at(48)).toBe(-250);
    expect(at(49)).toBe(0);
    expect(edgeValue(48, -300, -250, 48)).toBe(-250);
    // With no edge strength it is the air's stamp, tile for tile.
    const a = new Float64Array(size * size);
    const b = new Float64Array(size * size);
    stampEdgeSource(size, size, a, { x: 30, y: 30, w: 4, h: 4 }, 150, 14);
    stampEdgeSourceTo(size, size, b, { x: 30, y: 30, w: 4, h: 4 }, 150, 0, 14);
    expect(b).toEqual(a);
  });

  it('a treatment plant cleans only with a road, power and water funding; at 50 % half as much, at 90 % of its life × 0.55', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    const plant = stampPlaceable(state, 'water_treatment', 10, HIGHWAY_ROW + 4);
    expect(treatmentWorks(state, plant)).toBe(false); // no power yet
    wirePower(state);
    expect(treatmentWorks(state, plant)).toBe(true);
    expect(buildingWaterOf(state, plant)).toEqual({ strength: -300, edge: -250, radius: 48 });
    run(state, { type: 'setFunding', department: 'water', level: 50 });
    expect(buildingWaterOf(state, plant)).toEqual({ strength: -150, edge: -125, radius: 48 });
    run(state, { type: 'setFunding', department: 'water', level: 100 });
    plant.wear = 900_000;
    expect(buildingWaterOf(state, plant)!.strength).toBeCloseTo(-300 * 0.55, 10);
    expect(buildingWaterOf(state, plant)!.edge).toBeCloseTo(-250 * 0.55, 10);
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    expect(buildingWaterOf(state, plant)).toBeNull();
    state.world.access.fill(0);
    run(state, { type: 'setFunding', department: 'water', level: 100 });
    expect(treatmentWorks(state, plant)).toBe(false);
  });

  it('R/C/I pollute by stage (AP-31); a plant that does not work pollutes nothing; a ruin nothing', () => {
    const state = town();
    const home = stampBuilding(state, { x: 10, y: 20, kind: 'R', stage: 3 });
    const factory = stampBuilding(state, { x: 20, y: 20, kind: 'I', stage: 3, w: 2, h: 2 });
    // By stage (P5-02, AP-57: `stageFigures.water`); a farm by `byType.farmWaterPollution` (BALANCE §17 P).
    const SW = BALANCE.stageFigures.water;
    expect(buildingWaterOf(state, home)).toEqual({ strength: SW.R.strength[2], edge: 0, radius: SW.R.radius[2] });
    expect(buildingWaterOf(state, factory)).toEqual({ strength: SW.I.strength[2], edge: 0, radius: SW.I.radius[2] });
    const farm = stampBuilding(state, { x: 24, y: 24, kind: 'I', stage: 1, developer: 'IA', w: 4, h: 4 });
    expect(buildingWaterOf(state, farm)).toEqual({ ...BALANCE.byType.farmWaterPollution, edge: 0 });
    const plant = stampPlaceable(state, 'coal_plant', 2, HIGHWAY_ROW + 2);
    run(state, { type: 'setBuildingFunding', id: plant.id, funding: 0 });
    expect(buildingWaterOf(state, plant)).toBeNull(); // 0 % funding: it makes nothing, it burns nothing
    run(state, { type: 'setBuildingFunding', id: plant.id, funding: 100 });
    expect(buildingWaterOf(state, plant)).not.toBeNull();
    plant.state = 'abandoned';
    plant.abandonCause = 'explosion';
    expect(buildingWaterOf(state, plant)).toBeNull();
  });
});

describe('the field kept up to date (P4-04)', () => {
  it('stamping only what changed gives exactly the field built from scratch, as a loaded game builds it', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 2, HIGHWAY_ROW + 2);
    const homes = [8, 9, 10, 11, 12].map((x) => stampBuilding(state, { x, y: HIGHWAY_ROW + 3, kind: 'R', stage: 1 }));
    stampPlaceable(state, 'water_treatment', 14, HIGHWAY_ROW + 8);
    wirePower(state);
    waterPollutionField(state);
    // Homes grow, one goes, a factory comes, the plant stops: the cached field follows step by step.
    homes[0]!.stage = 3;
    homes[2]!.state = 'abandoned';
    homes[2]!.abandonCause = 'decline';
    stampBuilding(state, { x: 20, y: 20, kind: 'I', stage: 3, w: 2, h: 2 });
    const kept = Float64Array.from(waterPollutionField(state));
    run(state, { type: 'setFunding', department: 'water', level: 30 });
    recomputeUtilities(state);
    const kept2 = Float64Array.from(waterPollutionField(state));
    // A copy of the state has no cache: its field is built from scratch.
    const fresh = waterPollutionField({ ...state });
    expect(kept2).toEqual(fresh);
    expect(kept2).not.toEqual(kept);
  });
});

describe('effects (BALANCE §17 P, AP-32)', () => {
  it('a pump among a coal, a second coal, an oil plant and a waste-to-energy plant (> 512) stops; a treatment plant brings it back in the same recompute', () => {
    const state = town();
    // The four 4×4 plants at the pump's four diagonal corners, √2 tiles from it.
    stampPlaceable(state, 'coal_plant', 6, 6);
    stampPlaceable(state, 'coal_plant', 11, 6);
    stampPlaceable(state, 'oil_plant', 6, 11);
    const wte = stampPlaceable(state, 'waste_to_energy', 11, 11);
    const pump = stampPlaceable(state, 'water_pump', 10, 10);
    wirePower(state);
    expect(buildingWaterOf(state, wte)).not.toBeNull(); // it works: road, power, funding
    const field = waterPollutionField(state);
    const under = footprintWaterPollution(field, 32, pump);
    expect(under).toBeGreaterThan(WP.pumpStopsAbove);
    expect(pumpPolluted(field, 32, pump)).toBe(true);
    expect(state.stats.waterSupply).toBe(0);
    // City issues: the pump stopped in polluted water, a treatment plant to build.
    expect(cityProblems(state, diagnosticsContext(state)).find((p) => p.code === 'utility_not_working')).toMatchObject({
      reason: 'polluted',
      count: 1,
      actions: [{ kind: 'build', target: 'water_treatment' }],
    });
    // The map (P4-04): the signed field, the pump stopped.
    const map = mapData(state, 'water_pollution', 'result', null);
    expect(map.cells[pump.y * 32 + pump.x]).toBe(MapCell.facility_down);
    expect(map.values[20 * 32 + 9]).toBeCloseTo(waterPollutionAt(state, 9, 20), 3);
    // A treatment plant 10 tiles off: the water under the pump falls below 512 and it pumps in the same recompute.
    stampPlaceable(state, 'water_treatment', 20, 8);
    wirePower(state);
    expect(footprintWaterPollution(waterPollutionField(state), 32, pump)).toBeLessThan(WP.pumpStopsAbove);
    expect(state.stats.waterSupply).toBe(placeableSpec('water_pump').capacity);
    expect(mapData(state, 'water_pollution', 'result', null).cells[pump.y * 32 + pump.x]).toBe(MapCell.facility);
  });

  it('a home 4 tiles from a coal plant tends to ~11 points less health from its water; a treatment plant takes it off', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 2, HIGHWAY_ROW + 2); // tiles 2..5
    const home = stampBuilding(state, { x: 9, y: HIGHWAY_ROW + 3, kind: 'R', stage: 2 }); // 4 tiles past the edge
    wirePower(state);
    const water = waterPollutionAt(state, home.x, home.y);
    expect(water).toBeGreaterThan(105);
    expect(waterHealthTerm(water)).toBeCloseTo(-0.1 * water, 6);
    expect(Math.round(-waterHealthTerm(water))).toBe(11);
    expect(healthTarget(0, 0, 0, 1, water) - healthTarget(0, 0, 0, 1, 0)).toBe(-11);
    // The monthly step reads it: health goes to the target with the water term.
    const services = allocateServices(state);
    const pollution = state.world.pollution[home.y * 32 + home.x]!;
    for (let m = 0; m < 120; m++) updateHealth(state, services);
    expect(home.health).toBe(healthTarget(0, pollution, 0, 1, water));
    // A treatment plant nearby: the water is clean, the term is gone.
    stampPlaceable(state, 'water_treatment', 14, HIGHWAY_ROW + 8);
    wirePower(state);
    expect(waterPollutionAt(state, home.x, home.y)).toBeLessThan(0);
    expect(waterHealthTerm(waterPollutionAt(state, home.x, home.y))).toBe(0);
  });

  it('desirability does not read water pollution', () => {
    const state = town();
    stampPlaceable(state, 'coal_plant', 2, HIGHWAY_ROW + 2);
    stampPlaceable(state, 'water_treatment', 14, HIGHWAY_ROW + 8);
    for (let x = 8; x < 14; x++) stampBuilding(state, { x, y: HIGHWAY_ROW + 3, kind: 'R', stage: 1 });
    wirePower(state);
    recomputeDesirability(state);
    const before = Uint8Array.from(state.world.desirability);
    const cleaned = Float64Array.from(waterPollutionField(state));
    // Water funding at 0: the treatment plant stops, the water gets dirty — the air is the same, so is desirability.
    run(state, { type: 'setFunding', department: 'water', level: 0 });
    recomputeUtilities(state);
    expect(waterPollutionField(state)).not.toEqual(cleaned);
    recomputeDesirability(state, undefined, airField(state));
    expect(state.world.desirability).toEqual(before);
  });
});
