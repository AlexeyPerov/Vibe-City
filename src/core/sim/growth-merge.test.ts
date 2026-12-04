import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { run } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { DensityCode, ZoneType, type ZoneKey } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { computeStats } from './economy.ts';
import {
  blankGame,
  eventsOf,
  lot,
  monthsUntil,
  pinDemand,
  place,
  runDays,
  runMonths,
  setDesirability,
  wire,
  zoneBuildings,
} from './growth-fixtures.ts';
import { checkMergeSquare, findMergeSquare, mergeSquares } from './growth-merge.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { spareCapacity } from './utilities.ts';

const G = BALANCE.growth;
const B = BALANCE.buildings;

/** Active stage-3 `kind` buildings on every tile of the rect, with power and water, desirability `d`. */
function stage3Block(state: GameState, kind: ZoneKey, x: number, y: number, w: number, h: number, d = 80): ZoneBuilding[] {
  const out: ZoneBuilding[] = [];
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) out.push(lot(state, xx, yy, { kind, stage: 3 }));
  setDesirability(state, d, x, y, w, h);
  return out;
}

/** A plant and a pump by the highway, far enough not to matter, and a block of stage-3 R houses. */
function town(w = 2, h = 2): { state: GameState; houses: ZoneBuilding[] } {
  const state = blankGame();
  place(state, 'coal_plant', 26, 5);
  place(state, 'water_pump', 25, 5);
  const houses = stage3Block(state, 'R', 4, 5, w, h);
  wire(state); // P4-01: a line from the plant to the block
  pinDemand(state, { R: 100 });
  return { state, houses };
}

describe('merge density (P2-01, GAME_DESIGN proto-2 §1)', () => {
  it('needs high on all four lots: a mixed square has the one reason density_limit', () => {
    const { state, houses } = town(3, 2); // x 4..6, y 5..6, all high
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual([]);
    setZone(state.world, idx(state.world, 5, 6), ZoneType.R, 'medium'); // one lot of both squares
    const limit = [{ code: 'density_limit', value: DensityCode.medium, required: DensityCode.high }];
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual(limit);
    expect(checkMergeSquare(state, 'R', 5, 5)).toEqual(limit);
    for (const b of houses) expect(findMergeSquare(state, b)).toBeNull();
    // Other reasons are not added on top of it.
    pinDemand(state, { R: G.merge.minDemand - 1 });
    setDesirability(state, 0, 4, 5, 3, 2);
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual(limit);
    // Without four partners there is nothing to merge, whatever the density.
    expect(checkMergeSquare(state, 'C', 4, 5)).toEqual([{ code: 'no_merge_partners' }]);
  });

  it('a mixed square never merges in the simulation; once all four are high it does', () => {
    const { state } = town();
    setZone(state.world, idx(state.world, 4, 5), ZoneType.R, 'medium');
    runMonths(state, 24);
    expect(zoneBuildings(state).every((b) => b.w === 1 && b.stage === 3)).toBe(true);
    setZone(state.world, idx(state.world, 4, 5), ZoneType.R, 'high');
    expect(monthsUntil(state, () => zoneBuildings(state).some((b) => b.w === 2), 60)).toBeLessThanOrEqual(60);
  });
});

describe('merge squares', () => {
  it('tries the four squares around a tile: as top-left, top-right, bottom-left, bottom-right corner', () => {
    expect(mergeSquares(5, 7)).toEqual([
      { x: 5, y: 7 },
      { x: 4, y: 7 },
      { x: 5, y: 6 },
      { x: 4, y: 6 },
    ]);
  });

  it('takes the first square that qualifies', () => {
    const { state, houses } = town(3, 2); // x 4..6, y 5..6
    const at = (x: number, y: number): ZoneBuilding => houses.find((b) => b.x === x && b.y === y)!;
    expect(findMergeSquare(state, at(5, 5))).toEqual({ x: 5, y: 5 });
    expect(findMergeSquare(state, at(6, 5))).toEqual({ x: 5, y: 5 }); // (6, 5) as top-left sticks out of the block
    expect(findMergeSquare(state, at(6, 6))).toEqual({ x: 5, y: 5 });
    expect(findMergeSquare(state, at(4, 6))).toEqual({ x: 4, y: 5 });
  });

  it('names what a square lacks: partners, desirability, demand, spare capacity', () => {
    const { state, houses } = town();
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual([]);
    expect(checkMergeSquare(state, 'C', 4, 5)).toEqual([{ code: 'no_merge_partners' }]);
    expect(checkMergeSquare(state, 'R', 5, 5)).toEqual([{ code: 'no_merge_partners' }]);

    setDesirability(state, G.levelThreshold.R.big - 4, 4, 5); // the average drops by 1 below the threshold
    setDesirability(state, G.levelThreshold.R.big, 5, 5, 1, 2);
    setDesirability(state, G.levelThreshold.R.big, 4, 6);
    pinDemand(state, { R: G.merge.minDemand - 1 });
    for (const g of state.stats.waterGrids) if (g.supply > 0) g.demand = g.supply - 1; // P4-02: the network's spare
    const extraWater = BALANCE.consumption.water.R.big - 4 * BALANCE.consumption.water.R[3];
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual([
      { code: 'low_desirability', value: G.levelThreshold.R.big - 1, required: G.levelThreshold.R.big },
      { code: 'low_demand', value: G.merge.minDemand - 1, required: G.merge.minDemand },
      { code: 'water_shortage', value: 1, required: extraWater },
    ]);

    houses[3]!.stage = 2;
    expect(checkMergeSquare(state, 'R', 4, 5)).toEqual([{ code: 'no_merge_partners' }]);
  });
});

