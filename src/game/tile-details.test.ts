import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../core/rules/test-helpers.ts';
import { place, roadColumn } from '../core/sim/growth-fixtures.ts';
import { describeTile } from './tile-details.ts';

describe('describeTile', () => {
  it('is null off the map', () => {
    const state = blankGame();
    expect(describeTile(state, -1, 0)).toBeNull();
    expect(describeTile(state, 0, 32)).toBeNull();
  });

  it('describes zone, roads and access', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, HIGHWAY_ROW + 4);
    run(state, { type: 'buildRoad', path: [{ x: 20, y: 20 }, { x: 21, y: 20 }] });
    run(state, { type: 'zone', rect: { x: 11, y: 6, w: 1, h: 1 }, zone: 'C' });

    expect(describeTile(state, 3, HIGHWAY_ROW)).toMatchObject({ road: 'highway', roadConnected: true });
    expect(describeTile(state, 10, HIGHWAY_ROW + 2)).toMatchObject({ road: 'road', roadConnected: true });
    expect(describeTile(state, 20, 20)).toMatchObject({ road: 'road', roadConnected: false });
    expect(describeTile(state, 11, 6)).toMatchObject({ zone: 'C', road: null, access: true, building: null });
    expect(describeTile(state, 25, 28)).toMatchObject({ zone: null, access: false, power: false, water: false });
  });

  it('describes zone buildings: stage, state, capacity, age, needs', () => {
    const state = blankGame();
    state.tick = 30 * 14 + 5;
    stampBuilding(state, { x: 2, y: 10, kind: 'R', level: 3, bornAt: 30 * 2 });
    stampBuilding(state, { x: 4, y: 10, kind: 'I', level: 2, state: 'abandoned', troubleMonths: 2 });
    stampBuilding(state, { x: 6, y: 10, kind: 'C', state: 'construction', readyAt: state.tick + 12, bornAt: state.tick - 8 });
    stampBuilding(state, { x: 8, y: 10, kind: 'C', level: 3, w: 2, h: 2 });

    expect(describeTile(state, 2, 10)?.building).toMatchObject({
      kind: 'R',
      stage: 3,
      state: 'active',
      capacity: 45,
      capacityUnit: 'residents',
      powerUse: 4,
      waterUse: 3,
      ageMonths: 12,
      readyInDays: null,
      output: null,
    });
    expect(describeTile(state, 4, 10)?.building).toMatchObject({ state: 'abandoned', capacity: 0, capacityUnit: 'jobs', troubleMonths: 2, powerUse: 0 });
    expect(describeTile(state, 6, 10)?.building).toMatchObject({ state: 'construction', capacity: 0, readyInDays: 12 });
    // Any tile of a 2×2 shows the whole building.
    expect(describeTile(state, 9, 11)?.building).toMatchObject({ stage: 'big', capacity: 110, w: 2, h: 2 });
  });

  it('describes utilities: output, whether they work, upkeep', () => {
    const state = blankGame();
    place(state, 'power_plant', 3, HIGHWAY_ROW + 1);
    const plant = describeTile(state, 4, HIGHWAY_ROW + 2)?.building;
    expect(plant).toMatchObject({ kind: 'power_plant', output: { resource: 'power', capacity: 500, working: true }, upkeep: 200, capacityUnit: null });

    place(state, 'water_pump', 20, 20); // far from roads: no access, no power
    expect(describeTile(state, 20, 20)?.building).toMatchObject({ output: { resource: 'water', capacity: 250, working: false }, upkeep: 80 });
    expect(describeTile(state, 5, HIGHWAY_ROW + 1)).toMatchObject({ power: true });
  });
});
