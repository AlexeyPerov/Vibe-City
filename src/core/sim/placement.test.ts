import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { PLACEABLE_KINDS, placeableSpec } from '../config/civic.ts';
import { validateCommand } from '../rules/validate.ts';
import { blankGame, HIGHWAY_ROW, run } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { CIVIC_KINDS, DEPARTMENTS, type PlaceableKind } from '../types.ts';
import { idx } from '../world/world.ts';
import { effectiveCapacity, operatingExpenses, upkeepAtFunding } from './finance.ts';
import { facilityStatus } from './services.ts';
import { landfillOutlook, landfillTerms, placeableTerms, placementGaps, placementOutlook, reachRect } from './placement.ts';
import { recomputeUtilities } from './utilities.ts';

const NEAR = HIGHWAY_ROW + 1; // a footprint right below the highway has road access

/** A blank city with a power plant and a water pump working by the highway. */
function poweredCity(): GameState {
  const state = blankGame({ funds: 1_000_000 });
  expect(run(state, { type: 'placeBuilding', kind: 'power_plant', x: 0, y: NEAR }).result.ok).toBe(true);
  expect(run(state, { type: 'placeBuilding', kind: 'water_pump', x: 3, y: NEAR }).result.ok).toBe(true);
  recomputeUtilities(state);
  expect(state.stats.powerSupply).toBeGreaterThan(0);
  expect(state.stats.waterSupply).toBeGreaterThan(0);
  return state;
}

describe('placeableTerms', () => {
  it('upkeep and capacity at the department funding by the shared finance functions; utilities fixed', () => {
    const state = blankGame();
    for (const level of [0, 35, 50, 100]) {
      for (const d of DEPARTMENTS) state.economy.funding[d] = level;
      for (const kind of CIVIC_KINDS) {
        const spec = placeableSpec(kind);
        expect(placeableTerms(kind, state.economy.funding)).toMatchObject({
          kind,
          cost: spec.cost,
          upkeep: upkeepAtFunding(spec.upkeep, level),
          funding: level,
          capacity: effectiveCapacity(spec.capacity, level),
          nominal: spec.capacity,
          radius: spec.radius,
          buildDays: spec.buildDays,
        });
      }
      expect(placeableTerms('power_plant', state.economy.funding)).toMatchObject({
        upkeep: BALANCE.utilities.power_plant.upkeep,
        funding: null,
        capacity: BALANCE.utilities.power_plant.capacity,
      });
    }
  });

  it('the upkeep a preview shows is what the month close books more after placing, at any funding', () => {
    for (const level of [0, 35, 100]) {
      for (const kind of PLACEABLE_KINDS) {
        const state = blankGame({ funds: 1_000_000 });
        for (const d of DEPARTMENTS) state.economy.funding[d] = level;
        const line = placeableSpec(kind).expenseLine;
        const before = operatingExpenses(state)[line];
        const shown = placementOutlook(state, kind, 10, NEAR).upkeep;
        expect(run(state, { type: 'placeBuilding', kind, x: 10, y: NEAR }).result.ok).toBe(true);
        expect(operatingExpenses(state)[line] - before, `${kind} at ${level}%`).toBe(shown);
      }
    }
  });
});

