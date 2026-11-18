import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, ZoneType, type ZoneKey } from '../types.ts';
import { createDirtySet } from '../world/chunks.ts';
import { createWorld, idx } from '../world/world.ts';
import { isMonthStart } from './clock.ts';
import {
  avgDesirability,
  desirabilityTermsAt,
  pollutionSourceOf,
  recomputeDesirability,
  recomputeFields,
  recomputePollution,
} from './fields.ts';
import { stepTick, SYSTEMS } from './tick.ts';

const { pollution: P, desirability: D } = BALANCE;
/** The coal plant's source (4×4; the proto-3 bridge keeps the proto-2 plant's 90 / 8). */
const COAL = placeableSpec('coal_plant').pollution!;

function at(state: GameState, layer: 'pollution' | 'desirability', x: number, y: number): number {
  return state.world[layer][idx(state.world, x, y)] ?? -1;
}

function zoneAt(state: GameState, zone: ZoneKey, x: number, y: number): void {
  state.world.zone[idx(state.world, x, y)] = ZoneType[zone];
}

/** Desirability of a tile zoned `zone` (or unzoned for `null`) after a full recompute. */
function scoreAt(state: GameState, zone: ZoneKey | null, x: number, y: number): number {
  if (zone) zoneAt(state, zone, x, y);
  recomputeFields(state);
  return at(state, 'desirability', x, y);
}

describe('pollution', () => {
  it('a source on an empty map: strength at its centre, 0 at the radius, falling monotonically', () => {
    const state = blankGame({ highwayRow: null });
    stampBuilding(state, { x: 16, y: 16, kind: 'I', level: 3 });
    recomputePollution(state);
    const strength = P.industrial.strength[3];
    const radius = P.industrial.radius[3];
    expect(at(state, 'pollution', 16, 16)).toBe(strength);
    expect(at(state, 'pollution', 16 + radius, 16)).toBe(0);
    expect(at(state, 'pollution', 16, 16 - radius)).toBe(0);
    expect(at(state, 'pollution', 19, 16)).toBe(Math.round(strength * (1 - 3 / radius)));
    expect(at(state, 'pollution', 20, 20)).toBe(Math.round(strength * (1 - Math.hypot(4, 4) / radius)));
    const row = Array.from({ length: radius + 1 }, (_, d) => at(state, 'pollution', 16 + d, 16));
    for (let d = 1; d <= radius; d++) expect(row[d]).toBeLessThan(row[d - 1]!);
    // Nothing at or beyond the radius anywhere.
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) if (Math.hypot(x - 16, y - 16) >= radius) expect(at(state, 'pollution', x, y)).toBe(0);
    }
  });

  it('a 4×4 source is centred on its footprint (coal plant)', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 10, 10); // tiles 10..13: the centre is the corner of (12, 12)
    recomputePollution(state);
    const { strength, radius } = COAL;
    const inside = Math.round(strength * (1 - Math.SQRT1_2 / radius));
    for (const [x, y] of [[11, 11], [12, 11], [11, 12], [12, 12]] as const) expect(at(state, 'pollution', x, y)).toBe(inside);
    // The corners of the footprint are 1.5√2 from the centre, all four alike.
    const corner = Math.round(strength * (1 - (1.5 * Math.SQRT2) / radius));
    for (const [x, y] of [[10, 10], [13, 10], [10, 13], [13, 13]] as const) expect(at(state, 'pollution', x, y)).toBe(corner);
    // Symmetric around (12, 12); tile centres radius − 0.5 away are reached, radius + 0.5 away are not.
    expect(at(state, 'pollution', 12 - radius, 11)).toBe(at(state, 'pollution', 11 + radius, 12));
    expect(at(state, 'pollution', 12 - radius, 11)).toBeGreaterThan(0);
    expect([
      at(state, 'pollution', 11 - radius, 11),
      at(state, 'pollution', 12 + radius, 12),
      at(state, 'pollution', 11, 12 + radius),
    ]).toEqual([0, 0, 0]);
  });

  it('every stage uses its own strength and radius; only active industry and power plants pollute', () => {
    const base = { kind: 'I', level: 1, w: 1, h: 1, state: 'active' } as const;
    expect(pollutionSourceOf(base)).toEqual({ strength: 12, radius: 6 });
    expect(pollutionSourceOf({ ...base, level: 2 })).toEqual({ strength: 22, radius: 6 });
    expect(pollutionSourceOf({ ...base, level: 3, w: 2, h: 2 })).toEqual({ strength: 110, radius: 7 });
    for (const kind of ['coal_plant', 'gas_plant', 'oil_plant'] as const) {
      expect(pollutionSourceOf({ ...base, kind, w: 4, h: 4 }), kind).toEqual(placeableSpec(kind).pollution);
      expect(placeableSpec(kind).pollution, kind).not.toBeNull();
    }
    expect(pollutionSourceOf({ ...base, kind: 'coal_plant', w: 4, h: 4, state: 'construction' })).toBeNull();
    for (const off of [
      { ...base, state: 'abandoned' },
      { ...base, state: 'construction' },
      { ...base, kind: 'R' },
      { ...base, kind: 'C', level: 3 },
      { ...base, kind: 'water_pump' },
      { ...base, kind: 'wind_turbine', w: 2 }, // a power plant without air pollution
      { ...base, kind: 'waste_to_energy', w: 4, h: 4 }, // pollutes through the waste sources (waste-effects.ts)
    ] as const) {
      expect(pollutionSourceOf(off)).toBeNull();
    }

    const state = blankGame({ highwayRow: null });
    stampBuilding(state, { x: 5, y: 5, kind: 'I', level: 3, state: 'abandoned' });
    stampBuilding(state, { x: 15, y: 15, kind: 'I', level: 3, w: 2, h: 2, state: 'construction' });
    stampBuilding(state, { x: 25, y: 25, kind: 'water_pump' });
    recomputePollution(state);
    expect(state.world.pollution.every((v) => v === 0)).toBe(true);
  });

  it('sources add up, and the sum is capped at 100', () => {
    const state = blankGame({ highwayRow: null });
    stampBuilding(state, { x: 8, y: 16, kind: 'I', level: 3 });
    stampBuilding(state, { x: 14, y: 16, kind: 'I', level: 3 });
    stampPlaceable(state, 'coal_plant', 8, 4); // tiles 8..11
    stampPlaceable(state, 'coal_plant', 12, 4); // tiles 12..15
    recomputePollution(state);
    expect(at(state, 'pollution', 11, 16)).toBe(32); // 16 + 16, both 3 tiles away
    expect(at(state, 'pollution', 11, 4)).toBe(P.max);
    expect(at(state, 'pollution', 12, 5)).toBe(P.max);
    expect(Math.max(...state.world.pollution)).toBe(P.max);
  });
});

