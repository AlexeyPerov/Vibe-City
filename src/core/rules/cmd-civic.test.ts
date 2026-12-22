import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { computeBudget, computeStats } from '../sim/economy.ts';
import { desirabilityTermsAt, recomputeFields, refreshParkEffect } from '../sim/fields.ts';
import { completeConstructions } from '../sim/growth.ts';
import { isParkBuilding, parkStatus, type ParkKind } from '../sim/parks.ts';
import { stepTick, type SimSystem } from '../sim/tick.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import type { GameState } from '../state.ts';
import { ZoneType } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { idx } from '../world/world.ts';
import type { Command } from './commands.ts';
import { blankGame, changedTiles, HIGHWAY_ROW, newContext, run, snapshotBase, stampBuilding } from './test-helpers.ts';
import { validateCommand } from './validate.ts';
import { applyDepartmentFunding } from './cmd-finance.ts';

const PARK = placeableSpec('park');
const PLAZA = placeableSpec('plaza');

const place = (kind: ParkKind, x: number, y: number): Command => ({ type: 'placeBuilding', kind, x, y });

function desirability(state: GameState, x: number, y: number): number {
  return state.world.desirability[idx(state.world, x, y)] ?? -1;
}

/** Only the construction part of the daily step: no growth, no month close. */
const CONSTRUCTION: SimSystem[] = [{ name: 'construction', daily: completeConstructions }];

/** Places a park and finishes it (steps to its `readyAt`), returning the record. */
function finishedPark(state: GameState, kind: ParkKind, x: number, y: number): Building {
  expect(run(state, place(kind, x, y)).result.ok).toBe(true);
  const b = state.buildings.at(-1)!;
  while (state.tick <= b.readyAt) stepTick(state, [], CONSTRUCTION);
  expect(b.state).toBe('active');
  return b;
}

