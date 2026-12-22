import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';
import { HIGHWAY_ROW, newContext, run, stampBuilding, stampPlant, wire } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { DensityCode, RoadType, ZoneType, type ZoneDensity } from '../types.ts';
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
  openStages,
  pinDemand,
  pinTypeDemand,
  place,
  roadColumn,
  runDays,
  runMonths,
  setDesirability,
  zoneBuildings,
  zoneRect,
} from './growth-fixtures.ts';
import { rebuildBuilding } from './growth-actions.ts';
import { canSpawn, canUpgrade, checkRequirements, planUpgrade, type ZoneBuilding } from './growth-rules.ts';
import { growthDaily, growthSystem } from './growth.ts';
import { growthLot, isLotSize } from './lots.ts';
import { capacityOf, lotSizes, maxStageOf, stageUse } from './stages.ts';
import { buildingDesirability, occupancyShare, occupantsOf } from './developers.ts';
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
    // P5-02: and no lot either — none of its sizes reaches a road.
    expect(canSpawn(state, idx(state.world, 2, 12))).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }, { code: 'no_lot' }]);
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
    // P5-02: the lot is the largest stage-1 size that fits the two zoned rows (`zoneStages.lots`: 1×3, 1×2, 1×1),
    // facing the highway to the north with its width.
    const size = lotSizes('R', 1).find(([w, d]) => d <= 2 && w <= 10)!;
    expect(b).toMatchObject({ kind: 'R', stage: 1, w: size[0], h: size[1], y: 5, facing: 0, state: 'construction', troubleMonths: 0 });
    expect(b.readyAt).toBe(b.bornAt + B.constructionDays);
    expect(b.variant).toBeGreaterThanOrEqual(0);
    expect(b.variant).toBeLessThan(B.variants);
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) expect(world.tree[idx(world, x, y)]).toBe(0);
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
    // P5-03: each houses its capacity × its occupancy (AP-55).
    const active = zoneBuildings(state).filter((x) => x.state === 'active');
    expect(computeStats(state).population).toBe(active.reduce((n, x) => n + occupantsOf(x, occupancyShare(buildingDesirability(state, x))), 0));
    expect(computeStats(state).population).toBeGreaterThan(0);
  });

  it('only a type with positive demand builds (P5-03); weak demand builds slowly, strong demand faster (D-43)', () => {
    const built = (demand: number): number => {
      const state = blankGame();
      place(state, 'coal_plant', 24, 5);
      // 40 one-tile lots along the highway, a row on each side (P5-02: one row deep, so every lot is 1×1).
      zoneRect(state, 'R', 2, 3, 20, 1);
      zoneRect(state, 'R', 2, 5, 20, 1);
      wire(state);
      pinDemand(state, { R: demand });
      runMonths(state, 6);
      return zoneBuildings(state).length;
    };
    expect(built(0)).toBe(0);
    expect(built(-10)).toBe(0);
    const weak = built(1);
    expect(weak).toBeGreaterThan(0);
    expect(weak).toBeLessThan(20);
    expect(built(60)).toBeGreaterThan(weak + 10);
  });

  it('the type of a new building is drawn among the types that want to come, by demand (P5-03)', () => {
    const state = blankGame();
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 2, 5, 20, 2);
    wire(state);
    pinDemand(state, { R: 0 });
    pinTypeDemand(state, { R1: 900, R2: 100 });
    runMonths(state, 12);
    const types = zoneBuildings(state).map((b) => b.developer);
    expect(types.length).toBeGreaterThan(5);
    expect(types.every((t) => t === 'R1' || t === 'R2')).toBe(true);
    expect(types.filter((t) => t === 'R1').length).toBeGreaterThan(types.filter((t) => t === 'R2').length);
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
  it('no stage 4 without water (R2 is dry through stage 3, X38); with a pump it comes', () => {
    const state = blankGame();
    openStages(state); // the thresholds open: only water holds stage 4 back
    place(state, 'coal_plant', 24, 5);
    // Stage-3 houses on 2×2 lots facing the highway: a 2×2 is a size of stage 4, so they grow in place (P5-02).
    zoneRect(state, 'R', 2, 5, 12, 2);
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + 2 * k, 5, { stage: 3, w: 2, h: 2 }));
    wire(state);
    setDesirability(state, 70, 2, 5, 12, 2);
    pinDemand(state, { R: 100 });
    const { events } = runMonths(state, 12);
    expect(houses.every((h) => h.stage === 3 && h.troubleMonths === 0)).toBe(true); // stage 3 needs no water
    expect(canUpgrade(state, houses[0]!)).toEqual([{ code: 'no_water' }]);
    expect(notificationKeys(events)).toContain('water_needed');

    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    wire(state);
    const months = monthsUntil(state, () => houses.some((h) => h.stage === 4), 24);
    expect(months).toBeLessThanOrEqual(24);
    const upgraded = houses.find((h) => h.stage === 4)!;
    expect(upgraded).toMatchObject({ x: 2 + 2 * houses.indexOf(upgraded), y: 5, w: 2, h: 2 }); // in place
    expect(upgraded.variant).toBeLessThan(B.variants);
    // Power and water are booked at once and counted in full by the next recompute.
    runMonths(state, 1);
    const draw = (r: 'power' | 'water'): number => state.buildings.reduce((n, b) => n + consumptionOf(b, r), 0);
    expect(state.stats.powerDemand).toBe(draw('power'));
    expect(state.stats.waterDemand).toBe(draw('water'));
    expect(draw('water')).toBeGreaterThanOrEqual(stageUse(upgraded, 'water'));
    expect(stageUse({ ...upgraded, stage: 3 }, 'water')).toBe(0);
  });

  it('with power and water stage 3 comes on a larger lot, absorbing a lower neighbour (P5-02, P5-D08)', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 12, 5);
    // 1×1 stage-2 houses along the highway on a block three deep: no 1×1 lot is a size of stage 3.
    zoneRect(state, 'R', 2, 5, 6, 3);
    const houses = Array.from({ length: 6 }, (_, k) => lot(state, 2 + k, 5, { stage: 2 }));
    wire(state);
    setDesirability(state, 70, 2, 5, 6, 3);
    pinDemand(state, { R: 100 });
    pinTypeDemand(state, { R1: 0, R3: 0 }); // only their own type wants to grow (no richer type displaces them)
    const months = monthsUntil(state, () => zoneBuildings(state).some((b) => b.stage === 3 && b.state === 'active'), 24);
    expect(months).toBeLessThanOrEqual(24);
    const grown = zoneBuildings(state).filter((b) => b.stage === 3);
    for (const b of grown) {
      expect(isLotSize('R', 3, b), `${b.w}×${b.h}`).toBe(true);
      expect(b).toMatchObject({ facing: 0, y: 5, bornAt: 0, developer: 'R2' });
    }
    // Nothing is lost: every house is still standing, or a part of a rebuilt one, which covers its tile.
    for (const h of houses) {
      const id = state.world.building[idx(state.world, h.x, h.y)]!;
      const b = state.buildingIndex.get(id)!;
      expect(b.state === 'active' || b.state === 'construction').toBe(true);
      expect(b.stage).toBeGreaterThanOrEqual(2);
    }
    expect(grown.some((b) => b.w > 1)).toBe(true);
  });

  it('upgrades in one month reserve capacity, so they never take more than the spare', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    // Stage-4 houses on 2×3 lots facing the highway: a 2×3 is a size of stage 5, so each grows in place.
    zoneRect(state, 'R', 2, 5, 10, 3);
    const houses = Array.from({ length: 5 }, (_, k) => lot(state, 2 + 2 * k, 5, { stage: 4, w: 2, h: 3 }));
    // Twenty more of their type elsewhere, so the stage shares (AP-48) leave room for every upgrade here.
    for (let k = 0; k < 20; k++) lot(state, 2 + k, 20);
    wire(state);
    setDesirability(state, 90, 2, 5, 10, 3);
    pinDemand(state, { R: 100 });
    const extra = stageUse({ ...houses[0]!, stage: 5 }, 'power') - stageUse(houses[0]!, 'power');
    expect(extra).toBeGreaterThan(0);
    // Room for two upgrades in the houses' grid (P4-01: spare power is the grid's).
    expect(state.stats.powerGrids).toHaveLength(1);
    const grid = state.stats.powerGrids[0]!;
    grid.demand = grid.supply - 2 * extra;
    runMonths(state, 6, [growthSystem]); // no recompute: only the reservations move the numbers
    expect(houses.filter((h) => h.stage === 5)).toHaveLength(2);
    expect(spareCapacity(state, 'power', houses[0]!)).toBe(0);
    const waiting = houses.find((h) => h.stage === 4)!;
    expect(canUpgrade(state, waiting)).toEqual([{ code: 'power_shortage', value: 0, required: extra }]);
  });
});