describe('desirability', () => {
  it('a tile far from everything has the base value; tiles without a zone use the R weights', () => {
    const state = blankGame();
    expect(scoreAt(state, null, 16, 20)).toBe(D.base);
    const terms = desirabilityTermsAt(state, 16, 20);
    expect(terms).toEqual({
      weights: 'R', base: D.base, road: 0, trees: 0, pollution: 0, shops: 0, customers: 0, highwayNoise: 0,
      logistics: 0, abandoned: 0, parks: 0, health: 0, education: 0, crime: 0, fireRisk: 0, waste: 0, socialCap: 0,
      landfill: 0, total: D.base,
    });
    zoneAt(state, 'I', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).weights).toBe('I');
  });

  it('a road on one of the four neighbours: +5 R, +8 C, +5 I; diagonals do not count', () => {
    const state = blankGame();
    state.world.road[idx(state.world, 16, 20)] = RoadType.Road;
    recomputeRoadNetwork(state.world);
    zoneAt(state, 'R', 15, 20);
    zoneAt(state, 'C', 17, 20);
    zoneAt(state, 'I', 16, 21);
    zoneAt(state, 'R', 15, 21);
    recomputeFields(state);
    expect(at(state, 'desirability', 15, 20)).toBe(D.base + D.weights.R.roadAdjacent);
    expect(at(state, 'desirability', 17, 20)).toBe(D.base + D.weights.C.roadAdjacent);
    expect(at(state, 'desirability', 16, 21)).toBe(D.base + D.weights.I.roadAdjacent);
    expect(at(state, 'desirability', 15, 21)).toBe(D.base);
  });

  it('R next to a stage-3 factory is less desirable than the same tile far away', () => {
    const state = blankGame();
    stampBuilding(state, { x: 8, y: 20, kind: 'I', level: 3 });
    zoneAt(state, 'R', 10, 20);
    zoneAt(state, 'R', 24, 20);
    recomputeFields(state);
    const pollution = at(state, 'pollution', 10, 20);
    expect(pollution).toBe(Math.round(32 * (1 - 2 / 6)));
    expect(at(state, 'desirability', 10, 20)).toBe(Math.round(D.base + D.weights.R.pollutionPer * pollution));
    expect(at(state, 'desirability', 10, 20)).toBeLessThan(at(state, 'desirability', 24, 20));
    // C minds pollution half as much, industry not at all.
    zoneAt(state, 'C', 10, 20);
    expect(scoreAt(state, 'C', 10, 20)).toBe(Math.round(D.base + D.weights.C.pollutionPer * pollution));
    expect(scoreAt(state, 'I', 10, 20)).toBe(D.base);
  });

  it('heavy pollution clamps desirability at 0', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 7, 10); // tiles 7..10
    stampPlaceable(state, 'coal_plant', 12, 10); // tiles 12..15
    zoneAt(state, 'R', 11, 11);
    recomputeFields(state);
    expect(at(state, 'pollution', 11, 11)).toBe(P.max);
    expect(at(state, 'desirability', 11, 11)).toBe(0);
  });

  it('trees within radius 2: +2 each for R, +1 for C, none for I, never more than +10', () => {
    const state = blankGame();
    const tree = (x: number, y: number): void => void (state.world.tree[idx(state.world, x, y)] = 1);
    tree(14, 18); // corner of the 5×5 window around (16, 20)
    tree(16, 20); // the tile itself
    tree(18, 21);
    tree(19, 20); // 3 away: outside
    expect(desirabilityTermsAt(state, 16, 20).trees).toBe(3 * D.weights.R.treePer);
    zoneAt(state, 'C', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).trees).toBe(3 * D.weights.C.treePer);
    zoneAt(state, 'I', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).trees).toBe(0);

    for (let y = 18; y <= 22; y++) for (let x = 14; x <= 18; x++) tree(x, y); // 25 trees
    expect(scoreAt(state, 'R', 16, 20)).toBe(D.base + 10);
    expect(scoreAt(state, 'C', 16, 20)).toBe(D.base + 10);
  });

  it('highway noise costs R 10 only on tiles touching the highway', () => {
    const state = blankGame();
    const next = HIGHWAY_ROW + 1;
    const terms = desirabilityTermsAt(state, 16, next);
    expect(terms).toMatchObject({ highwayNoise: D.weights.R.highwayNoise, road: D.weights.R.roadAdjacent });
    expect(scoreAt(state, 'R', 16, next)).toBe(D.base - 10 + D.weights.R.roadAdjacent);
    expect(desirabilityTermsAt(state, 16, next + 1).highwayNoise).toBe(0);
    expect(scoreAt(state, 'R', 16, next + 1)).toBe(D.base);
    expect(scoreAt(state, 'C', 17, next)).toBe(D.base + D.weights.C.roadAdjacent);
  });

  it('industry gets the logistics bonus within radius 4 of the highway', () => {
    const state = blankGame();
    expect(scoreAt(state, 'I', 16, HIGHWAY_ROW + 4)).toBe(D.base + 10);
    expect(scoreAt(state, 'I', 16, HIGHWAY_ROW + 5)).toBe(D.base);
    expect(scoreAt(state, 'I', 16, HIGHWAY_ROW + 1)).toBe(D.base + 10 + D.weights.I.roadAdjacent);
    expect(scoreAt(state, 'R', 20, HIGHWAY_ROW + 4)).toBe(D.base);
    expect(scoreAt(state, 'C', 21, HIGHWAY_ROW + 4)).toBe(D.base);
  });

  it('shops: R gets +2 per active C building within radius 5, at most +8; a 2×2 counts once', () => {
    const state = blankGame();
    zoneAt(state, 'R', 16, 20);
    const shops = (): number => desirabilityTermsAt(state, 16, 20).shops;
    stampBuilding(state, { x: 21, y: 20, kind: 'C' }); // 5 away
    stampBuilding(state, { x: 22, y: 20, kind: 'C', level: 3 }); // 6 away
    stampBuilding(state, { x: 16, y: 25, kind: 'C', state: 'construction' });
    stampBuilding(state, { x: 15, y: 25, kind: 'C', state: 'abandoned' });
    stampBuilding(state, { x: 17, y: 20, kind: 'R' });
    expect(shops()).toBe(D.weights.R.shopPer);
    // 2×2 buildings: in range when any footprint tile is, on either side.
    stampBuilding(state, { x: 9, y: 13, kind: 'C', level: 3, w: 2, h: 2 }); // nearest tile (10, 14): 6 away
    expect(shops()).toBe(D.weights.R.shopPer);
    stampBuilding(state, { x: 10, y: 15, kind: 'C', level: 3, w: 2, h: 2 }); // (11, 16): 5 away
    expect(shops()).toBe(2 * D.weights.R.shopPer);
    stampBuilding(state, { x: 21, y: 21, kind: 'C', level: 3, w: 2, h: 2 }); // (21, 21): 5 away
    expect(shops()).toBe(3 * D.weights.R.shopPer);
    for (const x of [12, 13, 14]) stampBuilding(state, { x, y: 22, kind: 'C' });
    expect(shops()).toBe(D.weights.R.shopMax);
    zoneAt(state, 'C', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).shops).toBe(0);
  });

  it('customers: C gets +1 per 20 residents of active R buildings within radius 6, at most +10', () => {
    const state = blankGame();
    zoneAt(state, 'C', 16, 20);
    const customers = (): number => desirabilityTermsAt(state, 16, 20).customers;
    stampBuilding(state, { x: 22, y: 20, kind: 'R', level: 3 }); // 45 residents, 6 away
    stampBuilding(state, { x: 23, y: 20, kind: 'R', level: 3 }); // 7 away
    stampBuilding(state, { x: 16, y: 26, kind: 'R', level: 3, state: 'abandoned' });
    stampBuilding(state, { x: 15, y: 26, kind: 'R', level: 3, state: 'construction' });
    expect(customers()).toBe(45 / D.residentsPerCustomerPoint);
    expect(scoreAt(state, 'C', 16, 20)).toBe(Math.round(D.base + 45 / 20));
    stampBuilding(state, { x: 9, y: 13, kind: 'R', level: 3, w: 2, h: 2 }); // (10, 14): 6 away, 220 residents
    expect(customers()).toBe(D.weights.C.customerMax);
    zoneAt(state, 'R', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).customers).toBe(0);
  });

  it('abandoned buildings within radius 2 lower their neighbours: −5 R and C, −3 I, at most −15', () => {
    const state = blankGame();
    zoneAt(state, 'R', 16, 20);
    const before = scoreAt(state, 'R', 16, 20);
    const house = stampBuilding(state, { x: 18, y: 20, kind: 'R', level: 2 });
    expect(scoreAt(state, 'R', 16, 20)).toBe(before);
    house.state = 'abandoned';
    expect(scoreAt(state, 'R', 16, 20)).toBe(before - 5);
    stampBuilding(state, { x: 19, y: 20, kind: 'R', state: 'abandoned' }); // 3 away
    expect(scoreAt(state, 'R', 16, 20)).toBe(before - 5);
    expect(desirabilityTermsAt(state, 16, 20).abandoned).toBe(D.weights.R.abandonedPer);
    zoneAt(state, 'I', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).abandoned).toBe(D.weights.I.abandonedPer);
    stampBuilding(state, { x: 13, y: 17, kind: 'C', level: 3, w: 2, h: 2, state: 'abandoned' }); // (14, 18): 2 away
    for (const x of [15, 16, 17]) stampBuilding(state, { x, y: 22, kind: 'I', state: 'abandoned' });
    expect(desirabilityTermsAt(state, 16, 20).abandoned).toBe(-15);
    zoneAt(state, 'R', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).abandoned).toBe(D.weights.R.abandonedMax);
  });
});