describe('placementGaps', () => {
  it('on a blank map: services lack power and water, far away a road too; parks only need a road', () => {
    const state = blankGame();
    expect(placementGaps(state, 'police_station', 10, NEAR)).toEqual(['no_power', 'no_water']);
    expect(placementGaps(state, 'police_station', 10, 20)).toEqual(['no_road', 'no_power', 'no_water']);
    expect(placementGaps(state, 'park', 10, NEAR)).toEqual([]);
    expect(placementGaps(state, 'plaza', 10, 20)).toEqual(['no_road']);
    expect(placementGaps(state, 'power_plant', 10, NEAR)).toEqual([]);
    expect(placementGaps(state, 'water_pump', 10, NEAR)).toEqual(['no_power']);
  });

  it('nothing missing next to a powered road; 0% funding is a gap of its own', () => {
    const state = poweredCity();
    for (const kind of CIVIC_KINDS) expect(placementGaps(state, kind, 10, NEAR), kind).toEqual([]);
    state.economy.funding.health = 0;
    expect(placementGaps(state, 'hospital', 10, NEAR)).toEqual(['unfunded']);
    expect(placementGaps(state, 'school', 10, NEAR)).toEqual([]);
  });

  it('agrees with facilityStatus once the building stands finished', () => {
    for (const [x, y] of [[10, NEAR], [10, 20]] as const) {
      for (const city of [blankGame({ funds: 1_000_000 }), poweredCity()]) {
        const gaps = placementGaps(city, 'school', x, y);
        expect(run(city, { type: 'placeBuilding', kind: 'school', x, y }).result.ok).toBe(true);
        const b = city.buildings.at(-1)!;
        b.state = 'active';
        recomputeUtilities(city);
        const status = facilityStatus(city, b);
        expect(status).toBe(gaps[0] ?? 'working');
      }
    }
  });

  it('a lack of spare power is a gap even inside the network', () => {
    const state = poweredCity();
    state.stats.powerDemand = state.stats.powerSupply - placeableSpec('hospital').powerUse + 1;
    expect(placementGaps(state, 'hospital', 10, NEAR)).toEqual(['no_power']);
  });

  it('placementOutlook bundles the terms, the footprint, the reach and the gaps', () => {
    const state = blankGame();
    const o = placementOutlook(state, 'school', 10, NEAR);
    expect(o.footprint).toEqual({ x: 10, y: NEAR, w: 2, h: 2 });
    expect(o.reach).toEqual(reachRect('school', 10, NEAR, 32, 32));
    expect(o.gaps).toEqual(placementGaps(state, 'school', 10, NEAR));
    expect(o.cost).toBe(validateCommand(state, { type: 'placeBuilding', kind: 'school', x: 10, y: NEAR }).cost);
  });
});

describe('reachRect', () => {
  it('grows the footprint by the radius, clipped to the map; none without a radius', () => {
    const r = placeableSpec('hospital').radius;
    expect(reachRect('hospital', 30, 30, 64, 64)).toEqual({ x: 30 - r, y: 30 - r, w: 2 + 2 * r, h: 2 + 2 * r });
    expect(reachRect('park', 0, 0, 32, 32)).toEqual({ x: 0, y: 0, w: 1 + placeableSpec('park').radius, h: 1 + placeableSpec('park').radius });
    for (const kind of ['power_plant', 'water_pump', 'recycling_center', 'incinerator'] as PlaceableKind[]) {
      expect(reachRect(kind, 10, 10, 64, 64)).toBeNull();
    }
  });
});

describe('landfillOutlook', () => {
  it('upkeep is the exact change of the waste line; storage, intake and tiles without a road', () => {
    const L = BALANCE.waste.landfill;
    for (const level of [0, 35, 100]) {
      const state = blankGame({ funds: 100_000 });
      state.economy.funding.waste = level;
      // One tile already zoned, so the rounding of the whole zone matters.
      expect(run(state, { type: 'zoneLandfill', rect: { x: 0, y: NEAR, w: 1, h: 1 } }).result.ok).toBe(true);
      // Three tiles by the highway, two out of road reach.
      const cmd = { type: 'zoneLandfill', rect: { x: 5, y: NEAR, w: 1, h: 3 } } as const;
      const far = { type: 'zoneLandfill', rect: { x: 5, y: 20, w: 2, h: 1 } } as const;
      const tiles = [...validateCommand(state, cmd).affected, ...validateCommand(state, far).affected];
      const o = landfillOutlook(state, tiles);
      expect(o).toMatchObject({ tiles: 5, funding: level, storage: 5 * L.capacityPerTile, offNetwork: 2 });
      expect(o.intake).toBe(3 * effectiveCapacity(L.intakePerTile, level));
      const before = operatingExpenses(state).waste;
      run(state, cmd);
      run(state, far);
      expect(operatingExpenses(state).waste - before).toBe(o.upkeep);
    }
    expect(landfillOutlook(blankGame(), [])).toMatchObject({ tiles: 0, upkeep: 0, storage: 0, intake: 0, offNetwork: 0 });
  });

  it('landfillTerms: one tile at the waste funding', () => {
    const state = blankGame();
    state.economy.funding.waste = 50;
    const L = BALANCE.waste.landfill;
    expect(landfillTerms(state.economy.funding)).toEqual({
      cost: L.zoneCost,
      upkeep: upkeepAtFunding(L.upkeepPerTile, 50),
      funding: 50,
      storage: L.capacityPerTile,
      intake: effectiveCapacity(L.intakePerTile, 50),
    });
  });

  it('reads the state only', () => {
    const state = poweredCity();
    const before = JSON.stringify({ e: state.economy, s: state.stats, rng: state.rng });
    placementOutlook(state, 'hospital', 12, NEAR);
    landfillOutlook(state, [idx(state.world, 20, 20)]);
    expect(JSON.stringify({ e: state.economy, s: state.stats, rng: state.rng })).toBe(before);
  });
});
