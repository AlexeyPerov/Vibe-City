import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { kindsOfRole, PLACEABLE_KINDS, placeableSpec } from '../config/civic.ts';
import { nextInt, seedRng } from '../rng.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { validateCommand } from '../rules/validate.ts';
import { blankGame, HIGHWAY_ROW, run, stampPlaceable, shoreFor } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { CIVIC_KINDS, DEPARTMENTS, RoadType, UTILITY_KINDS, type TileIndex } from '../types.ts';
import { createWorld, idx } from '../world/world.ts';
import { unconnectedRoadNear } from './blockers.ts';
import { effectiveCapacity, operatingExpenses, upkeepAtFunding } from './finance.ts';
import { canSpawn } from './growth-rules.ts';
import { facilityStatus, servicePlaces } from './services.ts';
import {
  countNearUnconnectedRoad,
  landfillOutlook,
  landfillTerms,
  offNetworkTiles,
  placeableTerms,
  placementGaps,
  placementOutlook,
  reachRect,
  zoneOutlook,
} from './placement.ts';
import { recomputeUtilities } from './utilities.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

const NEAR = HIGHWAY_ROW + 1; // a footprint right below the highway has road access

/** A blank city with a power plant (tiles 0..3 below the highway) and a water pump working by the highway. */
function poweredCity(): GameState {
  const state = blankGame({ funds: 1_000_000 });
  expect(run(state, { type: 'placeBuilding', kind: 'coal_plant', x: 0, y: NEAR }).result.ok).toBe(true);
  expect(run(state, { type: 'placeBuilding', kind: 'water_pump', x: placeableSpec('coal_plant').w, y: NEAR }).result.ok).toBe(true);
  // P4-01: a short line east of the pump, so power reaches the spots at x = 10 (4 tiles from its end).
  expect(run(state, { type: 'buildPowerLine', path: [5, 6].map((x) => ({ x, y: NEAR })) }).result.ok).toBe(true);
  recomputeUtilities(state);
  expect(state.stats.powerSupply).toBeGreaterThan(0);
  expect(state.stats.waterSupply).toBeGreaterThan(0);
  return state;
}

