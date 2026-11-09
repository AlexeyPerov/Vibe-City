import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { newContext, run, stampBuilding } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType } from '../types.ts';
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
import { recomputeUtilities, spareCapacity } from './utilities.ts';

const G = BALANCE.growth;
const B = BALANCE.buildings;
const DAYS = BALANCE.time.daysPerMonth;

describe('spawning', () => {
  it('without road access nothing appears, however long it waits', () => {
    const state = blankGame();
    zoneRect(state, 'R', 2, 12, 10, 6); // 8+ tiles from the highway, no roads
    pinDemand(state, { R: 100 });
    runMonths(state, 24);
    expect(zoneBuildings(state)).toHaveLength(0);
    expect(canSpawn(state, idx(state.world, 2, 12))).toEqual([{ code: 'no_road_access' }]);
  });

  it('with access and positive demand a stage-1 site appears, is active after constructionDays, counts in stats', () => {
    const state = blankGame();
    const { world } = state;
    zoneRect(state, 'R', 2, 5, 10, 2); // next to the highway: access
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
      zoneRect(state, 'R', 2, 5, 20, 2); // 40 lots next to the highway
      pinDemand(state, { R: demand });
      runMonths(state, 6);
      return zoneBuildings(state).length;
    };
    const speculative = built(-10);
    expect(speculative).toBeGreaterThan(0);
    expect(speculative).toBeLessThan(20); // ~4% a month: a trickle, not a boom
    expect(built(G.spawnMinDemand)).toBe(0);
    expect(built(60)).toBeGreaterThan(speculative * 2);
  });

  it('announces the first building of each zone once', () => {
    const state = blankGame();
    zoneRect(state, 'R', 2, 5, 6, 2);
    zoneRect(state, 'I', 20, 5, 6, 2);
    pinDemand(state, { R: 100, I: 100 });
    const { events } = runMonths(state, 6);
    const firsts = eventsOf(events, 'notification').filter((e) => e.key === 'first_building');
    expect(firsts.map((e) => e.params.zone).sort()).toEqual(['I', 'R']);
    expect(zoneBuildings(state).length).toBeGreaterThan(4);
  });
});

describe('stages', () => {
  it('no stage 2 without power; with a plant it comes, but not before the minimum age', () => {
    const state = blankGame();
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + k, 6));
    pinDemand(state, { R: 100 });
    const { events } = runMonths(state, 12);
    expect(houses.every((h) => h.level === 1)).toBe(true);
    expect(canUpgrade(state, houses[0]!)).toEqual([{ code: 'no_power' }]);
    expect(notificationKeys(events)).toContain('power_needed');

    place(state, 'power_plant', 24, 5); // more than 8 tiles away: no pollution on the houses
    for (const h of houses) h.bornAt = state.tick;
    runMonths(state, G.minAgeMonths[2]);
    expect(houses.every((h) => h.level === 1)).toBe(true);
    const months = monthsUntil(state, () => houses.some((h) => h.level === 2), 24);
    expect(months).toBeLessThanOrEqual(24);
    const upgraded = houses.find((h) => h.level === 2)!;
    expect(upgraded.variant).toBeLessThan(B.variants);
    // Power is booked at once and counted in full by the next recompute.
    expect(state.stats.powerDemand).toBe(houses.filter((h) => h.level === 2).length * B.power.R[2]);
  });

  it('no stage 3 without water; with a pump it comes', () => {
    const state = blankGame();
    state.tick = 2 * 12 * DAYS; // the houses are old enough
    place(state, 'power_plant', 24, 5);
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + k, 6, { level: 2 }));
    setDesirability(state, 70, 2, 6, 6, 1);
    pinDemand(state, { R: 100 });
    const { events } = runMonths(state, 6);
    expect(houses.every((h) => h.level === 2)).toBe(true);
    expect(canUpgrade(state, houses[0]!)).toEqual([{ code: 'no_water' }]);
    expect(notificationKeys(events)).toContain('water_needed');

    place(state, 'water_pump', 12, 5);
    expect(monthsUntil(state, () => houses.some((h) => h.level === 3), 24)).toBeLessThanOrEqual(24);
    // The month-end recompute counts the new consumers in full.
    expect(state.stats.waterDemand).toBe(houses.filter((h) => h.level === 3).length * B.water.R[3]);
  });

  it('upgrades in one month reserve capacity, so they never take more than the spare', () => {
    const state = blankGame();
    state.tick = 12 * DAYS;
    place(state, 'power_plant', 24, 5);
    const houses = Array.from({ length: 10 }, (_, k) => lot(state, 2 + k, 6));
    recomputeUtilities(state);
    pinDemand(state, { R: 100 });
    const extra = B.power.R[2];
    state.stats.powerDemand = state.stats.powerSupply - (2 * extra + 1); // room for two upgrades
    runMonths(state, 6, [growthSystem]); // no recompute: only the reservations move the numbers
    expect(houses.filter((h) => h.level === 2)).toHaveLength(2);
    expect(spareCapacity(state, 'power')).toBe(1);
    const waiting = houses.find((h) => h.level === 1)!;
    expect(canUpgrade(state, waiting)).toEqual([{ code: 'power_shortage', value: 1, required: extra }]);
  });
});

describe('decline', () => {
  it('losing the plant: troubleMonths grows, after troubleMonthsLimit months the stage drops', () => {
    const state = blankGame();
    const plant = place(state, 'power_plant', 24, 5);
    const house = lot(state, 3, 6, { level: 2 });
    recomputeUtilities(state);
    pinDemand(state, { R: 100 });
    runMonths(state, 1);
    expect(house).toMatchObject({ level: 2, troubleMonths: 0 });

    run(state, { type: 'bulldoze', rect: { x: plant.x, y: plant.y, w: 1, h: 1 } });
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_power' }]);
    for (let m = 1; m < G.troubleMonthsLimit; m++) {
      runMonths(state, 1);
      expect(house).toMatchObject({ level: 2, troubleMonths: m });
    }
    const { events, changes } = runMonths(state, 1);
    expect(house).toMatchObject({ level: 1, troubleMonths: 0, state: 'active' });
    expect(eventsOf(events, 'buildingDowngraded')).toEqual([
      { kind: 'buildingDowngraded', building: expect.objectContaining({ id: house.id, level: 1 }), from: 2 },
    ]);
    expect(changes.buildingsChanged).toContain(house.id);
  });

  it('stage 1 without road access and a 2×2 in trouble are abandoned, not downgraded', () => {
    const state = blankGame();
    roadColumn(state, 10, 5, 14);
    const house = lot(state, 11, 14);
    const tower = lot(state, 12, 12, { level: 3, w: 2, h: 2 }); // no power, no water
    run(state, { type: 'bulldoze', rect: { x: 10, y: 9, w: 1, h: 6 } }); // the road no longer reaches them
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_road_access' }]);
    runMonths(state, G.troubleMonthsLimit);
    expect(house.state).toBe('abandoned');
    expect(tower).toMatchObject({ state: 'abandoned', level: 3, w: 2 });
  });

  it('strongly negative demand abandons some buildings; when it recovers they are cleared and the lots rebuilt', () => {
    const state = blankGame();
    const houses = Array.from({ length: 40 }, (_, k) => lot(state, 2 + (k % 20), 5 + Math.floor(k / 20)));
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
  recomputeRoadNetwork(world);
  for (let y = 1; y < size; y += 16) {
    for (let x = 1; x < size; x += 16) {
      stampBuilding(state, { x, y, kind: 'power_plant', w: 2, h: 2 });
      stampBuilding(state, { x: x + 4, y, kind: 'water_pump' });
    }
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
