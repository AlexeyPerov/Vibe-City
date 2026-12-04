import { BALANCE } from '../config/balance.ts';
import { describe, expect, it } from 'vitest';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { fundingMax, type GameState } from '../state.ts';
import { DEPARTMENTS, isAllocatedService, type CivicKind, type Department } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { departmentEffect, withFunding } from './departments.ts';
import { operatingExpenses } from './finance.ts';
import { workingParks } from './parks.ts';
import { coverageSources } from './coverage-field.ts';
import { allocateServices, facilityStatus } from './services.ts';
import { producerSupply, recomputeUtilities } from './utilities.ts';
import { wasteCapacities, wastePlants } from './waste.ts';

const ROW = HIGHWAY_ROW + 1;

function civic(state: GameState, kind: CivicKind, x: number, y: number, extra: Partial<Building> = {}): Building {
  const { w, h } = placeableSpec(kind);
  return stampBuilding(state, { kind, x, y, w, h, ...extra });
}

/**
 * Every department has something: two police stations (one cut off from the roads: police works anyway, P3-05), a fire station
 * under construction, a school, a clinic, a park and a plaza, a recycling center, a waste-to-energy
 * plant and a landfill strip, with houses around them. Power and water reach the buildings by the highway.
 */
function city(): GameState {
  const state = blankGame({ funds: 1_000_000 });
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  civic(state, 'police_station', 0, ROW); // 3×2: tiles 0..2
  civic(state, 'police_station', 2, 20); // far from the highway: no road
  civic(state, 'fire_station', 3, ROW, { state: 'construction', readyAt: 40 }); // 1×2
  civic(state, 'primary_school', 4, ROW);
  civic(state, 'clinic', 6, ROW);
  civic(state, 'park', 8, ROW);
  civic(state, 'plaza', 9, ROW);
  civic(state, 'recycling_center', 0, HIGHWAY_ROW - 2); // 3×2 above the highway
  civic(state, 'waste_to_energy', 3, HIGHWAY_ROW - 4); // 4×4: tiles 3..6, 0..3
  for (let x = 13; x < 20; x++) stampBuilding(state, { kind: 'R', x, y: ROW, stage: 2 });
  recomputeUtilities(state);
  expect(run(state, { type: 'zoneLandfill', rect: { x: 20, y: ROW, w: 4, h: 2 } }).result.ok).toBe(true);
  return state;
}

/** What the city really has now, read the way the month close and the allocation read it. */
function actual(state: GameState, d: Department): { upkeep: number; working: number; capacity: number | null } {
  const upkeep = operatingExpenses(state)[d];
  if (d === 'police' || d === 'fire') {
    // No places (P3-05, P3-06): the strength of the working stations of the field.
    const stations = state.buildings.filter((b) => b.kind.startsWith(`${d}_`));
    const working = stations.filter((b) => facilityStatus(state, b) === 'working').length;
    return { upkeep, working, capacity: Math.round(coverageSources(state, d).reduce((n, s) => n + s.strength, 0)) };
  }
  if (isAllocatedService(d)) {
    const { facilities } = allocateServices(state)[d];
    return { upkeep, working: facilities.filter((f) => f.status === 'working').length, capacity: facilities.reduce((n, f) => n + f.effective, 0) };
  }
  if (d === 'waste') {
    const c = wasteCapacities(state);
    // Units a month it can collect: burning and landfill intake (P3-09: recycling lowers generation instead).
    return { upkeep, working: wastePlants(state).filter((p) => p.working).length, capacity: c.incineration + c.intake };
  }
  if (d === 'power' || d === 'water') {
    // Proto-4 (P4-00): what the finished plants or water buildings give a month at their funding (`producerSupply`).
    const supplies = state.buildings.filter((b) => catalogSpec(b.kind)?.department === d && b.state === 'active').map((b) => producerSupply(state, b, d));
    return { upkeep, working: supplies.filter((x) => x > 0).length, capacity: supplies.reduce((n, x) => n + x, 0) };
  }
  return { upkeep, working: workingParks(state).length, capacity: null };
}

describe('departmentEffect (P2-10 funding preview)', () => {
  it('at 0/50/100% shows exactly the upkeep and capacity the city has after setFunding', () => {
    for (const d of DEPARTMENTS) {
      for (const level of [0, 50, 100, 35, ...(d === 'parks' ? [] : [110, 120])]) {
        const state = city();
        const preview = departmentEffect(state, d, level);
        expect(run(state, { type: 'setFunding', department: d, level }).result.ok).toBe(true);
        expect(preview, `${d} at ${level}%`).toMatchObject(actual(state, d));
        expect(departmentEffect(state, d)).toEqual(preview);
      }
    }
  });

  it('counts buildings in any status and capacity only of the working ones', () => {
    const state = city();
    // Police works without a road (P3-05): both stations, their strength added up.
    const police = departmentEffect(state, 'police');
    expect(police).toMatchObject({ buildings: 2, working: 2, capacity: 2 * placeableSpec('police_station').strength });
    expect(departmentEffect(state, 'police', 50).capacity).toBe(placeableSpec('police_station').strength);
    expect(departmentEffect(state, 'fire')).toMatchObject({ buildings: 1, working: 0, capacity: 0 });
    expect(departmentEffect(state, 'fire').upkeep).toBe(placeableSpec('fire_station').upkeep); // construction pays
    expect(departmentEffect(state, 'parks')).toMatchObject({ buildings: 2, working: 2, capacity: null });
    const waste = departmentEffect(state, 'waste');
    expect(waste.buildings).toBe(2);
    expect(waste.capacity).toBe(placeableSpec('waste_to_energy').capacity + 8 * BALANCE.sanitation.landfill.intakePerTile);
  });

  it('a department unfunded now works again in the preview of a level above 0', () => {
    const state = city();
    run(state, { type: 'setFunding', department: 'education', level: 0 });
    expect(departmentEffect(state, 'education')).toMatchObject({ working: 0, capacity: 0 });
    expect(departmentEffect(state, 'education', 50)).toMatchObject({ working: 1, capacity: placeableSpec('primary_school').places / 2 });
  });

  it('changes nothing: same hash, same funding table, invalid levels refused', () => {
    const state = city();
    const before = hashState(state);
    const funding = state.economy.funding;
    for (const d of DEPARTMENTS) for (let level = 0; level <= fundingMax(d); level += 5) departmentEffect(state, d, level);
    expect(hashState(state)).toBe(before);
    expect(state.economy.funding).toBe(funding);
    expect(funding).toEqual({ police: 100, fire: 100, education: 100, health: 100, parks: 100, waste: 100, power: 100, water: 100 });
    expect(withFunding(state, 'police', 100)).toBe(state);
    expect(withFunding(state, 'police', 40).economy.funding.police).toBe(40);
    expect(() => departmentEffect(state, 'police', 42)).toThrow(RangeError);
    expect(() => departmentEffect(state, 'police', 125)).toThrow(RangeError);
    expect(() => departmentEffect(state, 'parks', 105)).toThrow(RangeError);
  });
});