describe('placeBuilding: park and plaza (P2-02)', () => {
  it('a park goes on free grass as a construction site; trees go for free; the price is charged', () => {
    const state = blankGame();
    const { world } = state;
    const x = 10;
    const y = HIGHWAY_ROW + 2;
    world.tree[idx(world, x, y)] = 2;
    const before = snapshotBase(state);
    const funds = state.economy.funds;

    const preview = validateCommand(state, place('park', x, y));
    const { result, spent, ctx } = run(state, place('park', x, y));
    expect(result).toEqual({ ok: true, cost: PARK.cost, affected: [idx(world, x, y)], issues: [] });
    expect(preview).toEqual(result);
    expect(spent).toBe(PARK.cost);
    expect(state.economy.funds).toBe(funds - PARK.cost);
    expect(changedTiles(before, state)).toEqual([idx(world, x, y)]);

    const b = state.buildings.at(-1)!;
    expect(b).toMatchObject({ kind: 'park', x, y, w: 1, h: 1, stage: 1, state: 'construction', troubleMonths: 0 });
    expect(b.readyAt).toBe(state.tick + PARK.buildDays);
    expect(b.bornAt).toBe(state.tick);
    expect(b.variant).toBeLessThan(BALANCE.buildings.variants);
    expect(world.tree[idx(world, x, y)]).toBe(0);
    expect(ctx.changes.buildingsAdded).toEqual([b.id]);
    expect([...ctx.changes.dirty.tiles.decor]).toEqual([idx(world, x, y)]);
    expect([...ctx.changes.dirty.tiles.buildings]).toEqual([idx(world, x, y)]);
  });

  it('a plaza is 2×2 at its own price; the corner of the map is fine', () => {
    const state = blankGame();
    const { result, spent } = run(state, place('plaza', 30, 30));
    expect(result.ok).toBe(true);
    expect(result.affected).toEqual([idx(state.world, 30, 30), idx(state.world, 31, 30), idx(state.world, 30, 31), idx(state.world, 31, 31)]);
    expect(spent).toBe(PLAZA.cost);
    expect(state.buildings.at(-1)).toMatchObject({ kind: 'plaza', w: 2, h: 2, state: 'construction' });
  });

  it('clears zoned lots and an empty landfill with the placement (P2-D53); roads occupied, houses only on request', () => {
    const state = blankGame();
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: 10, w: 1, h: 1 }, zone: 'R' });
    run(state, { type: 'zone', rect: { x: 11, y: 11, w: 1, h: 1 }, zone: 'I' });
    world.zone[idx(world, 20, 20)] = ZoneType.Landfill;
    run(state, { type: 'buildRoad', path: [{ x: 5, y: 10 }, { x: 5, y: 11 }] });
    const house = stampBuilding(state, { x: 25, y: 10 });
    const funds = state.economy.funds;
    const before = snapshotBase(state);

    expect(run(state, place('park', 5, 11)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 5, 11)] }]);
    expect(run(state, place('park', 7, HIGHWAY_ROW)).result.issues).toEqual([{ code: 'occupied', tiles: [idx(world, 7, HIGHWAY_ROW)] }]);
    expect(run(state, place('plaza', 24, 9)).result.issues).toEqual([{ code: 'buildings_in_way', tiles: [idx(world, house.x, house.y)] }]);
    // Mixed: one issue per code.
    expect(run(state, place('plaza', 4, 10)).result.issues.map((i) => i.code)).toEqual(['occupied']);
    expect(state.economy.funds).toBe(funds);
    expect(changedTiles(before, state)).toEqual([]);

    expect(run(state, place('plaza', 10, 10))).toMatchObject({ result: { ok: true, cost: PLAZA.cost }, spent: PLAZA.cost });
    expect(run(state, place('park', 20, 20))).toMatchObject({ result: { ok: true, cost: PARK.cost }, spent: PARK.cost });
    for (const [x, y] of [[10, 10], [11, 11], [20, 20]] as const) expect(world.zone[idx(world, x, y)]).toBe(ZoneType.None);
  });

  it('out of the map, malformed or unaffordable: nothing is placed', () => {
    const state = blankGame();
    expect(validateCommand(state, place('plaza', 31, 10)).issues[0]?.code).toBe('out_of_bounds');
    expect(validateCommand(state, place('park', 32, 0)).issues[0]?.code).toBe('out_of_bounds');
    expect(validateCommand(state, { type: 'placeBuilding', kind: 'park', x: 1.5, y: 1 }).issues[0]?.code).toBe('invalid_value');
    const short = blankGame({ funds: PLAZA.cost - 1 });
    expect(run(short, place('plaza', 10, 10)).result.issues.map((i) => i.code)).toEqual(['insufficient_funds']);
    expect(run(short, place('park', 10, 10)).result.ok).toBe(true);
    expect(run(blankGame({ funds: -1 }), place('park', 10, 10)).result.issues.map((i) => i.code)).toEqual(['insufficient_funds']);
  });

  it('validation leaves the state and the RNG alone; placing draws one variant from the RNG', () => {
    const a = blankGame();
    const b = blankGame();
    const rng = [...a.rng];
    validateCommand(a, place('plaza', 10, 10));
    expect(a.rng).toEqual(rng);
    expect(a.buildings).toEqual([]);
    run(a, place('plaza', 10, 10));
    run(b, place('plaza', 10, 10));
    expect(a.rng).not.toEqual(rng);
    expect(a.buildings[0]?.variant).toBe(b.buildings[0]?.variant);
  });
});

