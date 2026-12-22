import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { emptyStats, type CityStats, type GameState } from '../state.ts';
import { DEVELOPER_TYPES, type DeveloperType, type PerType } from '../types.ts';
import {
  CAPPED_TYPES,
  capMax,
  capUsed,
  clinicCapRelief,
  connectionRelief,
  connectionsWithRoads,
  demandCaps,
  freightTrips,
  officeRelief,
  parkCapRelief,
  simNationConnections,
} from './demand-caps.ts';
import { computeDemand, explainDemand } from './economy.ts';

const DC = BALANCE.demandCaps;

/** Stats with the given population by type (the rest 0), jobs of C and I summed from it. */
function statsOf(population: Partial<PerType<number>>): CityStats {
  const stats = emptyStats();
  for (const [t, n] of Object.entries(population)) stats.typePopulation[t as DeveloperType] = n ?? 0;
  const sum = (types: readonly DeveloperType[]): number => types.reduce((a, t) => a + stats.typePopulation[t], 0);
  stats.population = sum(['R1', 'R2', 'R3']);
  stats.jobsC = sum(['Cs1', 'Cs2', 'Cs3', 'Co2', 'Co3']);
  stats.jobsI = sum(['IA', 'ID', 'IM', 'IHT']);
  return stats;
}

/** A road from the tile above the highway straight up to the map's north edge at column `x`. */
function roadToNorthEdge(state: GameState, x: number): void {
  const path = Array.from({ length: HIGHWAY_ROW }, (_, k) => ({ x, y: HIGHWAY_ROW - 1 - k }));
  expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
}