describe('desirability: parks term (P2-02)', () => {
  /** A finished park or plaza with road access (next to the highway), stamped directly. */
  function parkAt(state: GameState, kind: 'park' | 'plaza', x: number, y: number): void {
    const size = kind === 'park' ? 1 : 2;
    stampBuilding(state, { kind, x, y, w: size, h: size });
  }

  it('R gets the full effect, C its share, industry none; the term is part of the total', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    parkAt(state, 'park', 10, y);
    const expected = { R: 6, C: 6 * BALANCE.parks.zoneShare.C, I: 0 } as const;
    for (const zone of ['R', 'C', 'I'] as const) {
      zoneAt(state, zone, 12, y);
      const terms = desirabilityTermsAt(state, 12, y);
      expect(terms.parks, zone).toBe(expected[zone]);
      const { total, weights, parks, ...rest } = terms;
      const sum = Object.values(rest).reduce((a, b) => a + b, 0) + parks;
      expect(total, zone).toBe(Math.round(Math.min(D.max, Math.max(0, sum))));
      expect(weights).toBe(zone);
      expect(scoreAt(state, zone, 12, y), zone).toBe(total);
    }
    // Unzoned land shows the R value, like every other term.
    state.world.zone[idx(state.world, 12, y)] = ZoneType.None;
    expect(desirabilityTermsAt(state, 12, y).parks).toBe(6);
  });

  it('a park without road access adds nothing; the cap holds over a crowd of parks', () => {
    const state = blankGame();
    parkAt(state, 'plaza', 10, 20); // 16 rows from the highway
    recomputeFields(state);
    expect(desirabilityTermsAt(state, 12, 20).parks).toBe(0);
    for (let x = 2; x < 30; x += 2) parkAt(state, 'park', x, HIGHWAY_ROW + 1);
    parkAt(state, 'plaza', 14, HIGHWAY_ROW + 2);
    recomputeFields(state);
    let top = 0;
    for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) top = Math.max(top, desirabilityTermsAt(state, x, y).parks);
    expect(top).toBe(BALANCE.parks.cap);
  });
});

