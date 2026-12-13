import { describe, expect, it } from 'vitest';
import { placeableSpec } from '../core/config/civic.ts';
import type { WasteMassReport } from '../core/contracts.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, wire } from '../core/rules/test-helpers.ts';
import { allocateServices } from '../core/sim/services.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import type { GameState } from '../core/state.ts';
import type { CivicKind } from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';
import { facilityVisuals, markerOf, overloadedServices, overloadedWastePlants } from './facility-status.ts';

const ROW = HIGHWAY_ROW + 1;

/** 32×32 town: highway on row 4, a coal plant and a water pump on it (services.test.ts). */
function poweredTown(): GameState {
  const state = blankGame();
  stampBuilding(state, { kind: 'coal_plant', x: 28, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
  stampBuilding(state, { kind: 'water_pump', x: 26, y: HIGHWAY_ROW - 1 });
  recomputeUtilities(state);
  return state;
}

function civic(state: GameState, kind: CivicKind, x: number, y: number, extra: Partial<Building> = {}): Building {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y, w, h, ...extra });
  wire(state); // P4-01: lines from the plant to every building
  return b;
}

function report(extra: Partial<WasteMassReport>): WasteMassReport {
  return {
    storedStart: 0,
    generated: 0,
    recycled: 0,
    burned: 0,
    decomposed: 0,
    storedEnd: 0,
    street: 0,
    landfill: 0,
    landfilled: 0,
    collected: 0,
    landfillFree: 0,
    intakeCapacity: 0,
    incinerationCapacity: 0,
    unprocessed: 0,
    unreachable: 0,
    ...extra,
  };
}

describe('markerOf', () => {
  it('names the first reason not to work, overload while working, nothing while built', () => {
    expect(markerOf('construction', true)).toBeNull();
    expect(markerOf('no_road', false)).toBe('no_road');
    expect(markerOf('no_power', true)).toBe('no_power');
    expect(markerOf('no_water', false)).toBe('no_water');
    expect(markerOf('unfunded', false)).toBe('unfunded');
    expect(markerOf('working', false)).toBeNull();
    expect(markerOf('working', true)).toBe('overloaded');
  });
});

describe('facilityVisuals', () => {
  it('reads the status the simulation uses: working, unfunded, cut off, under construction', () => {
    const state = poweredTown();
    const school = civic(state, 'primary_school', 2, ROW);
    const cutOff = civic(state, 'clinic', 10, 20);
    const site = civic(state, 'police_station', 14, ROW, { state: 'construction' });
    const plant = civic(state, 'waste_to_energy', 18, ROW);
    const marks = (): Record<number, string | null> => Object.fromEntries(facilityVisuals(state, new Set()).map((v) => [v.id, v.marker]));
    expect(marks()).toEqual({ [school.id]: null, [cutOff.id]: 'no_road', [site.id]: null, [plant.id]: null });
    expect(facilityVisuals(state, new Set()).find((v) => v.id === plant.id)?.smoking).toBe(true);

    expect(run(state, { type: 'setFunding', department: 'education', level: 0 }).result.ok).toBe(true);
    expect(run(state, { type: 'setFunding', department: 'waste', level: 0 }).result.ok).toBe(true);
    expect(marks()[school.id]).toBe('unfunded');
    // A stopped waste-to-energy plant does not smoke.
    expect(facilityVisuals(state, new Set()).find((v) => v.id === plant.id)).toMatchObject({ marker: 'unfunded', smoking: false });
    expect(facilityVisuals(state, new Set([school.id]))[0]?.marker).toBe('unfunded');
  });
});

describe('overload', () => {
  it('flags a service facility at its limit while consumers in its reach go short', () => {
    const state = poweredTown();
    const school = civic(state, 'primary_school', 2, ROW);
    // P5-02: stage-6 blocks of 2×3 (210 residents each, about 38 pupils).
    for (const x of [4, 6, 8, 10, 12, 14, 16]) stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 3, stage: 6 });
    wire(state);
    // ~270 pupils, the school takes 500 at full funding: enough.
    expect(overloadedServices(state, allocateServices(state)).has(school.id)).toBe(false);
    // Its staff at 50% (buses at 100 %, P3-07) take 250: the nearest houses are served, the rest are over capacity.
    expect(run(state, { type: 'setBuildingFunding', id: school.id, funding: 50 }).result.ok).toBe(true);
    expect(overloadedServices(state, allocateServices(state)).has(school.id)).toBe(true);
    expect(facilityVisuals(state, overloadedServices(state, allocateServices(state)))[0]?.marker).toBe('overloaded');
  });

  it('flags waste plants at their limit while waste stayed on the streets: burners that burnt all, centres short of residents', () => {
    const state = poweredTown();
    const recycling = civic(state, 'recycling_center', 2, ROW);
    const burner = civic(state, 'waste_to_energy', 6, ROW);
    // 5 280 residents (P5-02: stage-7 2×2 towers of 440) out of road reach (they draw nothing): one centre serves 25 000 of them at 100 %.
    for (let k = 0; k < 12; k++) stampBuilding(state, { kind: 'R', x: 2 * k, y: 20, w: 2, h: 2, stage: 7 });
    expect(overloadedWastePlants(state, null).size).toBe(0);
    const full = report({ burned: 300, incinerationCapacity: 300, unprocessed: 40 });
    expect([...overloadedWastePlants(state, full)]).toEqual([burner.id]);
    // At 10 % the centre serves 2 500 (P3-09, AP-17): fewer than the city has.
    run(state, { type: 'setFunding', department: 'waste', level: 10 });
    expect([...overloadedWastePlants(state, full)].sort()).toEqual([recycling.id, burner.id].sort());
    expect(overloadedWastePlants(state, { ...full, unprocessed: 0 }).size).toBe(0);
    expect([...overloadedWastePlants(state, { ...full, burned: 120 })]).toEqual([recycling.id]);
  });
});
