import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { newContext, run, stampBuilding, stampPlant, wire } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, ZoneType, type ZoneDensity } from '../types.ts';
import { densityAt } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { computeStats } from './economy.ts';
import { recomputeFields } from './fields.ts';
import {
  blankGame,
  eventsOf,
  lot,
  monthsUntil,
  notificationKeys,
  pinDemand,
  place,
  roadColumn,
  runDays,
  runMonths,
  setDesirability,
  zoneBuildings,
  zoneRect,
} from './growth-fixtures.ts';
import { canSpawn, canUpgrade, checkRequirements } from './growth-rules.ts';
import { growthDaily, growthSystem } from './growth.ts';
import { consumptionOf, recomputeUtilities, spareCapacity } from './utilities.ts';

const G = BALANCE.growth;
const Z = BALANCE.zoneGrowth;
const B = BALANCE.buildings;
const DAYS = BALANCE.time.daysPerMonth;

describe('spawning', () => {
  it('without road access nothing appears, however long it waits', () => {
    const state = blankGame();
    zoneRect(state, 'R', 2, 12, 10, 6); // 8+ tiles from the highway, no roads
    pinDemand(state, { R: 100 });
    runMonths(state, 24);
    expect(zoneBuildings(state)).toHaveLength(0);
    expect(canSpawn(state, idx(state.world, 2, 12))).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
  });

  it('without power nothing appears either; the monthly hint counts the lots that wait for it (proto-3 §7)', () => {
    const state = blankGame();
    zoneRect(state, 'R', 2, 5, 10, 2); // next to the highway: access, but no plant
    pinDemand(state, { R: 100 });
    const { events } = runMonths(state, 6);
    expect(zoneBuildings(state)).toHaveLength(0);
    expect(canSpawn(state, idx(state.world, 2, 5))).toEqual([{ code: 'no_power' }]);
    expect(notificationKeys(events)).toContain('power_needed');
    place(state, 'coal_plant', 24, 5);
    wire(state); // P4-01: a line from the plant to the zone
    expect(monthsUntil(state, () => zoneBuildings(state).length > 0, 12)).toBeLessThanOrEqual(12);
  });

  it('with access and positive demand a stage-1 site appears, is active after constructionDays, counts in stats', () => {
    const state = blankGame();
    const { world } = state;
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 2, 5, 10, 2); // next to the highway: access
    wire(state); // P4-01: a line from the plant to the zone
    for (let x = 2; x < 12; x++) for (const y of [5, 6]) world.tree[idx(world, x, y)] = 1;
    pinDemand(state, { R: G.spawnMinDemand });
    runMonths(state, 2); // demand at the bound: not even speculative building
    expect(zoneBuildings(state)).toHaveLength(0);

    pinDemand(state, { R: 100 });
    let out = runDays(state, 1);
    for (let d = 0; d < 60 && eventsOf(out.events, 'buildingSpawned').length === 0; d++) out = runDays(state, 1);
    const [spawned] = eventsOf(out.events, 'buildingSpawned');
    const b = state.buildingIndex.get(spawned?.building.id ?? -1);
    if (!b) throw new Error('nothing spawned in 60 days');
    const i = idx(world, b.x, b.y);
    expect(b).toMatchObject({ kind: 'R', level: 1, w: 1, h: 1, state: 'construction', troubleMonths: 0 });
    expect(b.readyAt).toBe(b.bornAt + B.constructionDays);
    expect(b.variant).toBeGreaterThanOrEqual(0);
    expect(b.variant).toBeLessThan(B.variants);
    expect(world.tree[i]).toBe(0);
    expect(out.changes.buildingsAdded).toContain(b.id);
    expect(out.changes.dirty.tiles.buildings.has(i)).toBe(true);
    expect(out.changes.dirty.tiles.decor.has(i)).toBe(true);
    expect(computeStats(state).population).toBe(0); // construction houses nobody

    runDays(state, b.readyAt - state.tick); // up to the day before readyAt
    expect(b.state).toBe('construction');
    const done = runDays(state, 1);
    expect(b.state).toBe('active');
    expect(eventsOf(done.events, 'buildingCompleted').map((e) => e.building.id)).toContain(b.id);
    expect(done.changes.buildingsChanged).toContain(b.id);
    const active = zoneBuildings(state).filter((x) => x.state === 'active').length;
    expect(computeStats(state).population).toBe(active * B.capacity.R[1]);
  });

  it('mildly negative demand: developers still build ahead of it, slowly; stronger demand builds faster (D-43)', () => {
    const built = (demand: number): number => {
      const state = blankGame();
      place(state, 'coal_plant', 24, 5);
      zoneRect(state, 'R', 2, 5, 20, 2); // 40 lots next to the highway
      wire(state);
      pinDemand(state, { R: demand });
      runMonths(state, 6);
      return zoneBuildings(state).length;
    };
    const speculative = built(-10);
    expect(speculative).toBeGreaterThan(0);
    expect(speculative).toBeLessThan(20); // ~4% a month: a trickle, not a boom
    expect(built(G.spawnMinDemand)).toBe(0);
    // ~4 % against ~20 % a month: over six months about 9 against 30 of the 40 lots (one draw sequence: 17 and 32).
    expect(built(60)).toBeGreaterThan(speculative + 10);
  });

  it('announces the first building of each zone once', () => {
    const state = blankGame();
    place(state, 'coal_plant', 28, 5);
    zoneRect(state, 'R', 2, 5, 6, 2);
    zoneRect(state, 'I', 18, 5, 6, 2);
    wire(state);
    pinDemand(state, { R: 100, I: 100 });
    const { events } = runMonths(state, 6);
    const firsts = eventsOf(events, 'notification').filter((e) => e.key === 'first_building');
    expect(firsts.map((e) => e.params.zone).sort()).toEqual(['I', 'R']);
    expect(zoneBuildings(state).length).toBeGreaterThan(4);
  });
});