describe('park construction and effect (P2-02)', () => {
  it('a site does nothing; once finished the effect reaches desirability the same day, before the month ends', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    const house = { x: 12, y }; // two tiles east of the park, unzoned: R weights
    const base = desirability(state, house.x, house.y);
    run(state, place('park', 10, y));
    const b = state.buildings.at(-1)!;
    expect(desirabilityTermsAt(state, house.x, house.y).parks).toBe(0);
    // Up to the day before readyAt: still a site, the layer unchanged.
    while (state.tick < b.readyAt) stepTick(state);
    expect(b.state).toBe('construction');
    expect(desirability(state, house.x, house.y)).toBe(base);

    const result = stepTick(state);
    expect(b.state).toBe('active');
    expect(state.tick % BALANCE.time.daysPerMonth).not.toBe(0); // not a month close
    expect(result.changes.buildingsChanged).toContain(b.id);
    expect(result.changes.dirty.tiles.buildings.has(idx(state.world, 10, y))).toBe(true);
    expect(result.changes.dirty.tiles.overlays.has(idx(state.world, house.x, house.y))).toBe(true);
    // d = 2: Res 50 · 13 / 15 is above the cap of 24 (P3-08); the park also cleans the air a little (−2 / 3).
    const terms = desirabilityTermsAt(state, house.x, house.y);
    expect(terms.parks).toBe(BALANCE.parks.cap.R);
    expect(desirability(state, house.x, house.y)).toBe(terms.total);
    expect(desirability(state, house.x, house.y)).toBeGreaterThanOrEqual(base + BALANCE.parks.cap.R);
  });

  it('R and C tiles within the radius gain, industry and tiles past the radius do not', () => {
    const state = blankGame();
    const { world } = state;
    const y = HIGHWAY_ROW + 2;
    // Comparable tiles: the same row, far from roads but the highway, nothing else around.
    run(state, { type: 'zone', rect: { x: 12, y, w: 1, h: 1 }, zone: 'R' });
    run(state, { type: 'zone', rect: { x: 13, y, w: 1, h: 1 }, zone: 'C' });
    run(state, { type: 'zone', rect: { x: 11, y: y + 1, w: 1, h: 1 }, zone: 'I' });
    run(state, { type: 'zone', rect: { x: 20, y, w: 1, h: 1 }, zone: 'R' });
    recomputeFields(state);
    const before = world.desirability.slice();
    const terms = (x: number, yy: number): number => desirabilityTermsAt(state, x, yy).parks;

    finishedPark(state, 'park', 10, y);
    expect(terms(12, y)).toBe(BALANCE.parks.cap.R); // R, d = 2: Res 50 · 13 / 15, capped at 24
    expect(terms(13, y)).toBe(BALANCE.parks.cap.C); // C, d = 3: Com 30 · 12 / 15 = 24, capped at 20
    expect(terms(11, y + 1)).toBe(0); // I next to it: nothing
    run(state, { type: 'zone', rect: { x: 25, y, w: 1, h: 1 }, zone: 'R' });
    expect(terms(25, y)).toBe(0); // R at its radius (15 from the footprint)
    expect(terms(24, y)).toBeCloseTo(50 / 15); // the last tile it reaches
    expect(desirability(state, 12, y)).toBeGreaterThanOrEqual((before[idx(world, 12, y)] ?? 0) + 24);
    expect(desirability(state, 13, y)).toBeGreaterThanOrEqual((before[idx(world, 13, y)] ?? 0) + 20);
    expect(desirability(state, 11, y + 1)).toBeGreaterThanOrEqual(before[idx(world, 11, y + 1)] ?? 0); // cleaner air only
    // Only tiles within the radius changed at all.
    for (let i = 0; i < world.desirability.length; i++) {
      const tx = i % world.width;
      const ty = Math.floor(i / world.width);
      if (Math.hypot(Math.max(0, Math.abs(tx - 10)), Math.abs(ty - y)) >= PARK.radius) expect(world.desirability[i], `${tx},${ty}`).toBe(before[i]);
    }
  });

  it('overlapping parks and a plaza stay under the cap; the month close keeps the same values', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    finishedPark(state, 'park', 10, y);
    finishedPark(state, 'park', 12, y);
    finishedPark(state, 'plaza', 14, y - 1);
    expect(desirabilityTermsAt(state, 11, y).parks).toBe(BALANCE.parks.cap.R);
    expect(desirabilityTermsAt(state, 13, y).parks).toBe(BALANCE.parks.cap.R);
    const layer = state.world.desirability.slice();
    recomputeFields(state);
    expect(state.world.desirability).toEqual(layer);
  });

  it('a park without road access works nowhere; its upkeep stays in the catalog; a road brings it back', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 10; // 10 rows from the highway: no access
    const b = finishedPark(state, 'park', 10, y);
    if (!isParkBuilding(b)) throw new Error('park');
    expect(parkStatus(state, b)).toBe('no_road');
    expect(desirabilityTermsAt(state, 11, y).parks).toBe(0);
    expect(placeableSpec(b.kind).upkeep).toBe(PARK.upkeep);

    const before = state.world.desirability.slice();
    const path = Array.from({ length: y - HIGHWAY_ROW }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k }));
    const { result, ctx } = run(state, { type: 'buildRoad', path });
    expect(result.ok).toBe(true);
    expect(parkStatus(state, b)).toBe('working');
    expect(desirabilityTermsAt(state, 11, y).parks).toBe(BALANCE.parks.cap.R);
    expect(state.world.desirability[idx(state.world, 11, y)]).toBeGreaterThan(before[idx(state.world, 11, y)] ?? 0);
    expect(ctx.changes.dirty.tiles.overlays.has(idx(state.world, 11, y))).toBe(true);
  });

  it('cutting the road takes the effect away at once; other buildings stay as they were', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 8;
    const path = Array.from({ length: y - HIGHWAY_ROW }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k }));
    run(state, { type: 'buildRoad', path });
    const house = stampBuilding(state, { x: 12, y });
    const b = finishedPark(state, 'park', 10, y);
    if (!isParkBuilding(b)) throw new Error('park');
    expect(parkStatus(state, b)).toBe('working');
    const withPark = desirability(state, 12, y);
    const houseBefore = { ...house };

    // Bulldoze the road tile next to the highway: the rest of the road is cut off.
    const cut = run(state, { type: 'bulldoze', rect: { x: 9, y: HIGHWAY_ROW + 1, w: 1, h: 1 } });
    expect(cut.result.ok).toBe(true);
    expect(parkStatus(state, b)).toBe('no_road');
    expect(desirabilityTermsAt(state, 12, y).parks).toBe(0);
    // A finished park cleans the air without a road: only the parks term goes.
    expect(desirability(state, 12, y)).toBe(withPark - BALANCE.parks.cap.R);
    expect(state.buildingIndex.get(house.id)).toEqual(houseBefore);
    expect(state.buildingIndex.get(b.id)).toBe(b);
  });

  it('a road edit that does not touch a park leaves desirability as it was (no early refresh)', () => {
    const state = blankGame();
    finishedPark(state, 'park', 10, HIGHWAY_ROW + 2);
    stampBuilding(state, { x: 25, y: 20, kind: 'C' }); // a shop the layer has not seen yet
    const layer = state.world.desirability.slice();
    const { result, ctx } = run(state, { type: 'buildRoad', path: [1, 2, 3].map((k) => ({ x: 26, y: HIGHWAY_ROW + k })) });
    expect(result.ok).toBe(true);
    expect(state.world.desirability).toEqual(layer);
    expect(ctx.changes.dirty.tiles.overlays.has(idx(state.world, 24, 20))).toBe(false);
  });

  it('bulldozing a park removes the effect at once, charges the demolition and refunds nothing', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    const neighbour = stampBuilding(state, { x: 14, y, kind: 'R', stage: 2 });
    recomputeFields(state); // the house breathes its own air (P3-08): the layer before the plaza includes it
    const before = state.world.desirability.slice();
    const plaza = finishedPark(state, 'plaza', 10, y);
    expect(desirabilityTermsAt(state, 12, y).parks).toBe(24); // Res 25 · 24 / 25 next to it
    const neighbourBefore = { ...neighbour };
    const funds = state.economy.funds;

    const { result, spent, ctx } = run(state, { type: 'bulldoze', rect: { x: 11, y: y + 1, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(spent).toBe(PLAZA.demolishCost);
    // SC4 Bulldoze Cost from the catalog, no longer a share of the price.
    expect(PLAZA.demolishCost).toBe(BALANCE.catalog.parks.plaza.demolish);
    expect(state.economy.funds).toBe(funds - PLAZA.demolishCost);
    expect(ctx.changes.buildingsRemoved).toEqual([plaza.id]);
    expect(state.buildingIndex.has(plaza.id)).toBe(false);
    expect(desirabilityTermsAt(state, 12, y).parks).toBe(0);
    // Back to the layer without it (nothing else changed in between).
    expect(state.world.desirability).toEqual(before);
    expect(state.buildingIndex.get(neighbour.id)).toEqual(neighbourBefore);
  });

  it('bulldozing a site is not a refresh: it never had an effect', () => {
    const state = blankGame();
    run(state, place('park', 10, HIGHWAY_ROW + 2));
    stampBuilding(state, { x: 12, y: HIGHWAY_ROW + 2, kind: 'C' });
    const layer = state.world.desirability.slice();
    expect(run(state, { type: 'bulldoze', rect: { x: 10, y: HIGHWAY_ROW + 2, w: 1, h: 1 } }).spent).toBe(PARK.demolishCost);
    expect(state.world.desirability).toEqual(layer);
  });

  it('parks funding at 0 takes the effect away; back at 100 it returns (refreshParkEffect for P2-03)', () => {
    const state = blankGame();
    const y = HIGHWAY_ROW + 2;
    const b = finishedPark(state, 'park', 10, y);
    if (!isParkBuilding(b)) throw new Error('park');
    const withPark = desirability(state, 11, y);
    applyDepartmentFunding(state, 'parks', 0);
    refreshParkEffect(state, newContext());
    expect(parkStatus(state, b)).toBe('unfunded');
    expect(desirability(state, 11, y)).toBe(withPark - BALANCE.parks.cap.R);
    applyDepartmentFunding(state, 'parks', 50);
    refreshParkEffect(state, newContext());
    expect(desirability(state, 11, y)).toBe(withPark - BALANCE.parks.cap.R / 2);
    applyDepartmentFunding(state, 'parks', 100);
    refreshParkEffect(state, newContext());
    expect(desirability(state, 11, y)).toBe(withPark);
  });
});