describe('placeableTerms', () => {
  it('upkeep and capacity at the department funding by the shared finance functions; utilities too since proto-4', () => {
    const state = blankGame();
    for (const level of [0, 35, 50, 100]) {
      for (const d of DEPARTMENTS) applyDepartmentFunding(state, d, level);
      for (const kind of CIVIC_KINDS) {
        const spec = placeableSpec(kind);
        if (spec.service === 'police' || spec.service === 'fire') {
          // A field, no places (P3-05, P3-06): strength and radius at the funding (AP-17, linear below 100 %).
          expect(placeableTerms(kind, state.economy.funding)).toMatchObject({
            kind,
            upkeep: upkeepAtFunding(spec.upkeep, level),
            funding: level,
            capacity: Math.round((spec.strength * level) / 100),
            nominal: spec.strength,
            radius: Math.round((spec.radius * level) / 10) / 10,
          });
          continue;
        }
        if (spec.service) {
          // Places and radius (P3-07): places by the staff curve, radius by the bus or ambulance one (linear below 100 %).
          expect(placeableTerms(kind, state.economy.funding)).toMatchObject({
            kind,
            upkeep: upkeepAtFunding(spec.upkeep, level),
            funding: level,
            capacity: servicePlaces(kind, level),
            nominal: spec.places,
            radius: Math.round((spec.radius * level) / 10) / 10,
          });
          continue;
        }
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
      for (const kind of UTILITY_KINDS) {
        const spec = placeableSpec(kind);
        // Proto-4 (P4-00): power plants and water buildings are in the power and water departments and start at their
        // level — a plant's own funding too (P4-D13); the output follows the `output` curve (AP-17, AP-37: linear below 100 %).
        expect(placeableTerms(kind, state.economy.funding), kind).toMatchObject({
          upkeep: upkeepAtFunding(spec.upkeep, level),
          funding: level,
          capacity: spec.output ? Math.floor((spec.output.amount * level) / 100) : effectiveCapacity(spec.capacity, level),
          nominal: spec.capacity,
        });
      }
    }
  });

  it('the upkeep a preview shows is what the month close books more after placing, at any funding', () => {
    for (const level of [0, 35, 100]) {
      for (const kind of PLACEABLE_KINDS) {
        const state = blankGame({ funds: 1_000_000 });
        for (const d of DEPARTMENTS) applyDepartmentFunding(state, d, level);
        shoreFor(state, kind, 10, NEAR);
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
  it('on a blank map: recycling lacks power, far away a road too; services nothing; parks and the burner only need a road', () => {
    const state = blankGame();
    // P3-09: recycling needs a road and power; the waste-to-energy plant, a power plant, only a road.
    expect(placementGaps(state, 'recycling_center', 10, NEAR)).toEqual(['no_power']);
    expect(placementGaps(state, 'recycling_center', 10, 20)).toEqual(['no_road', 'no_power']);
    expect(placementGaps(state, 'waste_to_energy', 10, NEAR)).toEqual([]);
    expect(placementGaps(state, 'waste_to_energy', 10, 20)).toEqual(['no_road']);
    // Police, fire, schools and health work without a road, power and water (P3-05–P3-07): only 0 % funding
    // stops them (fire without a road works at 0.8, `fireGain`).
    for (const kind of ['police_station', 'fire_station', 'primary_school', 'medical_center'] as const) expect(placementGaps(state, kind, 10, 20), kind).toEqual([]);
    applyDepartmentFunding(state, 'police', 0);
    expect(placementGaps(state, 'police_post', 10, 20)).toEqual(['unfunded']);
    expect(placementGaps(state, 'park', 10, NEAR)).toEqual([]);
    expect(placementGaps(state, 'plaza', 10, 20)).toEqual(['no_road']);
    expect(placementGaps(state, 'coal_plant', 10, NEAR)).toEqual([]);
    expect(placementGaps(state, 'water_pump', 10, NEAR)).toEqual(['no_power']);
  });

  it('nothing missing next to a powered road; 0% funding is a gap of its own', () => {
    const state = poweredCity();
    for (const kind of CIVIC_KINDS) expect(placementGaps(state, kind, 10, NEAR), kind).toEqual([]);
    applyDepartmentFunding(state, 'health', 0);
    expect(placementGaps(state, 'clinic', 10, NEAR)).toEqual(['unfunded']);
    expect(placementGaps(state, 'primary_school', 10, NEAR)).toEqual([]);
  });

  it('agrees with facilityStatus once the building stands finished', () => {
    for (const [x, y] of [[10, NEAR], [10, 20]] as const) {
      for (const city of [blankGame({ funds: 1_000_000 }), poweredCity()]) {
        const gaps = placementGaps(city, 'primary_school', x, y);
        expect(run(city, { type: 'placeBuilding', kind: 'primary_school', x, y }).result.ok).toBe(true);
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
    // P4-01: the spare of the grid it would join.
    const grid = state.stats.powerGrids[0]!;
    grid.demand = grid.supply - placeableSpec('recycling_center').powerUse + 1;
    expect(placementGaps(state, 'recycling_center', 10, NEAR)).toEqual(['no_power']);
    expect(placementGaps(state, 'clinic', 10, NEAR)).toEqual([]);
  });

  it('placementOutlook bundles the terms, the footprint, the reach and the gaps', () => {
    const state = blankGame();
    const o = placementOutlook(state, 'police_station', 10, NEAR);
    expect(o.footprint).toEqual({ x: 10, y: NEAR, w: 3, h: 2 });
    expect(o.reach).toEqual(reachRect('police_station', 10, NEAR, 32, 32));
    expect(o.gaps).toEqual(placementGaps(state, 'police_station', 10, NEAR));
    expect(o.cost).toBe(validateCommand(state, { type: 'placeBuilding', kind: 'police_station', x: 10, y: NEAR }).cost);
  });
});

describe('reachRect', () => {
  it('grows the footprint by the reach, clipped to the map; none without a reach', () => {
    // Schools and health (P3-07): the square around the circle of the catalog radius from the centre — a clinic
    // at (30, 30) has its centre at (31, 31): tile centres 7.5..54.5, so tiles 7..54.
    expect(reachRect('clinic', 30, 30, 64, 64)).toEqual({ x: 7, y: 7, w: 48, h: 48 });
    expect(reachRect('medical_center', 30, 30, 64, 64)).toEqual({ x: 0, y: 0, w: 64, h: 64 });
    // Police (P3-05): the tiles whose centres its field may reach — the square around its circle of 24
    // tiles from the centre (31.5, 31) of a 3×2 at (30, 30).
    expect(reachRect('police_station', 30, 30, 64, 64)).toEqual({ x: 7, y: 7, w: 49, h: 48 });
    expect(reachRect('police_headquarters', 0, 0, 32, 32)).toEqual({ x: 0, y: 0, w: 32, h: 32 });
    // A park (P3-08): the tiles its larger effect reaches from the footprint's edge — Res 50 / 15 of the small
    // park: 14 tiles beyond it (the 15th gets 0).
    expect(reachRect('park', 0, 0, 32, 32)).toEqual({ x: 0, y: 0, w: 15, h: 15 });
    expect(reachRect('large_park', 10, 10, 128, 128)).toEqual({ x: 0, y: 0, w: 10 + 3 + 44, h: 10 + 3 + 44 });
    for (const kind of [...UTILITY_KINDS, ...kindsOfRole('waste')]) {
      expect(reachRect(kind, 10, 10, 64, 64), kind).toBeNull();
    }
  });
});

describe('landfillOutlook', () => {
  it('upkeep is the exact change of the waste line; storage, intake and tiles without a road', () => {
    const L = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };
    for (const level of [0, 35, 100]) {
      const state = blankGame({ funds: 100_000 });
      applyDepartmentFunding(state, 'waste', level);
      // A block already zoned, so the rounding of the whole zone matters.
      expect(run(state, { type: 'zoneLandfill', rect: { x: 0, y: NEAR, w: 2, h: 2 } }).result.ok).toBe(true);
      // Six tiles by the highway, four out of road reach.
      const cmd = { type: 'zoneLandfill', rect: { x: 5, y: NEAR, w: 3, h: 2 } } as const;
      const far = { type: 'zoneLandfill', rect: { x: 5, y: 20, w: 2, h: 2 } } as const;
      const tiles = [...validateCommand(state, cmd).affected, ...validateCommand(state, far).affected];
      const o = landfillOutlook(state, tiles);
      expect(o).toMatchObject({ tiles: 10, funding: level, storage: 10 * L.capacityPerTile });
      expect(o.offNetwork).toEqual(validateCommand(state, far).affected);
      expect(o.intake).toBe(6 * effectiveCapacity(L.intakePerTile, level));
      const before = operatingExpenses(state).waste;
      run(state, cmd);
      run(state, far);
      expect(operatingExpenses(state).waste - before).toBe(o.upkeep);
    }
    expect(landfillOutlook(blankGame(), [])).toMatchObject({ tiles: 0, upkeep: 0, storage: 0, intake: 0, offNetwork: [] });
  });

  it('landfillTerms: one tile at the waste funding', () => {
    const state = blankGame();
    applyDepartmentFunding(state, 'waste', 50);
    const L = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };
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
    placementOutlook(state, 'clinic', 12, NEAR);
    landfillOutlook(state, [idx(state.world, 20, 20)]);
    zoneOutlook(state, [idx(state.world, 20, 20), idx(state.world, 5, NEAR)]);
    expect(JSON.stringify({ e: state.economy, s: state.stats, rng: state.rng })).toBe(before);
  });
});

describe('zoneOutlook: new lots beyond road reach (UX review, High 2)', () => {
  const R = BALANCE.roads.accessRadius;
  const zoneTiles = (state: GameState, x: number, y: number, w: number, h: number): TileIndex[] =>
    validateCommand(state, { type: 'zone', zone: 'R', rect: { x, y, w, h } }).affected;
  /** Builds a road down column x from y0 to y1 (every tile of the path). */
  const roadDown = (state: GameState, x: number, y0: number, y1: number): void => {
    const path = Array.from({ length: y1 - y0 + 1 }, (_, k) => ({ x, y: y0 + k }));
    expect(run(state, { type: 'buildRoad', path }).result.ok).toBe(true);
  };

  it('lots farther than the access radius from the highway are off the network, in order; the rest are not', () => {
    const state = blankGame();
    // A column from right below the highway down to two rows past the radius.
    const tiles = zoneTiles(state, 6, NEAR, 1, R + 2);
    const o = zoneOutlook(state, tiles);
    expect(o.tiles).toBe(R + 2);
    expect(o.offNetwork).toEqual([idx(state.world, 6, HIGHWAY_ROW + R + 1), idx(state.world, 6, HIGHWAY_ROW + R + 2)]);
    expect(o.unconnected).toBe(0);
    // No power plant: the lots in reach of the road have no power yet (P3-08), the off-network ones count apart.
    expect(o.unpowered).toBe(R);
    expect(zoneOutlook(state, [])).toEqual({ tiles: 0, offNetwork: [], unconnected: 0, unpowered: 0 });
    // A turbine 2 tiles away: the new lots would join its grid (P4-01). One 14 tiles away would not.
    const far = stampPlaceable(state, 'wind_turbine', 20, NEAR);
    recomputeUtilities(state);
    expect(zoneOutlook(state, tiles).unpowered).toBe(R);
    far.x = 8;
    state.world.building[idx(state.world, 20, NEAR)] = 0;
    state.world.building[idx(state.world, 8, NEAR)] = far.id;
    recomputeUtilities(state);
    expect(zoneOutlook(state, tiles).unpowered).toBe(0);
  });

  it('is the rule growth uses: a lot off the network is exactly one `canSpawn` refuses for road access', () => {
    const state = blankGame({ funds: 100_000 });
    roadDown(state, 15, HIGHWAY_ROW + 1, HIGHWAY_ROW + 6);
    roadDown(state, 25, 20, 24); // not connected
    const tiles = zoneTiles(state, 0, NEAR, 32, 32 - NEAR);
    const off = new Set(zoneOutlook(state, tiles).offNetwork);
    run(state, { type: 'zone', zone: 'R', rect: { x: 0, y: NEAR, w: 32, h: 32 - NEAR } });
    for (const i of tiles) {
      const noRoad = canSpawn(state, i).some((b) => b.code === 'no_road_access');
      expect(off.has(i), `tile ${i}`).toBe(noRoad);
    }
  });

  it('counts the lots with a road in reach that does not reach the highway, as the inspector refines them', () => {
    const state = blankGame({ funds: 100_000 });
    // A road far from the highway, not connected: x 10, y 20..22.
    roadDown(state, 10, 20, 22);
    const tiles = zoneTiles(state, 11, 18, 6, 2); // x 11..16, y 18..19
    const o = zoneOutlook(state, tiles);
    expect(o.offNetwork).toEqual(tiles);
    const near = tiles.filter((i) => unconnectedRoadNear(state.world, { x: i % 32, y: Math.floor(i / 32), w: 1, h: 1 }));
    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThan(tiles.length);
    expect(o.unconnected).toBe(near.length);
    // Connect it: lots within the radius of it have access now, the farther ones have no road at all.
    roadDown(state, 10, HIGHWAY_ROW + 1, 19);
    const far = tiles.filter((i) => (i % 32) - 10 > R);
    expect(far.length).toBeGreaterThan(0);
    expect(zoneOutlook(state, tiles)).toMatchObject({ tiles: tiles.length, offNetwork: far, unconnected: 0 });
  });

  it('countNearUnconnectedRoad equals unconnectedRoadNear tile by tile on random road maps', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rng = seedRng(seed);
      const state = blankGame({ highwayRow: seed % 3 === 0 ? null : HIGHWAY_ROW });
      const { world } = state;
      const n = 30 + nextInt(rng, 120);
      for (let k = 0; k < n; k++) {
        const i = nextInt(rng, world.road.length);
        if (world.road[i] === RoadType.None) world.road[i] = RoadType.Road;
      }
      recomputeRoadNetwork(world);
      // Random rectangles of lots, the corners and edges of the map included.
      for (let r = 0; r < 6; r++) {
        const x = nextInt(rng, 32);
        const y = nextInt(rng, 32);
        const w = 1 + nextInt(rng, 32 - x);
        const h = 1 + nextInt(rng, 32 - y);
        const tiles: TileIndex[] = [];
        for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) tiles.push(idx(world, tx, ty));
        const off = offNetworkTiles(world, tiles);
        const expected = off.filter((i) => unconnectedRoadNear(world, { x: i % 32, y: Math.floor(i / 32), w: 1, h: 1 })).length;
        expect(countNearUnconnectedRoad(world, off), `seed ${seed}, rect ${x},${y} ${w}×${h}`).toBe(expected);
        // Any subset in any order, not only a rectangle.
        const some = off.filter((_, k) => k % 3 === r % 3).reverse();
        const expectedSome = some.filter((i) => unconnectedRoadNear(world, { x: i % 32, y: Math.floor(i / 32), w: 1, h: 1 })).length;
        expect(countNearUnconnectedRoad(world, some)).toBe(expectedSome);
      }
    }
  });

  it('stays cheap on a whole 128×128 drag (the preview recomputes it while dragging)', () => {
    const size = 128;
    // Worst case: nothing reaches the highway (there is none) and a dense grid of roads to mark.
    const world = createWorld(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (x % 4 === 0 || y % 4 === 0) world.road[y * size + x] = RoadType.Road;
    }
    recomputeRoadNetwork(world);
    const tiles = Array.from({ length: size * size }, (_, i) => i);
    const runs = 20;
    let off = offNetworkTiles(world, tiles);
    let near = countNearUnconnectedRoad(world, off); // warm-up
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) {
      off = offNetworkTiles(world, tiles);
      near = countNearUnconnectedRoad(world, off);
    }
    const ms = (performance.now() - t0) / runs;
    console.info(`zone outlook 128×128 under a road grid: ${ms.toFixed(3)} ms`);
    expect(off).toHaveLength(size * size);
    expect(near).toBe(size * size);
    // Soft bound against CI noise (well under a millisecond on the dev machine).
    expect(ms).toBeLessThan(20);
  });
});