describe('avgDesirability', () => {
  it('averages the tiles of a zone, built or not; the neutral base without such tiles', () => {
    const state = blankGame();
    expect(avgDesirability(state, 'R')).toBe(D.base);
    const { world } = state;
    zoneAt(state, 'R', 10, 10);
    zoneAt(state, 'R', 11, 10);
    zoneAt(state, 'C', 12, 10);
    world.desirability[idx(world, 10, 10)] = 40;
    world.desirability[idx(world, 11, 10)] = 61;
    world.desirability[idx(world, 12, 10)] = 99;
    expect(avgDesirability(state, 'R')).toBe(50.5);
    expect(avgDesirability(state, 'C')).toBe(99);
    expect(avgDesirability(state, 'I')).toBe(D.base);
  });
});

/** Runs the real systems until the current month is closed; returns the changes of the closing tick. */
function closeMonth(state: GameState): ReturnType<typeof stepTick> {
  let last = stepTick(state);
  while (!isMonthStart(state.tick)) last = stepTick(state);
  return last;
}

describe('fields system', () => {
  it('runs monthly after the fire of the close and before economy (ARCHITECTURE proto-2 §4)', () => {
    expect(SYSTEMS.map((s) => s.name)).toEqual([
      'growth', 'utilities', 'services', 'strikes', 'waste', 'social', 'incidents', 'fields', 'economy', 'notifications',
    ]);
  });

  it('a new game starts with both fields computed', () => {
    const state = createNewGame({ seed: 42, size: 64 });
    const desirability = state.world.desirability.slice();
    expect(desirability.some((v) => v !== 0)).toBe(true);
    recomputeDesirability(state);
    expect(state.world.desirability).toEqual(desirability);
  });

  it('a new power plant pollutes once the month ends; only changed tiles go to overlays', () => {
    const state = blankGame();
    const path = Array.from({ length: 6 }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k }));
    expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
    expect(run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 10, y: 8 }).result.ok).toBe(true); // tiles 10..13, 8..11
    expect(at(state, 'pollution', 11, 9)).toBe(0); // fields are monthly
    const { changes } = closeMonth(state);
    expect(at(state, 'pollution', 11, 9)).toBe(Math.round(COAL.strength * (1 - Math.SQRT1_2 / COAL.radius)));
    expect(at(state, 'desirability', 15, 9)).toBeLessThan(D.base);
    const overlays = changes.dirty.tiles.overlays;
    expect(overlays.has(idx(state.world, 11, 9))).toBe(true);
    expect(overlays.has(idx(state.world, 9, 11))).toBe(true); // below the road's end: +5, polluted
    expect(overlays.has(idx(state.world, 30, 30))).toBe(false); // nothing changed there
    // A month later nothing has changed: no overlay updates from the fields.
    const again = closeMonth(state).changes.dirty.tiles.overlays;
    expect(again.has(idx(state.world, 11, 9))).toBe(false);
  });

  it('R demand takes the average desirability of R tiles', () => {
    const plain = blankGame();
    const leafy = blankGame();
    for (const s of [plain, leafy]) for (let x = 10; x < 14; x++) zoneAt(s, 'R', x, 20);
    for (let x = 8; x < 16; x++) for (const y of [18, 22]) leafy.world.tree[idx(leafy.world, x, y)] = 1;
    closeMonth(plain);
    closeMonth(leafy);
    const gain = avgDesirability(leafy, 'R') - avgDesirability(plain, 'R');
    expect(gain).toBeGreaterThan(0);
    const weight = (1 - BALANCE.demand.smoothing) * BALANCE.demand.desirabilityFactor;
    expect(leafy.economy.demand.R - plain.economy.demand.R).toBeCloseTo(weight * gain);
    expect(leafy.economy.demand.C).toBe(plain.economy.demand.C);
    expect(leafy.economy.demand.I).toBe(plain.economy.demand.I);
  });
});