describe('parks are neutral to the R/C/I economy (P2-02)', () => {
  it('no residents, jobs, power or water demand or tax base; only the parks upkeep line (P2-03)', () => {
    const state = blankGame();
    const plain = blankGame();
    for (const s of [state, plain]) {
      stampBuilding(s, { x: 20, y: 20, kind: 'R', stage: 2 });
      stampBuilding(s, { x: 22, y: 20, kind: 'C', stage: 1 });
    }
    finishedPark(state, 'park', 10, HIGHWAY_ROW + 2);
    finishedPark(state, 'plaza', 12, HIGHWAY_ROW + 2);
    run(state, place('park', 16, HIGHWAY_ROW + 2)); // and a site
    for (const s of [state, plain]) recomputeUtilities(s);
    expect(state.buildings.filter((b) => isParkBuilding(b))).toHaveLength(3);
    // Parks reach the economy only through desirability — occupancy since P5-03 (AP-55): at the same desirability the
    // parks themselves house, employ and draw nothing.
    state.world.desirability.set(plain.world.desirability);

    const stats = computeStats(state);
    const plainStats = computeStats(plain);
    expect(stats.population).toBe(plainStats.population);
    expect(stats.jobsC).toBe(plainStats.jobsC);
    expect(stats.jobsI).toBe(plainStats.jobsI);
    expect(stats.buildingsByStage).toEqual(plainStats.buildingsByStage);
    expect([state.stats.powerDemand, state.stats.waterDemand]).toEqual([plain.stats.powerDemand, plain.stats.waterDemand]);
    const budget = computeBudget(state, stats);
    const plainBudget = computeBudget(plain, plainStats);
    expect(budget.income).toEqual(plainBudget.income);
    // A park, a plaza and a park site at 100% funding: upkeep while they stand, built or not.
    expect(budget.expenses).toEqual({ ...plainBudget.expenses, parks: 2 * PARK.upkeep + PLAZA.upkeep });
  });
});