describe('stages', () => {
  it('no stage 2 without water; with a pump it comes, but not before the minimum age', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + k, 6));
    wire(state);
    pinDemand(state, { R: 100 });
    const { events } = runMonths(state, 12);
    expect(houses.every((h) => h.level === 1 && h.troubleMonths === 0)).toBe(true); // stage 1 needs no water
    expect(canUpgrade(state, houses[0]!)).toEqual([{ code: 'no_water' }]);
    expect(notificationKeys(events)).toContain('water_needed');

    place(state, 'water_pump', 22, 5);
    wire(state);
    for (const h of houses) h.bornAt = state.tick;
    runMonths(state, G.minAgeMonths[2]);
    expect(houses.every((h) => h.level === 1)).toBe(true);
    const months = monthsUntil(state, () => houses.some((h) => h.level === 2), 24);
    expect(months).toBeLessThanOrEqual(24);
    const upgraded = houses.find((h) => h.level === 2)!;
    expect(upgraded.variant).toBeLessThan(B.variants);
    // Power is booked at once and counted in full by the next recompute (stage 2 draws water too since P3-10).
    runMonths(state, 1);
    const draw = (r: 'power' | 'water'): number => state.buildings.reduce((n, b) => n + consumptionOf(b, r), 0);
    expect(state.stats.powerDemand).toBe(draw('power'));
    expect(state.stats.waterDemand).toBe(draw('water'));
    expect(draw('power')).toBeGreaterThanOrEqual(BALANCE.consumption.power.R[2]);
  });

  it('with power and water stage 3 comes', () => {
    const state = blankGame();
    state.tick = 2 * 12 * DAYS; // the houses are old enough
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 12, 5);
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + k, 6, { level: 2 }));
    wire(state);
    setDesirability(state, 70, 2, 6, 6, 1);
    pinDemand(state, { R: 100 });
    expect(monthsUntil(state, () => houses.some((h) => h.level === 3), 24)).toBeLessThanOrEqual(24);
    expect(houses.every((h) => h.state === 'active' && h.level >= 2)).toBe(true);
  });

  it('upgrades in one month reserve capacity, so they never take more than the spare', () => {
    const state = blankGame();
    state.tick = 12 * DAYS;
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    const houses = Array.from({ length: 10 }, (_, k) => lot(state, 2 + k, 6));
    wire(state);
    pinDemand(state, { R: 100 });
    const extra = BALANCE.consumption.power.R[2] - BALANCE.consumption.power.R[1];
    // Room for two upgrades in the houses' grid (P4-01: spare power is the grid's).
    expect(state.stats.powerGrids).toHaveLength(1);
    const grid = state.stats.powerGrids[0]!;
    grid.demand = grid.supply - 2 * extra;
    runMonths(state, 6, [growthSystem]); // no recompute: only the reservations move the numbers
    expect(houses.filter((h) => h.level === 2)).toHaveLength(2);
    expect(spareCapacity(state, 'power', houses[0]!)).toBe(0);
    const waiting = houses.find((h) => h.level === 1)!;
    expect(canUpgrade(state, waiting)).toEqual([{ code: 'power_shortage', value: 0, required: extra }]);
  });
});