/** A dense city: highway, road grid every 4 tiles, trees, ~1/3 of the free tiles built (every kind and stage). */
function denseCity(size: number): GameState {
  const state = createNewGame({ seed: 5, size: 128 });
  if (size !== 128) state.world = createWorld(size, size);
  const { world } = state;
  state.buildings = [];
  state.buildingIndex = new Map();
  world.tree.fill(0);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      world.road[i] = y === 40 ? RoadType.Highway : x % 4 === 0 || y % 4 === 0 ? RoadType.Road : 0;
      if (world.road[i] === 0 && (x * 7 + y * 13) % 9 === 0) world.tree[i] = 1;
      if (world.road[i] === 0) world.zone[i] = 1 + ((x >> 2) + (y >> 2)) % 3;
    }
  }
  // Coal plants (4×4) every 8 tiles, on lots carved out of the grid: the roads and zones under them go.
  const plants: [number, number][] = [];
  for (let y = 1; y + 4 <= size; y += 8) for (let x = 1; x + 4 <= size; x += 8) plants.push([x, y]);
  for (const [px, py] of plants) {
    for (let y = py; y < py + 4; y++) for (let x = px; x < px + 4; x++) world.road[y * size + x] = world.zone[y * size + x] = 0;
  }
  recomputeRoadNetwork(world);
  for (const [x, y] of plants) stampPlaceable(state, 'coal_plant', x, y);
  // Merged 2×2 buildings in the corner of every third block (abandoned now and then).
  const bigKinds = ['R', 'C', 'I'] as const;
  for (let y = 1; y + 1 < size; y += 4) {
    for (let x = 1; x + 1 < size; x += 4) {
      const k = (x >> 2) + (y >> 2);
      const free = [0, 1, size, size + 1].every((d) => world.building[y * size + x + d] === 0);
      if (k % 3 !== 0 || !free) continue;
      const status = k % 7 === 0 ? 'abandoned' : 'active';
      stampBuilding(state, { x, y, kind: bigKinds[(k / 3) % 3]!, level: 3, w: 2, h: 2, state: status });
    }
  }
  const kinds = ['R', 'R', 'C', 'I'] as const;
  let n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (world.road[i] !== 0 || world.building[i] !== 0 || (x + y) % 3 === 0) continue;
      stampBuilding(state, {
        x, y, kind: kinds[n % 4]!, level: ((n % 3) + 1) as 1 | 2 | 3, state: n % 17 === 0 ? 'abandoned' : 'active',
      });
      n += 1;
    }
  }
  return state;
}