describe('demand caps (GAME_DESIGN proto-5 §6, BALANCE §12)', () => {
  it('nine types start with the SC4 caps; shops have none', () => {
    expect(CAPPED_TYPES.sort()).toEqual(['Co2', 'Co3', 'IA', 'ID', 'IHT', 'IM', 'R1', 'R2', 'R3']);
    const caps = demandCaps(blankGame({ highwayRow: null }), statsOf({}));
    expect(caps.types.R1?.cap).toBe(20000);
    expect(caps.types.R2?.cap).toBe(2000);
    expect(caps.types.R3?.cap).toBe(1000);
    expect(caps.types.Co2?.cap).toBe(3000);
    expect(caps.types.Co3?.cap).toBe(2000);
    expect([caps.types.IA?.cap, caps.types.ID?.cap, caps.types.IM?.cap, caps.types.IHT?.cap]).toEqual([30000, 14000, 7000, 4000]);
    for (const t of ['Cs1', 'Cs2', 'Cs3'] as const) expect(caps.types[t]).toBeNull();
  });

  it('demand at a cap reaches at most 1000 · (1 − population / cap): R2 1 800 of 2 000 → 100', () => {
    expect(capMax(1800, 2000)).toBeCloseTo(100, 9);
    expect(capMax(0, 2000)).toBe(1000);
    expect(capMax(2000, 2000)).toBe(0);
    // Past the cap (a park torn down) demand stays at most 0, not lower.
    expect(capMax(2500, 2000)).toBe(0);
    const caps = demandCaps(blankGame({ highwayRow: null }), statsOf({ R2: 1800 }));
    expect(caps.types.R2?.max).toBeCloseTo(100, 9);
    expect(caps.types.R1?.max).toBe(1000);
  });

  it('the farms cap is filled by the jobs of every C and I type but farms (X26)', () => {
    const stats = statsOf({ IA: 500, ID: 1000, Cs1: 300, Co2: 200, R1: 4000 });
    expect(capUsed(stats, 'IA')).toBe(1500);
    expect(capUsed(stats, 'ID')).toBe(1000);
    expect(capUsed(stats, 'R1')).toBe(4000);
  });

  it('a Small Park Green raises the cap of every R type by 250, by 125 at 50 % parks funding; a clinic by 20', () => {
    const state = blankGame();
    const before = demandCaps(state, statsOf({}));
    stampPlaceable(state, 'park', 10, HIGHWAY_ROW + 1);
    expect(parkCapRelief(state)).toBe(250);
    const after = demandCaps(state, statsOf({}));
    for (const t of ['R1', 'R2', 'R3'] as const) expect(after.types[t]!.cap - before.types[t]!.cap, t).toBe(250);
    for (const t of ['Co2', 'Co3', 'IA', 'ID', 'IM', 'IHT'] as const) expect(after.types[t]!.cap, t).toBe(before.types[t]!.cap);
    state.economy.funding.parks = 50;
    expect(demandCaps(state, statsOf({})).types.R2!.relief.parks).toBe(125);
    state.economy.funding.parks = 100;
    stampPlaceable(state, 'clinic', 12, HIGHWAY_ROW + 1);
    expect(clinicCapRelief(state)).toBe(20);
    expect(demandCaps(state, statsOf({})).types.R3!.cap).toBe(1000 + 250 + 20);
  });

  it('a park under construction or without a road relieves nothing; each kind its own number', () => {
    const state = blankGame();
    stampPlaceable(state, 'plaza', 10, HIGHWAY_ROW + 1, { state: 'construction' });
    stampPlaceable(state, 'large_plaza', 10, 20); // no road within reach
    expect(parkCapRelief(state)).toBe(0);
    stampPlaceable(state, 'large_plaza', 14, HIGHWAY_ROW + 1);
    expect(parkCapRelief(state)).toBe(DC.parkRelief.large_plaza);
  });

  it('two highway ends give offices 158 496; a third road to the edge adds 4 150 (log₂ law past the table)', () => {
    expect(connectionRelief(DC.connections.highway, 2)).toBe(158496);
    expect(connectionRelief(DC.connections.road, 3) - connectionRelief(DC.connections.road, 2)).toBe(4150);
    expect(connectionRelief(DC.connections.road, 7)).toBe(Math.round(10000 * Math.log2(8)));
    const state = blankGame();
    expect(simNationConnections(state.world)).toEqual({ highway: 2, road: 0 });
    const caps = demandCaps(state, statsOf({}));
    expect(caps.types.Co2!.cap).toBe(3000 + 158496);
    expect(caps.types.Co3!.relief.connections).toBe(158496);
    roadToNorthEdge(state, 8);
    roadToNorthEdge(state, 14);
    expect(simNationConnections(state.world)).toEqual({ highway: 2, road: 2 });
    const two = officeRelief(simNationConnections(state.world));
    roadToNorthEdge(state, 20);
    expect(officeRelief(simNationConnections(state.world)) - two).toBe(4150);
  });

  it('tearing the road down gives the old cap back', () => {
    const state = blankGame();
    const before = demandCaps(state, statsOf({})).types.Co2!.cap;
    roadToNorthEdge(state, 8);
    expect(demandCaps(state, statsOf({})).types.Co2!.cap).toBe(before + 10000);
    expect(run(state, { type: 'bulldoze', rect: { x: 8, y: 0, w: 1, h: 1 } }).result.ok).toBe(true);
    expect(simNationConnections(state.world)).toEqual({ highway: 2, road: 0 });
    expect(demandCaps(state, statsOf({})).types.Co2!.cap).toBe(before);
  });

  it('a road to the edge off the network, or one along the border, is no connection', () => {
    const state = blankGame();
    // Not joined to the highway: from row 2 up to the edge.
    expect(run(state, { type: 'buildRoad', path: [{ x: 8, y: 2 }, { x: 8, y: 1 }, { x: 8, y: 0 }] }).result.ok).toBe(true);
    expect(simNationConnections(state.world).road).toBe(0);
    // Along the north border, joined to the highway by a street: no tile leaves the map.
    const along = [...Array.from({ length: HIGHWAY_ROW }, (_, k) => ({ x: 14, y: HIGHWAY_ROW - 1 - k })), { x: 15, y: 0 }, { x: 16, y: 0 }];
    expect(run(state, { type: 'buildRoad', path: along }).result.ok).toBe(true);
    expect(simNationConnections(state.world).road).toBe(0);
  });

  it('the road tool previews the connections of the roads it would build', () => {
    const state = blankGame();
    const { width } = state.world;
    const tiles = Array.from({ length: HIGHWAY_ROW }, (_, k) => (HIGHWAY_ROW - 1 - k) * width + 8);
    expect(connectionsWithRoads(state.world, tiles)).toEqual({ highway: 2, road: 1 });
    // Stopping short of the edge: none.
    expect(connectionsWithRoads(state.world, tiles.slice(0, 2))).toEqual({ highway: 2, road: 0 });
    expect(simNationConnections(state.world)).toEqual({ highway: 2, road: 0 });
  });

  it('freight: +20 to each of ID, IM, IHT per trip, 0.1 trip a job of theirs a month; farms get none (AP-51)', () => {
    const stats = statsOf({ ID: 1000, IM: 500, IHT: 0, IA: 2000 });
    expect(freightTrips(stats, { highway: 2, road: 0 })).toBeCloseTo(150, 9);
    expect(freightTrips(stats, { highway: 0, road: 0 })).toBe(0);
    const caps = demandCaps(blankGame(), stats);
    for (const t of ['ID', 'IM', 'IHT'] as const) expect(caps.types[t]!.relief.freight, t).toBeCloseTo(3000, 9);
    expect(caps.types.IA!.relief.freight).toBe(0);
    expect(caps.types.ID!.cap).toBeCloseTo(14000 + 3000, 9);
  });

  it('everything is derived: the same state gives the same caps, and nothing on the state changes', () => {
    const state = blankGame();
    stampPlaceable(state, 'plaza', 10, HIGHWAY_ROW + 1);
    const json = JSON.stringify(state.economy);
    expect(demandCaps(state, statsOf({ R2: 100 }))).toEqual(demandCaps(state, statsOf({ R2: 100 })));
    expect(JSON.stringify(state.economy)).toBe(json);
  });
});