describe('rebuild on a larger lot (P5-02, DECISIONS P5-D08; replaces the 2×2 merge)', () => {
  it('a stage-3 house takes a 2×3 lot with its lower neighbours: one site of stage 4, waste summed, indicators by residents', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    zoneRect(state, 'R', 2, 5, 2, 3);
    // A 1×3 stage-3 house facing the highway; beside it three lower houses of its zone (one of them abandoned).
    const house = lot(state, 2, 5, { stage: 3, w: 1, h: 3, facing: 0, bornAt: 5 * DAYS, education: 70, health: 64, waste: 12, wasteRemainder: 300 });
    const a = lot(state, 3, 5, { stage: 2, education: 30, health: 40, waste: 3, wasteRemainder: 200 });
    const b = lot(state, 3, 6, { stage: 1, education: 50, health: 50, waste: 0 });
    const c = lot(state, 3, 7, { stage: 1, state: 'abandoned', waste: 5 });
    state.world.tree[idx(state.world, 3, 7)] = 1;
    wire(state);
    setDesirability(state, 90, 2, 5, 2, 3);
    pinDemand(state, { R: 100 });

    const plan = planUpgrade(state, house);
    expect(plan.blocks).toEqual([]);
    expect(plan.next).toBe(4);
    expect(plan.lot).toEqual({ lot: { x: 2, y: 5, w: 2, h: 3, facing: 0 }, inPlace: false, absorbed: [a.id, b.id, c.id] });

    const parts = [house, a, b, c];
    // The abandoned house houses nobody: it weighs nothing.
    const residents = (p: typeof house) => (p.state === 'abandoned' ? 0 : capacityOf(p));
    const weight = parts.reduce((n, p) => n + residents(p), 0);
    const mean = (k: 'education' | 'health') => Math.round(parts.reduce((n, p) => n + p[k] * residents(p), 0) / weight);
    const ctx = newContext();
    const rebuilt = rebuildBuilding(state, ctx, house, plan.lot!, { power: 0, water: 0 });
    expect(rebuilt).toMatchObject({
      kind: 'R',
      x: 2,
      y: 5,
      w: 2,
      h: 3,
      stage: 4,
      facing: 0,
      developer: house.developer,
      state: 'construction',
      readyAt: state.tick + BALANCE.zoneStages.rebuildDays,
      bornAt: house.bornAt, // as old as the building it replaces
      waste: 12 + 3 + 0 + 5,
      wasteRemainder: 500,
      education: mean('education'),
      health: mean('health'),
    });
    for (const p of parts) expect(state.buildingIndex.has(p.id)).toBe(false);
    for (let y = 5; y < 8; y++) for (let x = 2; x < 4; x++) expect(state.world.building[idx(state.world, x, y)]).toBe(rebuilt.id);
    expect(state.world.tree[idx(state.world, 3, 7)]).toBe(0);
    expect(ctx.changes.buildingsRemoved).toEqual(parts.map((p) => p.id));
    expect(ctx.changes.buildingsAdded).toEqual([rebuilt.id]);
    expect(eventsOf(ctx.events, 'buildingRebuilt')).toEqual([
      { kind: 'buildingRebuilt', building: expect.objectContaining({ id: rebuilt.id, stage: 4, w: 2, h: 3 }), from: 3, replaced: parts.map((p) => p.id) },
    ]);
    // A site houses nobody; once built it holds the stage's figure on its lot.
    expect(computeStats(state).population).toBe(0);
    runDays(state, BALANCE.zoneStages.rebuildDays);
    expect(rebuilt.state).toBe('construction');
    runDays(state, 1); // the day of `readyAt`
    expect(rebuilt.state).toBe('active');
    expect(computeStats(state).population).toBe(occupantsOf(rebuilt, occupancyShare(90)));
  });

  it('only buildings of its zone below the new stage lying wholly inside the lot go; else no lot', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, HIGHWAY_ROW - 1);
    zoneRect(state, 'R', 2, 5, 2, 3);
    const house = lot(state, 2, 5, { stage: 3, w: 1, h: 3 });
    // A neighbour at the new stage (4) is not absorbed by the stage-4 lot (2×3 or 2×2: it would need that tile)...
    const equal = lot(state, 3, 5, { stage: 4, w: 1, h: 3 });
    wire(state);
    setDesirability(state, 90, 2, 5, 2, 3);
    pinDemand(state, { R: 100 });
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_lot' }]);
    // ...one below the new stage is, when it lies wholly inside the lot (a stage-3 peer too); one reaching past it is not.
    run(state, { type: 'bulldoze', rect: { x: 3, y: 5, w: 1, h: 1 } });
    expect(state.buildingIndex.has(equal.id)).toBe(false);
    zoneRect(state, 'R', 3, 5, 2, 3);
    const across = lot(state, 3, 6, { stage: 1, w: 2, h: 1 });
    expect(canUpgrade(state, house)).toEqual([{ code: 'no_lot' }]);
    run(state, { type: 'bulldoze', rect: { x: 3, y: 6, w: 1, h: 1 } });
    expect(state.buildingIndex.has(across.id)).toBe(false);
    zoneRect(state, 'R', 3, 6, 2, 1);
    const inside = lot(state, 3, 6, { stage: 3 });
    expect(planUpgrade(state, house).lot).toMatchObject({ inPlace: false, absorbed: [inside.id], lot: { x: 2, y: 5, w: 2, h: 3 } });
  });
});

