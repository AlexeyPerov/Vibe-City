import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, ZoneType, type BuildingStage, type ZoneKey } from '../types.ts';
import { createDirtySet } from '../world/chunks.ts';
import { createWorld, idx } from '../world/world.ts';
import { airAt, airField } from './air.ts';
import { isMonthStart } from './clock.ts';
import { curveTerm } from './desirability-curves.ts';
import { avgDesirability, desirabilityTermsAt, recomputeDesirability, recomputeFields, recomputePollution } from './fields.ts';
import { capacityOf, stageAir, topStage } from './stages.ts';
import { stepTick, SYSTEMS } from './tick.ts';

const { desirability: D, air: A } = BALANCE;
/** The coal plant's SC4 air (4×4): 200 on its footprint, 0 at 16 tiles from its edge (BALANCE §14, §17). */
const COAL = placeableSpec('coal_plant').air!;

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

/** The air term of zone `zone` at signed air `v` (BALANCE §13 ranges, AP-11 curve). */
function airTermOf(zone: ZoneKey, v: number): number {
  const r = D.range[zone].air;
  return curveTerm(v, D.curves.air, r.plus, r.minus);
}

describe('pollution (P3-08: SC4 air from the footprint edge)', () => {
  it('a 4×4 coal plant: 200 on every footprint tile, falling linearly from its edge to 0 at 16 tiles', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 10, 17); // tiles 10..13, 17..20
    recomputePollution(state);
    for (let y = 17; y <= 20; y++) for (let x = 10; x <= 13; x++) expect(at(state, 'pollution', x, y)).toBe(COAL.strength);
    // Next to the edge 1 away, then a step of strength / radius a tile, 0 at the radius.
    for (let d = 1; d <= COAL.radius; d++) {
      expect(airAt(state, 13 + d, 18), `east ${d}`).toBeCloseTo(COAL.strength * (1 - d / COAL.radius));
      expect(airAt(state, 11, 17 - d), `north ${d}`).toBeCloseTo(COAL.strength * (1 - d / COAL.radius));
    }
    expect(airAt(state, 13 + COAL.radius, 18)).toBe(0);
    expect(airAt(state, 11, 17 - COAL.radius)).toBe(0);
    // Diagonally from a corner: Euclidean from the nearest footprint tile.
    expect(airAt(state, 16, 23)).toBeCloseTo(COAL.strength * (1 - Math.hypot(3, 3) / COAL.radius));
    expect(at(state, 'pollution', 14, 18)).toBe(Math.round(COAL.strength * (1 - 1 / COAL.radius)));
  });

  it('a 1×1 factory of every stage: its own strength on the footprint, 0 at its radius; homes and shops emit a little', () => {
    for (const zone of ['R', 'C', 'I'] as const) {
      for (let level = 1; level <= topStage(zone); level++) {
        const state = blankGame({ highwayRow: null });
        stampBuilding(state, { x: 16, y: 16, kind: zone, stage: level as BuildingStage });
        // By stage (P5-02, AP-57: `stageFigures.air`).
        const { strength, radius } = stageAir({ kind: zone, stage: level as BuildingStage, w: 1, h: 1 });
        expect(strength).toBe(BALANCE.stageFigures.air[zone].strength[level - 1]);
        expect(airAt(state, 16, 16), `${zone}${level}`).toBe(strength);
        expect(airAt(state, 16 + radius, 16), `${zone}${level}`).toBe(0);
        expect(airAt(state, 16 + radius - 1, 16), `${zone}${level}`).toBeCloseTo(strength / radius);
      }
    }
  });

  it('only finished sources count; parks clean the air, the waste plant counts only while it burns', () => {
    const state = blankGame({ highwayRow: null });
    stampBuilding(state, { x: 5, y: 5, kind: 'I', stage: 3, state: 'abandoned' });
    stampBuilding(state, { x: 15, y: 15, kind: 'I', stage: 3, w: 2, h: 2, state: 'construction' });
    stampPlaceable(state, 'coal_plant', 20, 20, { state: 'construction' });
    stampPlaceable(state, 'wind_turbine', 25, 5);
    stampPlaceable(state, 'waste_to_energy', 2, 25); // no road: it does not work, so it does not burn
    recomputePollution(state);
    expect(state.world.pollution.every((v) => v === 0)).toBe(true);
    expect(airField(state).every((v) => v === 0)).toBe(true);
    // A finished park cleans its catalog air around it, road or not (the layer shows 0 below clean).
    stampPlaceable(state, 'large_park', 10, 10);
    expect(airAt(state, 11, 11)).toBe(placeableSpec('large_park').air!.strength);
    expect(airAt(state, 13, 11)).toBeCloseTo(-15 * (1 - 1 / 6));
    recomputePollution(state);
    expect(at(state, 'pollution', 11, 11)).toBe(0);
  });

  it('sources add up; the layer keeps 0..255, the field stays signed', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 8, 4); // tiles 8..11
    stampPlaceable(state, 'coal_plant', 12, 4); // tiles 12..15
    recomputePollution(state);
    expect(airAt(state, 11, 5)).toBeCloseTo(200 + 200 * (1 - 1 / 16));
    expect(at(state, 'pollution', 11, 5)).toBe(A.layerMax);
    expect(Math.max(...state.world.pollution)).toBe(A.layerMax);
  });

  it('a park lowers pollution within its radius: the large park takes 15 off its footprint, less to 0 at 6 tiles', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 2, 10); // tiles 2..5
    const before = [10, 12, 14, 16].map((x) => airAt(state, x, 12));
    stampPlaceable(state, 'large_park', 8, 11); // tiles 8..10
    const after = [10, 12, 14, 16].map((x) => airAt(state, x, 12));
    expect(after[0]).toBeCloseTo(before[0]! - 15); // on the footprint
    expect(after[1]).toBeCloseTo(before[1]! - 15 * (1 - 2 / 6));
    expect(after[2]).toBeCloseTo(before[2]! - 15 * (1 - 4 / 6));
    expect(after[3]).toBeCloseTo(before[3]!); // 6 tiles from the edge: nothing
  });

  it('trees: −2 a tree tile within one tile, at most −7 a tile', () => {
    const state = blankGame({ highwayRow: null });
    const tree = (x: number, y: number): void => void (state.world.tree[idx(state.world, x, y)] = 1);
    tree(16, 16);
    expect(airAt(state, 16, 16)).toBe(-2);
    expect(airAt(state, 17, 17)).toBe(-2);
    expect(airAt(state, 18, 16)).toBe(0);
    tree(15, 16);
    tree(17, 16);
    expect(airAt(state, 16, 16)).toBe(-6);
    tree(16, 15);
    tree(16, 17);
    expect(airAt(state, 16, 16)).toBe(A.trees.max);
    expect(A.trees).toEqual({ per: -2, max: -7, radius: 1 });
  });

  it('the air ordinances multiply the polluting sources, not the cleaning ones', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 10, 10);
    stampPlaceable(state, 'park', 30, 30); // beyond the plant's radius
    const coal = airAt(state, 11, 11);
    expect(airAt(state, 30, 30)).toBe(-2);
    state.economy.ordinances = ['clean_air'];
    expect(airAt(state, 11, 11)).toBeCloseTo(coal * 0.9);
    state.economy.ordinances = ['clean_air', 'emission_checks'];
    expect(airAt(state, 11, 11)).toBeCloseTo(coal * 0.81);
    expect(airAt(state, 30, 30)).toBe(-2);
  });

  it('the field is kept and rebuilt only when a source or a tree changes', () => {
    const state = blankGame({ highwayRow: null });
    stampPlaceable(state, 'coal_plant', 10, 10);
    const first = airField(state);
    expect(airField(state)).toBe(first);
    state.world.zone[idx(state.world, 1, 1)] = ZoneType.R; // not a source
    expect(airField(state)).toBe(first);
    stampBuilding(state, { x: 25, y: 25, kind: 'I', stage: 2 });
    const second = airField(state);
    expect(second).not.toBe(first);
    state.world.tree[idx(state.world, 1, 1)] = 1;
    expect(airField(state)).not.toBe(second);
  });
});

