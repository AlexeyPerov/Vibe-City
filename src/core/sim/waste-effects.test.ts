import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant } from '../rules/test-helpers.ts';
import { emptyWasteStore, addStreetWaste, landfillCellAt, streetWasteAt } from '../world/waste-store.ts';
import { idx } from '../world/world.ts';
import { recomputeUtilities } from './utilities.ts';
import { BURNER_POLLUTION, buildingsOverWasteThreshold, landfillNuisance, streetWastePressure, wastePollutionSources } from './waste-effects.ts';

const W = BALANCE.waste;

describe('street waste pressure (GAME_DESIGN §5.1)', () => {
  it('free up to the threshold, then per unit, each term capped', () => {
    const free = W.street.freePerBuilding;
    expect(streetWastePressure(0)).toEqual({ excess: 0, desirability: 0, health: 0, fireRisk: 0 });
    expect(streetWastePressure(free)).toEqual({ excess: 0, desirability: 0, health: 0, fireRisk: 0 });
    // Desirability: the garbage term of a home lot (P3-08), −50 from 20 units above the threshold.
    expect(streetWastePressure(free + 3)).toEqual({ excess: 3, desirability: -7.5, health: -3, fireRisk: 3 });
    expect(streetWastePressure(10_000)).toEqual({ excess: 10_000 - free, desirability: -50, health: W.street.healthMax, fireRisk: W.street.fireRiskMax });
  });

  it('lists the buildings above the threshold in id order', () => {
    const state = blankGame();
    const a = stampBuilding(state, { x: 2, y: 10, waste: W.street.freePerBuilding + 1 });
    stampBuilding(state, { x: 4, y: 10, waste: W.street.freePerBuilding });
    const c = stampBuilding(state, { x: 6, y: 10, waste: 90 });
    expect(buildingsOverWasteThreshold(state).map((b) => b.id)).toEqual([a.id, c.id]);
  });
});

describe('pollution and nuisance sources (GAME_DESIGN §5.3)', () => {
  it('working waste plants pollute with their SC4 air, stopped ones do not; landfill tiles by their fill', () => {
    // The SC4 air of the waste-to-energy plant (BALANCE §14, §16 P: 250 / 20) and of recycling (4 / 3), P3-08.
    expect(BURNER_POLLUTION).toEqual({ strength: 250, radius: 20 });
    const state = blankGame({ funds: 100_000 });
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const inc = stampPlaceable(state, 'waste_to_energy', 18, HIGHWAY_ROW - 4); // tiles 18..21, 0..3
    const rec = stampPlaceable(state, 'recycling_center', 22, HIGHWAY_ROW - 2); // tiles 22..24, 2..3
    recomputeUtilities(state);
    run(state, { type: 'zoneLandfill', rect: { x: 4, y: 6, w: 3, h: 1 } });
    const t = idx(state.world, 4, 6);
    state.waste.landfill = [
      { tile: t, stored: W.landfill.capacityPerTile, remainder: 0 },
      { tile: t + 1, stored: W.landfill.capacityPerTile / 2, remainder: 0 },
    ];
    expect(wastePollutionSources(state)).toEqual([
      { x: inc.x, y: inc.y, w: 4, h: 4, ...BURNER_POLLUTION, landfill: false },
      { x: rec.x, y: rec.y, w: 3, h: 2, strength: 4, radius: 3, landfill: false },
      { x: 4, y: 6, w: 1, h: 1, strength: W.landfill.pollution.strengthFull, radius: W.landfill.pollution.radius, landfill: true },
      { x: 5, y: 6, w: 1, h: 1, strength: W.landfill.pollution.strengthFull / 2, radius: W.landfill.pollution.radius, landfill: true },
    ]);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
    expect(wastePollutionSources(state)).toHaveLength(2); // landfills pollute by fill whatever the funding

    // Nuisance: every landfill tile, empty or not; it goes with the zone.
    expect(landfillNuisance(state)).toEqual({ tiles: [t, t + 1, t + 2], radius: W.landfill.desirability.radius, penalty: W.landfill.desirability.penalty });
    run(state, { type: 'dezone', rect: { x: 6, y: 6, w: 1, h: 1 } });
    expect(landfillNuisance(state).tiles).toEqual([t, t + 1]);
  });
});

describe('waste store helpers', () => {
  it('street piles stay sorted and merge per tile; lookups by binary search', () => {
    const store = emptyWasteStore();
    addStreetWaste(store, 40, 3);
    addStreetWaste(store, 7, 2);
    addStreetWaste(store, 90, 1);
    addStreetWaste(store, 40, 4);
    addStreetWaste(store, 12, 0);
    expect(store.street).toEqual([
      { tile: 7, amount: 2 },
      { tile: 40, amount: 7 },
      { tile: 90, amount: 1 },
    ]);
    expect([7, 12, 40, 90, 91].map((tile) => streetWasteAt(store, tile))).toEqual([2, 0, 7, 1, 0]);
    store.landfill = [
      { tile: 3, stored: 5, remainder: 0 },
      { tile: 9, stored: 6, remainder: 10 },
    ];
    expect(landfillCellAt(store, 9)).toEqual({ tile: 9, stored: 6, remainder: 10 });
    expect(landfillCellAt(store, 4)).toBeUndefined();
  });
});