describe('density (P2-01, GAME_DESIGN proto-2 §1; P5-02 bands)', () => {
  /** A powered and watered street by the highway, everything an upgrade needs, desirability 90, demand 100. */
  function servedStreet(): GameState {
    const state = blankGame();
    state.tick = 4 * 12 * DAYS;
    openStages(state); // every stage open: the density is what bounds them
    place(state, 'coal_plant', 26, 5);
    place(state, 'water_pump', 24, HIGHWAY_ROW - 1);
    setDesirability(state, 90, 0, 5, 22, 4);
    pinDemand(state, { R: 100 });
    return state;
  }

  /** Zone buildings with their top-left tile in the columns `x … x + w − 1`. */
  const within = (state: GameState, x: number, w: number) => zoneBuildings(state).filter((b) => b.x >= x && b.x < x + w);
  const top = (state: GameState, x: number, w: number) => Math.max(...within(state, x, w).map((b) => b.stage));

  it('with everything else in place each density bounds its buildings: low tops out at 3, medium and high grow past it', () => {
    const state = servedStreet();
    // A 4×4 block of 1×1 houses per density along the highway: they grow onto larger lots, absorbing each other.
    const block = (x: number, density: ZoneDensity) => {
      for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) lot(state, x + dx, 5 + dy, { density });
    };
    block(1, 'low');
    block(7, 'medium');
    block(13, 'high');
    wire(state);
    const low = maxStageOf('R', 'low');
    const done = () => top(state, 1, 4) === low && top(state, 7, 4) > low && top(state, 13, 4) > low;
    expect(monthsUntil(state, done, 120)).toBeLessThanOrEqual(120);
    runMonths(state, 24);
    for (const [x, d] of [[1, 'low'], [7, 'medium'], [13, 'high']] as const) {
      const list = within(state, x, 4);
      // Lots grew past one tile, each a size of its stage (P5-02, AP-46); none reaches past its block.
      expect(list.some((b) => b.w * b.h > 1), d).toBe(true);
      for (const b of list) {
        expect(b.x >= x && b.x + b.w <= x + 4 && b.y + b.h <= 9, `${d} ${b.x},${b.y} ${b.w}×${b.h}`).toBe(true);
        expect(b.stage, d).toBeLessThanOrEqual(maxStageOf('R', d));
        if (b.state === 'active') expect(isLotSize('R', b.stage, b) || b.stage === 1 || b.w * b.h === 1, `${d} ${b.w}×${b.h} s${b.stage}`).toBe(true);
      }
    }
    expect(top(state, 1, 4)).toBe(low);
  });

  it('a lone house on an empty block grows to the top of its density: medium 6 on a 3×3, high 8 on a 4×4', () => {
    const state = servedStreet();
    // Only the houses' own tiles are desirable enough to build on: no new neighbours compete for the block.
    setDesirability(state, BALANCE.zoneGrowth.minDesirability - 1, 0, 5, 22, 4);
    const seed = (x: number, density: ZoneDensity) => {
      zoneRect(state, 'R', x, 5, 4, 4, density);
      setDesirability(state, 90, x, 5);
      return lot(state, x, 5, { density, facing: 0 });
    };
    const medium = seed(7, 'medium');
    const high = seed(13, 'high');
    wire(state);
    const at = (x: number) => within(state, x, 4)[0]!;
    const done = () => at(7).stage === maxStageOf('R', 'medium') && at(13).stage === maxStageOf('R', 'high') && at(13).state === 'active';
    expect(monthsUntil(state, done, 240)).toBeLessThanOrEqual(240);
    runMonths(state, 12);
    for (const x of [7, 13]) expect(within(state, x, 4)).toHaveLength(1);
    expect(at(7)).toMatchObject({ x: 7, y: 5, w: 3, h: 3, stage: maxStageOf('R', 'medium'), bornAt: medium.bornAt, facing: 0 });
    expect(at(13)).toMatchObject({ x: 13, y: 5, w: 4, h: 4, stage: maxStageOf('R', 'high'), bornAt: high.bornAt, facing: 0 });
    expect(canUpgrade(state, at(7))).toEqual([{ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high }]);
    expect(canUpgrade(state, at(13))).toEqual([{ code: 'max_level' }]);
  });

  it('two equal neighbours never lock each other in: a 2×3 stage-5 house beside another grows to 6 in place', () => {
    // From stage 4 a stage keeps the sizes of the one before (P5-D20): stage 6 takes a 3×3 or a 2×3.
    const state = servedStreet();
    zoneRect(state, 'R', 7, 5, 4, 3, 'high');
    const left = lot(state, 7, 5, { stage: 5, w: 2, h: 3, facing: 0 });
    lot(state, 9, 5, { stage: 5, w: 2, h: 3, facing: 0 });
    wire(state);
    expect(growthLot(state, left as ZoneBuilding, 6)).toEqual({ lot: { x: 7, y: 5, w: 2, h: 3, facing: 0 }, inPlace: true, absorbed: [] });
  });

  it('high → low keeps buildings above the band as they are; once bulldozed the lots grow only within low\'s band', () => {
    const state = servedStreet();
    const big = lot(state, 2, 5, { w: 2, h: 2, stage: 6, waste: 12, wasteRemainder: 340 });
    const tall = lot(state, 4, 5, { stage: 5, education: 70, health: 64, waste: 3 });
    // Lower neighbours of `tall`: no larger lot may take them once its tiles are low.
    lot(state, 5, 5, { stage: 3 });
    lot(state, 4, 6, { stage: 3 });
    lot(state, 5, 6, { stage: 3 });
    wire(state);
    const residents = computeStats(state).population;
    const records = structuredClone([big, tall]);
    const others = structuredClone(within(state, 4, 2));

    const { result } = run(state, { type: 'setZoneDensity', rect: { x: 2, y: 5, w: 3, h: 2 }, density: 'low' });
    expect(result).toMatchObject({ ok: true, cost: 6 * BALANCE.money.zoneCost.low });
    runMonths(state, 36);
    // Same ids, stage, footprint, residents and waste; no rebuild over the tiles that are now low.
    expect([state.buildingIndex.get(big.id), state.buildingIndex.get(tall.id)]).toEqual(records);
    expect(computeStats(state).population).toBe(residents);
    expect(within(state, 4, 2).map((b) => [b.id, b.w, b.h, b.stage])).toEqual(others.map((b) => [b.id, b.w, b.h, b.stage]));

    expect(run(state, { type: 'bulldoze', rect: { x: 2, y: 5, w: 3, h: 1 } }).result.ok).toBe(true);
    const lots = [idx(state.world, 2, 5), idx(state.world, 3, 5), idx(state.world, 2, 6), idx(state.world, 3, 6), idx(state.world, 4, 5)];
    expect(lots.map((i) => [state.world.zone[i], densityAt(state.world, i)])).toEqual(Array(5).fill([ZoneType.R, 'low']));
    expect(monthsUntil(state, () => lots.every((i) => state.world.building[i] !== 0), 60)).toBeLessThanOrEqual(60);
    runMonths(state, 36);
    const rebuilt = lots.map((i) => state.buildingIndex.get(state.world.building[i]!)!);
    expect(rebuilt.every((b) => b.stage <= maxStageOf('R', 'low'))).toBe(true);
  });
});

