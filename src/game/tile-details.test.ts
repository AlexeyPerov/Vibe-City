import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding } from '../core/rules/test-helpers.ts';
import { lot, pinDemand, place, roadColumn, setDesirability, zoneRect } from '../core/sim/growth-fixtures.ts';
import { recomputeFields } from '../core/sim/fields.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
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
    expect(plant).toMatchObject({ kind: 'power_plant', output: { resource: 'power', capacity: 500, working: true }, upkeep: BALANCE.utilities.power_plant.upkeep, capacityUnit: null });
    expect(plant?.upkeep).toBe(300);

    place(state, 'water_pump', 20, 20); // far from roads: no access, no power
    expect(describeTile(state, 20, 20)?.building).toMatchObject({ output: { resource: 'water', capacity: 250, working: false }, upkeep: 100 });
    expect(describeTile(state, 5, HIGHWAY_ROW + 1)).toMatchObject({ power: true });
  });

  it('says why the tile does not grow (T15): reasons, the chance when nothing blocks, what drags desirability', () => {
    const state = blankGame();
    pinDemand(state, { R: 50 });
    expect(describeTile(state, 3, 20)?.growth).toEqual({ blockers: [{ code: 'no_zone' }], chance: null, drags: [] });
    zoneRect(state, 'R', 3, 6);
    const lotGrowth = describeTile(state, 3, 6)?.growth;
    expect(lotGrowth?.blockers).toEqual([]);
    expect(lotGrowth?.chance).toBeGreaterThan(0);

    // A house next to a power plant: the plant's pollution keeps it at stage 1.
    state.tick = 24 * 30;
    place(state, 'power_plant', 6, HIGHWAY_ROW + 1);
    lot(state, 5, HIGHWAY_ROW + 2);
    recomputeFields(state);
    const house = describeTile(state, 5, HIGHWAY_ROW + 2)?.growth;
    expect(house?.blockers.map((b) => b.code)).toEqual(['low_desirability']);
    expect(house?.drags[0]?.term).toBe('pollution');
    expect(house?.chance).toBeNull();
    setDesirability(state, 90, 5, HIGHWAY_ROW + 2);
    expect(describeTile(state, 5, HIGHWAY_ROW + 2)?.growth?.drags).toEqual([]);

    // Utilities never grow: no section.
    expect(describeTile(state, 6, HIGHWAY_ROW + 1)?.growth).toBeNull();
  });

  it('describes a civic building by its class: no stage, no capacity, catalog upkeep, no growth (P2-00)', () => {
    const state = blankGame();
    stampBuilding(state, { x: 12, y: 12, kind: 'school', w: 2, h: 2 });
    const tile = describeTile(state, 13, 13);
    expect(tile?.building).toMatchObject({
      kind: 'school',
      class: 'civic',
      stage: null,
      capacity: 0,
      capacityUnit: null,
      output: null,
      upkeep: BALANCE.civic.school.upkeep,
      powerUse: BALANCE.civic.school.powerUse,
      waterUse: BALANCE.civic.school.waterUse,
    });
    expect(tile?.growth).toBeNull();
    stampBuilding(state, { x: 2, y: 12, kind: 'R', w: 2, h: 2, level: 3 });
    expect(describeTile(state, 3, 13)?.building).toMatchObject({ class: 'zone', stage: 'big', status: null });
  });

  it('a park says whether it works and why not; upkeep is shown either way (P2-02)', () => {
    const state = blankGame();
    stampBuilding(state, { x: 10, y: HIGHWAY_ROW + 2, kind: 'park', state: 'construction', readyAt: 10 });
    stampBuilding(state, { x: 12, y: HIGHWAY_ROW + 2, kind: 'park' });
    stampBuilding(state, { x: 12, y: 20, kind: 'plaza', w: 2, h: 2 });
    const upkeep = BALANCE.civic.park.upkeep;
    expect(describeTile(state, 10, HIGHWAY_ROW + 2)?.building).toMatchObject({ status: 'construction', upkeep, readyInDays: 10 });
    expect(describeTile(state, 12, HIGHWAY_ROW + 2)?.building).toMatchObject({ status: 'working', upkeep, class: 'civic' });
    expect(describeTile(state, 13, 21)?.building).toMatchObject({ status: 'no_road', upkeep: BALANCE.civic.plaza.upkeep });
    expect(describeTile(state, 13, 21)?.growth).toBeNull();
    state.economy.funding.parks = 0;
    expect(describeTile(state, 12, HIGHWAY_ROW + 2)?.building?.status).toBe('unfunded');
    stampBuilding(state, { x: 20, y: HIGHWAY_ROW + 1, kind: 'water_pump' });
    expect(describeTile(state, 20, HIGHWAY_ROW + 1)?.building).toMatchObject({ class: 'utility', status: null });
  });

  it('a service facility says whether it works and why not: power, water, funding (P2-04)', () => {
    const state = blankGame();
    stampBuilding(state, { x: 2, y: HIGHWAY_ROW + 1, kind: 'police_station', w: 2, h: 2 });
    recomputeUtilities(state);
    const status = (): unknown => describeTile(state, 3, HIGHWAY_ROW + 2)?.building?.status;
    expect(status()).toBe('no_power');
    stampBuilding(state, { x: 28, y: HIGHWAY_ROW - 2, kind: 'power_plant', w: 2, h: 2 });
    recomputeUtilities(state);
    expect(status()).toBe('no_water');
    stampBuilding(state, { x: 30, y: HIGHWAY_ROW - 1, kind: 'water_pump' });
    recomputeUtilities(state);
    expect(describeTile(state, 3, HIGHWAY_ROW + 2)?.building).toMatchObject({ status: 'working', upkeep: BALANCE.civic.police_station.upkeep });
    state.economy.funding.police = 0;
    expect(status()).toBe('unfunded');
  });
});