describe('desirability (P3-08: SC4 terms)', () => {
  it('a tile far from everything: the base and the clean-air term; tiles without a zone use the R weights', () => {
    const state = blankGame();
    const clean = airTermOf('R', 0);
    expect(clean).toBeCloseTo((50 * 20) / 130);
    expect(scoreAt(state, null, 16, 20)).toBe(Math.round(D.base + clean));
    expect(desirabilityTermsAt(state, 16, 20)).toEqual({
      weights: 'R', base: D.base, air: clean, crime: 0, health: 0, education: 0, garbage: 0, parks: 0, noise: 0,
      customers: 0, logistics: 0, landfill: 0, total: Math.round(D.base + clean),
    });
    for (const zone of ['C', 'I'] as const) {
      zoneAt(state, zone, 16, 20);
      const terms = desirabilityTermsAt(state, 16, 20);
      expect(terms.weights).toBe(zone);
      expect(terms.air).toBeCloseTo(airTermOf(zone, 0));
    }
  });

  it('air: R ±50, C ±15, I ±5 — 0 at the tolerance, the least at `bad`, one slope', () => {
    expect(airTermOf('R', D.curves.air.tolerance)).toBe(0);
    expect(airTermOf('R', D.curves.air.bad)).toBe(-50);
    expect(airTermOf('R', 1000)).toBe(-50);
    expect(airTermOf('C', 1000)).toBe(-15);
    expect(airTermOf('I', 1000)).toBe(-5);
    expect(airTermOf('R', 2 * D.curves.air.tolerance - D.curves.air.bad)).toBe(50);
    expect(airTermOf('R', 85)).toBeCloseTo(-25);
  });

  it('a coal plant near homes takes at least 15 points off them (PLAN §6)', () => {
    const plain = blankGame();
    const coal = blankGame();
    stampPlaceable(coal, 'coal_plant', 4, 14); // tiles 4..7, 14..17
    for (const s of [plain, coal]) for (const x of [10, 14, 18]) zoneAt(s, 'R', x, 15);
    recomputeFields(plain);
    recomputeFields(coal);
    for (const x of [10, 14, 18]) {
      const drop = at(plain, 'desirability', x, 15) - at(coal, 'desirability', x, 15);
      expect(drop, `${x - 7} tiles away`).toBeGreaterThanOrEqual(15);
    }
    // Two coal plants around a lot take everything.
    stampPlaceable(coal, 'coal_plant', 12, 20);
    zoneAt(coal, 'R', 10, 18);
    recomputeFields(coal);
    expect(at(coal, 'desirability', 10, 18)).toBeLessThanOrEqual(D.base - 50 + 1);
  });

  it('a large park nearby lifts homes by at least 10 and never above the cap of 24', () => {
    const plain = blankGame();
    const park = blankGame();
    stampPlaceable(park, 'large_park', 10, HIGHWAY_ROW + 2); // road access: next to the highway
    for (const s of [plain, park]) for (const x of [14, 20, 28]) zoneAt(s, 'R', x, HIGHWAY_ROW + 6);
    recomputeFields(plain);
    recomputeFields(park);
    for (const x of [14, 20, 28]) {
      const lift = at(park, 'desirability', x, HIGHWAY_ROW + 6) - at(plain, 'desirability', x, HIGHWAY_ROW + 6);
      expect(lift, `x ${x}`).toBeGreaterThanOrEqual(10);
      expect(desirabilityTermsAt(park, x, HIGHWAY_ROW + 6).parks).toBeLessThanOrEqual(BALANCE.parks.cap.R);
    }
  });

  it('highway noise costs R 5 only on tiles touching the highway; C and I none', () => {
    const state = blankGame();
    const next = HIGHWAY_ROW + 1;
    expect(desirabilityTermsAt(state, 16, next).noise).toBe(-D.range.R.noise);
    expect(desirabilityTermsAt(state, 16, next + 1).noise).toBe(0);
    zoneAt(state, 'C', 16, next);
    expect(desirabilityTermsAt(state, 16, next).noise).toBe(0);
  });

  it('industry gets the logistics bonus within radius 4 of the highway', () => {
    const state = blankGame();
    zoneAt(state, 'I', 16, HIGHWAY_ROW + 4);
    zoneAt(state, 'I', 16, HIGHWAY_ROW + 5);
    expect(desirabilityTermsAt(state, 16, HIGHWAY_ROW + 4).logistics).toBe(15);
    expect(desirabilityTermsAt(state, 16, HIGHWAY_ROW + 5).logistics).toBe(0);
    zoneAt(state, 'R', 16, HIGHWAY_ROW + 4);
    expect(desirabilityTermsAt(state, 16, HIGHWAY_ROW + 4).logistics).toBe(0);
  });

  it('customers: C gets up to +24 from the residents of active homes within 6 tiles (full at 400)', () => {
    const state = blankGame();
    zoneAt(state, 'C', 16, 20);
    const customers = (): number => desirabilityTermsAt(state, 16, 20).customers;
    const flats = capacityOf({ kind: 'R', stage: 7, w: 1, h: 1 }); // 110 residents (AP-47)
    stampBuilding(state, { x: 22, y: 20, kind: 'R', stage: 7 }); // 6 away
    stampBuilding(state, { x: 23, y: 20, kind: 'R', stage: 7 }); // 7 away
    stampBuilding(state, { x: 16, y: 26, kind: 'R', stage: 7, state: 'abandoned' });
    stampBuilding(state, { x: 15, y: 26, kind: 'R', stage: 7, state: 'construction' });
    expect(customers()).toBeCloseTo((24 * flats) / D.customers.full);
    stampBuilding(state, { x: 9, y: 13, kind: 'R', stage: 8, w: 2, h: 2 }); // (10, 14): 6 away, 1 000 residents
    stampBuilding(state, { x: 9, y: 26, kind: 'R', stage: 8, w: 2, h: 2 });
    expect(customers()).toBe(24);
    zoneAt(state, 'R', 16, 20);
    expect(desirabilityTermsAt(state, 16, 20).customers).toBe(0);
  });

  it('the total is the clamped, rounded sum of its terms', () => {
    const state = blankGame();
    stampPlaceable(state, 'coal_plant', 4, 14);
    stampBuilding(state, { x: 12, y: 14, kind: 'R', stage: 2, education: 90, health: 80 });
    stampPlaceable(state, 'plaza', 14, HIGHWAY_ROW + 2);
    for (const [x, y] of [[13, 14], [10, 15], [20, 9]] as const) {
      zoneAt(state, 'R', x, y);
      const { total, weights, ...terms } = desirabilityTermsAt(state, x, y);
      const sum = Object.values(terms).reduce((a, b) => a + b, 0);
      expect(total).toBe(Math.round(Math.min(D.max, Math.max(0, sum))));
      expect(weights).toBe('R');
      expect(scoreAt(state, 'R', x, y)).toBe(total);
    }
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
      'growth', 'wear', 'utilities', 'services', 'strikes', 'waste', 'social', 'incidents', 'fields', 'economy', 'notifications',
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
    expect(at(state, 'pollution', 11, 9)).toBe(COAL.strength);
    expect(at(state, 'desirability', 15, 9)).toBeLessThan(D.base);
    const overlays = changes.dirty.tiles.overlays;
    expect(overlays.has(idx(state.world, 11, 9))).toBe(true);
    expect(overlays.has(idx(state.world, 9, 11))).toBe(true); // next to the plant, on the road's end
    expect(overlays.has(idx(state.world, 31, 31))).toBe(false); // beyond its radius: nothing changed there
    // A month later nothing has changed: no overlay updates from the fields.
    const again = closeMonth(state).changes.dirty.tiles.overlays;
    expect(again.has(idx(state.world, 11, 9))).toBe(false);
  });

  it('R demand takes the average desirability of R tiles', () => {
    const plain = blankGame();
    const leafy = blankGame();
    for (const s of [plain, leafy]) for (let x = 10; x < 14; x++) zoneAt(s, 'R', x, 20);
    // Trees clean the air of the lots next to them (P3-08): a bonus through the air term.
    for (let x = 8; x < 16; x++) for (const y of [19, 21]) leafy.world.tree[idx(leafy.world, x, y)] = 1;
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
      stampBuilding(state, { x, y, kind: bigKinds[(k / 3) % 3]!, stage: 3, w: 2, h: 2, state: status });
    }
  }
  const kinds = ['R', 'R', 'C', 'I'] as const;
  let n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (world.road[i] !== 0 || world.building[i] !== 0 || (x + y) % 3 === 0) continue;
      stampBuilding(state, {
        x, y, kind: kinds[n % 4]!, stage: ((n % 3) + 1) as 1 | 2 | 3, state: n % 17 === 0 ? 'abandoned' : 'active',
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
      expect(state.world.pollution.some((v) => v === BALANCE.air.layerMax)).toBe(true);
      // Soft bound against CI noise; the budget itself is recorded in the T07 notes.
      expect(best).toBeLessThan(budget * 5);
    });
  }
});