describe('decline', () => {
  it('losing the plant: troubleMonths grows, after six months without power the stage drops (BALANCE §10)', () => {
    const state = blankGame();
    const plant = place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 5);
    const house = lot(state, 3, 6, { stage: 2 });
    const thirsty = lot(state, 4, 6, { stage: 4 }); // R2 needs water from stage 4 (X38)
    wire(state);
    pinDemand(state, { R: 100 });
    runMonths(state, 1);
    expect(house).toMatchObject({ stage: 2, troubleMonths: 0 });
    expect(thirsty).toMatchObject({ stage: 4, troubleMonths: 0 });

    run(state, { type: 'bulldoze', rect: { x: plant.x, y: plant.y, w: 1, h: 1 } });
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_power' }]);
    // The pump needs power too: no water either for the stage that needs it.
    expect(checkRequirements(state, thirsty)).toEqual([{ code: 'no_power' }, { code: 'no_water' }]);
    for (let m = 1; m < Z.troubleMonths.resource; m++) {
      runMonths(state, 1);
      expect(house).toMatchObject({ stage: 2, troubleMonths: m });
    }
    const { events, changes } = runMonths(state, 1);
    // Each drops one stage on its own lot.
    expect(house).toMatchObject({ stage: 1, troubleMonths: 0, state: 'active', w: 1, h: 1 });
    expect(thirsty).toMatchObject({ stage: 3, troubleMonths: 0, state: 'active', w: 1, h: 1 });
    expect(eventsOf(events, 'buildingDowngraded')).toEqual([
      { kind: 'buildingDowngraded', building: expect.objectContaining({ id: house.id, stage: 1 }), from: 2 },
      { kind: 'buildingDowngraded', building: expect.objectContaining({ id: thirsty.id, stage: 3 }), from: 4 },
    ]);
    expect(changes.buildingsChanged).toContain(house.id);
    // Stage 1 needs power too: six more months and it is abandoned.
    runMonths(state, Z.troubleMonths.resource - 1);
    expect(house.state).toBe('active');
    runMonths(state, 1);
    expect(house.state).toBe('abandoned');
  });

  it('without a road a building lasts two months, without power six; stage 1 is abandoned, a larger one drops a stage on its lot', () => {
    const state = blankGame();
    roadColumn(state, 10, 5, 14);
    const house = lot(state, 11, 14);
    const tower = lot(state, 12, 12, { stage: 3, w: 2, h: 2 }); // no power, no water
    const towerOnRoad = lot(state, 11, 6, { stage: 3, w: 2, h: 2 });
    run(state, { type: 'bulldoze', rect: { x: 10, y: 9, w: 1, h: 6 } }); // the road no longer reaches them
    expect(checkRequirements(state, house)).toEqual([{ code: 'no_road_access' }, { code: 'no_power' }]);
    runMonths(state, Z.troubleMonths.road - 1);
    expect(house.state).toBe('active');
    runMonths(state, 1);
    expect(house.state).toBe('abandoned');
    // P5-02: a 2×2 is no merged building any more, just a stage-3 lot — it drops to stage 2 and keeps its lot.
    expect(tower).toMatchObject({ state: 'active', stage: 2, w: 2, h: 2 });
    expect(towerOnRoad).toMatchObject({ state: 'active', stage: 3 });
    runMonths(state, Z.troubleMonths.resource - Z.troubleMonths.road);
    expect(towerOnRoad).toMatchObject({ state: 'active', stage: 2, w: 2, h: 2 });
  });

  it('strongly negative demand abandons some buildings; when it recovers their occupants come back first; a burnt one is cleared and rebuilt', () => {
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
    expect(computeStats(state).population).toBe((houses.length - abandoned.length) * occupantsOf(houses[0]!, occupancyShare(buildingDesirability(state, houses[0]!))));
    const summaries = eventsOf(decline.events, 'notification').filter((e) => e.key === 'buildings_abandoned');
    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries[0]?.params.count).toBeGreaterThanOrEqual(BALANCE.notifications.abandonedPerMonth);
    expect(state.growth.abandonedThisMonth).toBe(0);

    // One of them burnt: a wreck nobody moves back into (P5-03: only a building abandoned in decline is reoccupied).
    const wreck = abandoned[0]!;
    wreck.abandonCause = 'fire';
    pinDemand(state, { R: 100 });
    const recovery = runMonths(state, 36);
    // The abandoned homes are filled first (research 03, C01 p. 119): the same buildings, active again.
    const back = eventsOf(recovery.events, 'buildingReoccupied').map((e) => e.building.id);
    expect(back.length).toBeGreaterThan(0);
    for (const id of back) expect(state.buildingIndex.get(id)).toMatchObject({ state: 'active', abandonCause: 'none' });
    for (const id of back) expect(abandoned.some((a) => a.id === id)).toBe(true);
    // The wreck is cleared and its lot built on again.
    const cleared = eventsOf(recovery.events, 'buildingCleared').map((e) => e.building.id);
    expect(cleared).toContain(wreck.id);
    expect(state.buildingIndex.has(wreck.id)).toBe(false);
    expect(zoneBuildings(state).some((b) => b.id > lastOldId)).toBe(true);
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
    stampBuilding(state, { x: i % size, y: Math.floor(i / size), kind, stage: ((n % 3) + 1) as 1 | 2 | 3 });
  }
  recomputeUtilities(state);
  recomputeFields(state);
  state.world.desirability.fill(70); // liked by their types: none empties (P5-03)
  state.tick = 3 * 12 * DAYS;
  openStages(state);
  pinDemand(state, { R: 60, C: 50, I: 45 });
  return state;
}

describe('growth performance', () => {
  it('daily on 128×128 stays under 1 ms on average (soft)', () => {
    const state = busyCity();
    // The load of the slices: the buildings at the start (P5-02: rebuilds onto larger lots absorb some as it runs).
    const stamped = zoneBuildings(state).length;
    const ctx = newContext();
    for (let d = 0; d < DAYS; d++, state.tick++) growthDaily(state, ctx); // warm-up month
    const days = 4 * DAYS;
    const t0 = performance.now();
    for (let d = 0; d < days; d++, state.tick++) growthDaily(state, newContext());
    const ms = (performance.now() - t0) / days;
    const built = zoneBuildings(state).length;
    console.info(`growth daily 128×128, ${stamped} → ${built} zone buildings: ${ms.toFixed(3)} ms (budget 1 ms)`);
    expect(stamped).toBeGreaterThan(4000);
    expect(built).toBeGreaterThan(4000);
    // Soft bound against CI noise; the measured number goes to the T08 notes.
    expect(ms).toBeLessThan(5);
  });
});