describe('density (P2-01, GAME_DESIGN proto-2 §1)', () => {
  /** A powered and watered street by the highway, everything an upgrade needs, desirability 90, demand 100. */
  function servedStreet(): GameState {
    const state = blankGame();
    state.tick = 2 * 12 * DAYS; // houses born at tick 0 are old enough for every stage
    place(state, 'coal_plant', 26, 5);
    place(state, 'water_pump', 24, 5);
    setDesirability(state, 90, 0, 5, 22, 2);
    pinDemand(state, { R: 100 });
    return state;
  }

  /** Zone buildings with their top-left tile in the rect. */
  const within = (state: GameState, x: number, w: number) => zoneBuildings(state).filter((b) => b.x >= x && b.x < x + w);

  it('with everything else in place low stays at stage 1, medium at 2, high grows to 3 and merges', () => {
    const state = servedStreet();
    const block = (x: number, density: ZoneDensity) => {
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) lot(state, x + dx, 5 + dy, { density });
    };
    block(2, 'low');
    block(8, 'medium');
    block(14, 'high');
    wire(state);
    const months = monthsUntil(state, () => within(state, 14, 2).some((b) => b.w === 2), 120);
    expect(months).toBeLessThanOrEqual(120);
    runMonths(state, 24);
    const levels = (x: number) => within(state, x, 2).map((b) => (b.w > 1 ? 'big' : b.level));
    expect(levels(2)).toEqual([1, 1, 1, 1]);
    expect(levels(8)).toEqual([2, 2, 2, 2]);
    expect(levels(14)).toContain('big');
  });

  it('high → low keeps a stage-3 house and a 2×2 as they are; once bulldozed the lots grow only to stage 1', () => {
    const state = servedStreet();
    const big = lot(state, 2, 5, { w: 2, h: 2, level: 3, waste: 12, wasteRemainder: 340 });
    const tall = lot(state, 4, 5, { level: 3, education: 70, health: 64, waste: 3 });
    lot(state, 5, 5, { level: 3 }); // the rest of a square: a merge partner for `tall`
    lot(state, 4, 6, { level: 3 });
    lot(state, 5, 6, { level: 3 });
    wire(state);
    const residents = computeStats(state).population;
    const records = structuredClone([big, tall]);

    const { result } = run(state, { type: 'setZoneDensity', rect: { x: 2, y: 5, w: 3, h: 2 }, density: 'low' });
    expect(result).toMatchObject({ ok: true, cost: 6 * BALANCE.money.zoneCost.low });
    runMonths(state, 36);
    // Same ids, stage, footprint, residents and waste; no merge of the square that now has a low lot.
    expect([state.buildingIndex.get(big.id), state.buildingIndex.get(tall.id)]).toEqual(records);
    expect(computeStats(state).population).toBe(residents);
    expect(within(state, 4, 2).every((b) => b.w === 1 && b.level === 3)).toBe(true);

    expect(run(state, { type: 'bulldoze', rect: { x: 2, y: 5, w: 3, h: 1 } }).result.ok).toBe(true);
    const lots = [idx(state.world, 2, 5), idx(state.world, 3, 5), idx(state.world, 2, 6), idx(state.world, 3, 6), idx(state.world, 4, 5)];
    expect(lots.map((i) => [state.world.zone[i], densityAt(state.world, i)])).toEqual(Array(5).fill([ZoneType.R, 'low']));
    expect(monthsUntil(state, () => lots.every((i) => state.world.building[i] !== 0), 60)).toBeLessThanOrEqual(60);
    runMonths(state, 36);
    const rebuilt = lots.map((i) => state.buildingIndex.get(state.world.building[i]!)!);
    expect(rebuilt.map((b) => [b.w, b.level])).toEqual(Array(5).fill([1, 1]));
  });
});

