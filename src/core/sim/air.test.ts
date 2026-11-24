import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { airAt, airField, airSources, buildingAirOf, layerValue, withAirSources, zoneAirOf } from './air.ts';

const A = BALANCE.air;

describe('air sources (GAME_DESIGN proto-3 §8, AP-12)', () => {
  it('an active R/C/I by zone and stage; nothing under construction or abandoned', () => {
    const state = blankGame({ highwayRow: null });
    const factory = stampBuilding(state, { x: 5, y: 5, kind: 'I', level: 3 });
    expect(zoneAirOf(factory)).toEqual({ strength: A.zones.I.strength[3], radius: A.zones.I.radius[3] });
    const big = stampBuilding(state, { x: 8, y: 8, kind: 'I', level: 3, w: 2, h: 2 });
    expect(zoneAirOf(big)).toEqual({ strength: A.zones.I.strength.big, radius: A.zones.I.radius.big });
    expect(zoneAirOf({ ...factory, state: 'construction' })).toBeNull();
    expect(zoneAirOf({ ...factory, state: 'abandoned' })).toBeNull();
  });

  it('catalog kinds with their SC4 air: plants pollute, parks clean, waste plants only while they work', () => {
    const state = blankGame({ highwayRow: null });
    expect(buildingAirOf(stampPlaceable(state, 'coal_plant', 2, 2))).toEqual(placeableSpec('coal_plant').air);
    expect(buildingAirOf(stampPlaceable(state, 'large_park', 10, 2))!.strength).toBe(-15);
    expect(buildingAirOf(stampPlaceable(state, 'plaza', 14, 2))).toBeNull(); // no air of its own
    expect(buildingAirOf(stampPlaceable(state, 'waste_to_energy', 20, 2))).toBeNull(); // `wastePollutionSources`
    expect(buildingAirOf(stampPlaceable(state, 'coal_plant', 2, 20, { state: 'construction' }))).toBeNull();
  });

  it('the sources come in building id order, scaled by the air ordinances when positive', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 2, 2);
    stampPlaceable(state, 'large_park', 10, 2);
    state.economy.ordinances.push('clean_air');
    const sources = airSources(state);
    expect(sources.map((s) => s.strength)).toEqual([200 * 0.9, -15]);
  });

  it('Landfill Gas Recovery takes 3% off the air of the waste plants, not the power plants (landfills have none, P3-10)', () => {
    const state = blankGame();
    stampPlaceable(state, 'coal_plant', 2, 5);
    stampPlaceable(state, 'waste_to_energy', 10, 5); // by the highway: it works
    expect(airSources(state).map((s) => s.strength)).toEqual([200, 250]);
    state.economy.ordinances = ['landfill_gas'];
    expect(airSources(state).map((s) => s.strength)).toEqual([200, 250 * 0.97]);
    state.economy.ordinances = ['clean_air', 'landfill_gas'];
    const [coal, wte] = airSources(state).map((s) => s.strength);
    expect(coal).toBeCloseTo(200 * 0.9, 9);
    expect(wte).toBeCloseTo(250 * 0.9 * 0.97, 9);
  });
});

describe('airField and previews', () => {
  it('sums exactly the sources `airSources` lists, in its order (the field packs them without objects, P3-11)', () => {
    const state = blankGame();
    stampPlaceable(state, 'coal_plant', 2, 5);
    stampPlaceable(state, 'waste_to_energy', 10, 5);
    stampPlaceable(state, 'large_park', 20, 8);
    for (let x = 0; x < 12; x++) stampBuilding(state, { x, y: 12, kind: x % 3 === 0 ? 'I' : 'R', level: ([1, 2, 3] as const)[x % 3] });
    stampBuilding(state, { x: 14, y: 14, kind: 'C', level: 3, w: 2, h: 2 });
    stampBuilding(state, { x: 18, y: 14, kind: 'R', level: 2, state: 'abandoned' });
    state.economy.ordinances = ['clean_air', 'landfill_gas'];
    const expected = withAirSources(blankGame(), airSources(state)); // a map with the same highway and no sources
    expect(Array.from(airField(state))).toEqual(Array.from(expected));
  });

  it('a preview adds its sources to a copy; the kept field stays as it is', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 2, 2);
    const kept = airField(state);
    const before = airAt(state, 20, 20);
    const preview = withAirSources(state, [{ x: 20, y: 20, w: 1, h: 1, strength: 30, radius: 3 }]);
    expect(preview).not.toBe(kept);
    expect(preview[20 * state.world.width + 20]).toBe(before + 30);
    expect(airAt(state, 20, 20)).toBe(before);
    expect(airField(state)).toBe(kept);
  });

  it('the layer value is the rounded sum, 0 below clean air, at most the layer maximum', () => {
    expect(layerValue(12.4)).toBe(12);
    expect(layerValue(12.5)).toBe(13);
    expect(layerValue(-30)).toBe(0);
    expect(layerValue(1000)).toBe(A.layerMax);
  });
});