describe('caps in the demand (P5-04)', () => {
  /** Stats of a city whose jobs want many more R2 homes than it has. */
  function wantingR2(r2: number): CityStats {
    const stats = statsOf({ R2: r2, Co2: 6000, IM: 4000 });
    stats.powerSupply = 1000;
    return stats;
  }

  it('without parks R2 stops at its 2 000 cap (demand ≈ 0); a park lifts it again', () => {
    const state = blankGame();
    const below = computeDemand(state, wantingR2(1000)).types.R2;
    expect(below.clamped).toBeGreaterThan(500);
    expect(below.target).toBeCloseTo(500, 9);
    const at = computeDemand(state, wantingR2(2000)).types.R2;
    expect(at.capMax).toBe(0);
    expect(at.target).toBe(0);
    stampPlaceable(state, 'large_plaza', 10, HIGHWAY_ROW + 1);
    const lifted = computeDemand(state, wantingR2(2000)).types.R2;
    expect(lifted.capMax).toBeCloseTo(1000 * (1 - 2000 / 11000), 9);
    expect(lifted.target).toBeGreaterThan(0);
  });

  it('the demand panel names the cap term, the capped kinds and the fix', () => {
    const state = blankGame();
    const why = explainDemand(state, wantingR2(2000));
    const term = why.zones.R.terms.find((t) => t.key === 'cap');
    expect(term?.value).toBeLessThan(-2);
    expect(why.zones.R.driver).toEqual({ term: 'cap', sign: -1, fix: 'park' });
    const r2 = why.zones.R.types.find((k) => k.type === 'R2')!;
    expect(r2.capped).toBe(true);
    expect(r2.cap?.cap).toBe(2000);
    expect(why.connections).toEqual({ highway: 2, road: 0 });
    const target = why.zones.R.terms.reduce((a, t) => a + t.value, 0);
    expect(target).toBeCloseTo(why.zones.R.target, 9);
  });

  it('every type keeps a cap of at least its target: no target above its cap max', () => {
    const state = blankGame();
    const demand = computeDemand(state, wantingR2(1900));
    for (const t of DEVELOPER_TYPES) expect(demand.types[t].target, t).toBeLessThanOrEqual(demand.types[t].capMax + 1e-9);
  });
});

describe('Tourism Promotion (research 02, X11)', () => {
  it('lifts only shops, and only while their demand is positive', () => {
    const state = blankGame();
    state.tick = BALANCE.time.daysPerMonth;
    const wanting = statsOf({ R1: 2000, R2: 2000, R3: 2000 });
    wanting.residentsByBand = Array.from({ length: 12 }, () => 500);
    wanting.powerSupply = 1000;
    const plain = computeDemand(state, wanting);
    expect(run(state, { type: 'enactOrdinance', id: 'tourism_promotion' }).result.ok).toBe(true);
    const lifted = computeDemand(state, wanting);
    for (const t of DEVELOPER_TYPES) {
      if (t === 'Cs1' || t === 'Cs2' || t === 'Cs3') {
        expect(plain.types[t].balance, t).toBeGreaterThan(0);
        expect(lifted.types[t].ordinances, t).toBeCloseTo(0.0033 * plain.types[t].balance, 9);
      } else expect(lifted.types[t].ordinances, t).toBe(0);
    }
    // Shops overbuilt: negative demand is not lifted.
    const overbuilt = statsOf({ R1: 100, Cs1: 5000, Cs2: 5000, Cs3: 5000 });
    overbuilt.residentsByBand = [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const down = computeDemand(state, overbuilt);
    for (const t of ['Cs1', 'Cs2', 'Cs3'] as const) {
      expect(down.types[t].balance, t).toBeLessThan(0);
      expect(down.types[t].ordinances, t).toBe(0);
    }
  });
});