describe('decline', () => {
  it('losing the plant: troubleMonths grows, after six months without power the stage drops (BALANCE §10)', () => {
    const state = blankGame();
    const plant = place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    const house = lot(state, 3, 6, { level: 2 });
    wire(state);
    pinDemand(state, { R: 100 });
    runMonths(state, 1);
    expect(house).toMatchObject({ level: 2, troubleMonths: 0 });

    run(state, { type: 'bulldoze', rect: { x: plant.x, y: plant.y, w: 1, h: 1 } });
    // The pump needs power too: no water either.
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    for (let m = 1; m < Z.troubleMonths.resource; m++) {
      runMonths(state, 1);
      expect(house).toMatchObject({ level: 2, troubleMonths: m });
    }
    const { events, changes } = runMonths(state, 1);
    expect(house).toMatchObject({ level: 1, troubleMonths: 0, state: 'active' });
    expect(eventsOf(events, 'buildingDowngraded')).toEqual([
      { kind: 'buildingDowngraded', building: expect.objectContaining({ id: house.id, level: 1 }), from: 2 },
    ]);
    expect(changes.buildingsChanged).toContain(house.id);
    // Stage 1 needs power too: six more months and it is abandoned.
    runMonths(state, Z.troubleMonths.resource - 1);
    expect(house.state).toBe('active');
    runMonths(state, 1);
    expect(house.state).toBe('abandoned');
  });

  it('without a road a building lasts two months; a 2×2 without power or water, with a road, six — both abandoned, not downgraded', () => {
    const state = blankGame();
    roadColumn(state, 10, 5, 14);
    const house = lot(state, 11, 14);
    const tower = lot(state, 12, 12, { level: 3, w: 2, h: 2 }); // no power, no water
    const towerOnRoad = lot(state, 11, 6, { level: 3, w: 2, h: 2 });
    run(state, { type: 'bulldoze', rect: { x: 10, y: 9, w: 1, h: 6 } }); // the road no longer reaches them
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    runMonths(state, Z.troubleMonths.road - 1);
    expect(house.state).toBe('active');
    runMonths(state, 1);
    expect(house.state).toBe('abandoned');
    expect(tower).toMatchObject({ state: 'abandoned', level: 3, w: 2 });
    expect(towerOnRoad.state).toBe('active');
    runMonths(state, Z.troubleMonths.resource - Z.troubleMonths.road);
    expect(towerOnRoad).toMatchObject({ state: 'abandoned', level: 3, w: 2 });
  });

  it('strongly negative demand abandons some buildings; when it recovers they are cleared and the lots rebuilt', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    const houses = Array.from({ length: 40 }, (_, k) => lot(state, 2 + (k % 20), 5 + Math.floor(k / 20)));
    recomputeUtilities(state);
    const lastOldId = state.nextBuildingId - 1;
    pinDemand(state, { R: -100 });
    const decline = runMonths(state, 12);
    const abandoned = houses.filter((h) => h.state === 'abandoned');
    expect(abandoned.length).toBeGreaterThan(0);
    expect(abandoned.length).toBeLessThan(houses.length);
    expect(computeStats(state).population).toBe((houses.length - abandoned.length) * B.capacity.R[1]);
    const summaries = eventsOf(decline.events, 'notification').filter((e) => e.key === 'buildings_abandoned');
    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries[0]?.params.count).toBeGreaterThanOrEqual(BALANCE.notifications.abandonedPerMonth);
    expect(state.growth.abandonedThisMonth).toBe(0);

    pinDemand(state, { R: 100 });
    const recovery = runMonths(state, 36);
    const cleared = eventsOf(recovery.events, 'buildingCleared').map((e) => e.building.id);
    expect(cleared.length).toBeGreaterThan(0);
    for (const id of cleared) expect(state.buildingIndex.has(id)).toBe(false);
    const rebuilt = zoneBuildings(state).filter((b) => b.id > lastOldId);
    expect(rebuilt.length).toBeGreaterThan(0);
    expect(rebuilt.every((b) => abandoned.some((a) => a.x === b.x && a.y === b.y))).toBe(true);
  });
});