describe('merging', () => {
  it('four stage-3 buildings in good conditions become one 2×2 site, active after mergeConstructionDays', () => {
    const { state, houses } = town();
    const ids = houses.map((b) => b.id);
    const powerBefore = state.stats.powerDemand;
    let merged: ZoneBuilding | undefined;
    const months = monthsUntil(state, () => (merged = zoneBuildings(state).find((b) => b.w === 2)) !== undefined, 48);
    expect(months).toBeLessThanOrEqual(48);
    if (!merged) throw new Error('no merge');
    expect(merged).toMatchObject({ kind: 'R', x: 4, y: 5, w: 2, h: 2, stage: 3, state: 'construction' });
    expect(merged.readyAt).toBe(merged.bornAt + B.mergeConstructionDays);
    expect(zoneBuildings(state)).toEqual([merged]);
    for (const id of ids) expect(state.buildingIndex.has(id)).toBe(false);
    for (const [x, y] of [[4, 5], [5, 5], [4, 6], [5, 6]] as const) {
      expect(state.world.building[idx(state.world, x, y)]).toBe(merged.id);
      expect(state.world.zone[idx(state.world, x, y)]).toBe(ZoneType.R);
    }
    // Under construction it houses nobody and draws nothing (the month-end recompute saw that).
    expect(computeStats(state).population).toBe(0);
    expect(state.stats.powerDemand).toBe(powerBefore - 4 * BALANCE.consumption.power.R[3]);

    runDays(state, merged.readyAt - state.tick);
    const done = runDays(state, 1);
    expect(merged.state).toBe('active');
    expect(eventsOf(done.events, 'buildingCompleted').map((e) => e.building.id)).toEqual([merged.id]);
    expect(computeStats(state).population).toBe(B.capacity.R.big);
    // Its consumption is booked at once, before the month-end recompute.
    expect(spareCapacity(state, 'power', merged)).toBe(placeableSpec('coal_plant').capacity - BALANCE.consumption.power.R.big - placeableSpec('water_pump').powerUse);
  });

  it('reports the merge: event with the merged ids, removed and added buildings', () => {
    const { state, houses } = town();
    const events = [];
    const removed: number[] = [];
    const added: number[] = [];
    for (let m = 0; m < 48 && !zoneBuildings(state).some((b) => b.w === 2); m++) {
      const out = runDays(state, BALANCE.time.daysPerMonth);
      events.push(...eventsOf(out.events, 'buildingMerged'));
      removed.push(...out.changes.buildingsRemoved);
      added.push(...out.changes.buildingsAdded);
    }
    const big = zoneBuildings(state).find((b) => b.w === 2)!;
    expect(events).toEqual([
      { kind: 'buildingMerged', building: { id: big.id, kind: 'R', x: 4, y: 5, w: 2, h: 2, stage: 3 }, merged: houses.map((b) => b.id) },
    ]);
    expect(removed.sort()).toEqual(houses.map((b) => b.id).sort());
    expect(added).toEqual([big.id]);
  });

  it('bulldozing one tile of a 2×2 removes the whole building; the zones stay', () => {
    const state = blankGame();
    const tower = lot(state, 4, 5, { stage: 3, w: 2, h: 2 });
    const { result, ctx } = run(state, { type: 'bulldoze', rect: { x: 5, y: 6, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(result.cost).toBe(BALANCE.money.demolish.buildingPerLevelTile * 3 * 4);
    expect(ctx.changes.buildingsRemoved).toEqual([tower.id]);
    expect(state.buildings).toEqual([]);
    for (const [x, y] of [[4, 5], [5, 5], [4, 6], [5, 6]] as const) {
      expect(state.world.building[idx(state.world, x, y)]).toBe(0);
      expect(state.world.zone[idx(state.world, x, y)]).toBe(ZoneType.R);
    }
  });

  it('a 2×2 without power and water is abandoned after six months (BALANCE §10)', () => {
    const state = blankGame();
    const tower = lot(state, 4, 5, { stage: 3, w: 2, h: 2 });
    pinDemand(state, { R: 100 });
    runMonths(state, 1); // evaluated once a month, at its top-left tile only
    expect(tower).toMatchObject({ state: 'active', troubleMonths: 1 });
    runMonths(state, BALANCE.zoneGrowth.troubleMonths.resource - 2);
    expect(tower).toMatchObject({ state: 'active', troubleMonths: BALANCE.zoneGrowth.troubleMonths.resource - 1 });
    runMonths(state, 1);
    expect(tower).toMatchObject({ state: 'abandoned', stage: 3, w: 2, troubleMonths: 0 });
  });
});