describe('fields performance', () => {
  for (const [size, budget] of [[128, 5], [256, 20]] as const) {
    it(`recomputes ${size}×${size} within the budget (${budget} ms, soft)`, () => {
      const state = denseCity(size);
      recomputeFields(state); // warm-up
      // Each run timed on its own; the bound checks the fastest one (P2-14, DECISIONS P2-D38). Other
      // processes only ever add time to a run, so under a full machine (load average 30, the other
      // vitest workers) the mean of 20 runs once went past ×5 while the code was unchanged; the
      // fastest run is what the code costs, and a slower algorithm slows every run, that one too.
      const runs = 20;
      const times: number[] = [];
      for (let r = 0; r < runs; r++) {
        const t0 = performance.now();
        recomputeFields(state, createDirtySet());
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const best = times[0]!;
      const median = times[runs >> 1]!;
      console.info(
        `fields recompute ${size}×${size}, ${state.buildings.length} buildings: best ${best.toFixed(3)} ms, ` +
          `median ${median.toFixed(3)} ms (budget ${budget} ms)`,
      );
      expect(state.world.pollution.some((v) => v === P.max)).toBe(true);
      // Soft bound against CI noise; the budget itself is recorded in the T07 notes.
      expect(best).toBeLessThan(budget * 5);
    });
  }
});