/** A 128×128 city: road grid every 4 tiles, all lots zoned, ~half built at every stage, plants and pumps. */
function busyCity(): GameState {
  const state = createNewGame({ seed: 5, size: 128 });
  const { world } = state;
  const size = world.width;
  world.tree.fill(0);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      world.road[i] = y === 40 ? RoadType.Highway : x % 4 === 0 || y % 4 === 0 ? RoadType.Road : 0;
      if (world.road[i] === 0) world.zone[i] = 1 + (((x >> 2) + (y >> 2)) % 3);
    }
  }
  // A 4×4 coal plant does not fit between roads 4 tiles apart: it takes the road tiles under its footprint.
  const plant = placeableSpec('coal_plant');
  const sites: [number, number][] = [];
  for (let y = 1; y < size; y += 16) for (let x = 1; x < size; x += 16) sites.push([x, y]);
  for (const [x, y] of sites) {
    for (let yy = y; yy < y + plant.h; yy++) for (let xx = x; xx < x + plant.w; xx++) world.road[yy * size + xx] = 0;
  }
  recomputeRoadNetwork(world);
  for (const [x, y] of sites) {
    stampPlant(state, x, y);
    stampBuilding(state, { x: x + plant.w, y, kind: 'water_pump' });
  }
  const kinds = ['R', 'C', 'I'] as const;
  let n = 0;
  for (let i = 0; i < world.zone.length; i++) {
    if (world.zone[i] === 0 || world.building[i] !== 0 || n++ % 2 === 0) continue;
    const kind = kinds[(world.zone[i] ?? 1) - 1]!;
    stampBuilding(state, { x: i % size, y: Math.floor(i / size), kind, level: ((n % 3) + 1) as 1 | 2 | 3 });
  }
  recomputeUtilities(state);
  recomputeFields(state);
  state.tick = 3 * 12 * DAYS;
  pinDemand(state, { R: 60, C: 50, I: 45 });
  return state;
}

describe('growth performance', () => {
  it('daily on 128×128 stays under 1 ms on average (soft)', () => {
    const state = busyCity();
    const ctx = newContext();
    for (let d = 0; d < DAYS; d++, state.tick++) growthDaily(state, ctx); // warm-up month
    const days = 4 * DAYS;
    const t0 = performance.now();
    for (let d = 0; d < days; d++, state.tick++) growthDaily(state, newContext());
    const ms = (performance.now() - t0) / days;
    const built = zoneBuildings(state).length;
    console.info(`growth daily 128×128, ${built} zone buildings: ${ms.toFixed(3)} ms (budget 1 ms)`);
    expect(built).toBeGreaterThan(5000);
    // Soft bound against CI noise; the measured number goes to the T08 notes.
    expect(ms).toBeLessThan(5);
  });
});
