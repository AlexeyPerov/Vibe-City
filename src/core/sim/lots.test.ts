import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { DensityCode, RoadType, ZoneType, type ZoneDensity, type ZoneKey } from '../types.ts';
import { setZone } from '../world/density.ts';
import { idx } from '../world/world.ts';
import { rebuildBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { findLot, growthLot, isLotSize, lotFacing, roadsAlong, spawnLot } from './lots.ts';
import { recomputeRoadNetwork } from '../rules/roads.ts';

/** Zones the rect at `density` (no buildings), without the commands' checks. */
function zone(state: GameState, kind: ZoneKey, x: number, y: number, w: number, h: number, density: ZoneDensity = 'high'): void {
  for (let ty = y; ty < y + h; ty++) for (let tx = x; tx < x + w; tx++) setZone(state.world, idx(state.world, tx, ty), ZoneType[kind], density);
}

/** A road along row `y` from `x0` to `x1`, or along column `x` (`column`). */
function road(state: GameState, from: { x: number; y: number }, to: { x: number; y: number }): void {
  const { world } = state;
  for (let y = Math.min(from.y, to.y); y <= Math.max(from.y, to.y); y++) {
    for (let x = Math.min(from.x, to.x); x <= Math.max(from.x, to.x); x++) world.road[idx(world, x, y)] = RoadType.Road;
  }
  recomputeRoadNetwork(world);
}

describe('lots (P5-02, GAME_DESIGN proto-5 §3, DECISIONS P5-D08)', () => {
  it('a new lot touches the road with its front: the side with the most road tiles', () => {
    const state = blankGame();
    // R block south of the highway (row 4): rows 5..10.
    zone(state, 'R', 2, HIGHWAY_ROW + 1, 6, 6, 'low');
    const lot = spawnLot(state, 'R', idx(state.world, 4, HIGHWAY_ROW + 2))!;
    expect(lot).toMatchObject({ x: 4, y: HIGHWAY_ROW + 1, w: 1, h: 3, facing: 0 });
    expect(roadsAlong(state.world, lot, lot.facing)).toBe(1);
    // A tile 4 deep has no lot of a stage-1 size touching the road.
    expect(spawnLot(state, 'R', idx(state.world, 4, HIGHWAY_ROW + 4))).toBeNull();
    // A road along column 1 makes the west side a front too: a turned lot faces it.
    road(state, { x: 1, y: HIGHWAY_ROW + 1 }, { x: 1, y: 12 });
    const west = spawnLot(state, 'R', idx(state.world, 2, HIGHWAY_ROW + 4))!;
    expect(west).toMatchObject({ facing: 3, h: 1 });
    expect(west.x).toBe(2);
    expect(lotFacing(state.world, { x: 2, y: 2, w: 1, h: 1 })).toBe(null);
  });

  it('industry touches a road with any side and keeps within 8 tiles of depth; R/C face it with their width', () => {
    const state = blankGame();
    zone(state, 'I', 2, HIGHWAY_ROW + 1, 8, 8, 'high');
    const lot = spawnLot(state, 'I', idx(state.world, 3, HIGHWAY_ROW + 2))!;
    expect(lot).not.toBeNull();
    expect(Math.max(lot.w, lot.h)).toBeLessThanOrEqual(BALANCE.catalogRanges.lots.industryDepth);
    expect(roadsAlong(state.world, lot, lot.facing)).toBeGreaterThan(0);
    expect(isLotSize('R', 1, { w: 1, h: 3, facing: 0 })).toBe(true);
    expect(isLotSize('R', 1, { w: 3, h: 1, facing: 0 })).toBe(false);
    expect(isLotSize('R', 1, { w: 3, h: 1, facing: 1 })).toBe(true);
  });

  it('a farm only on a piece of I low density of at least 4×4 at a road', () => {
    const state = blankGame();
    zone(state, 'I', 2, HIGHWAY_ROW + 1, 3, 6, 'low');
    expect(spawnLot(state, 'I', idx(state.world, 3, HIGHWAY_ROW + 1))).toBeNull();
    zone(state, 'I', 2, HIGHWAY_ROW + 1, 6, 6, 'low');
    const farm = spawnLot(state, 'I', idx(state.world, 3, HIGHWAY_ROW + 1))!;
    expect(farm.w).toBeGreaterThanOrEqual(4);
    expect(farm.h).toBeGreaterThanOrEqual(4);
    // The same piece at medium density grows industry, not a farm.
    zone(state, 'I', 12, HIGHWAY_ROW + 1, 3, 3, 'medium');
    expect(spawnLot(state, 'I', idx(state.world, 12, HIGHWAY_ROW + 1))).toMatchObject({ w: 3, h: 3 });
  });

  it('a lot rising over 6 m is not built; over 4 m it holds stage 5 at most (AP-43)', () => {
    const state = blankGame();
    zone(state, 'R', 2, HIGHWAY_ROW + 1, 4, 4, 'high');
    const { world } = state;
    world.elevation[idx(world, 2, HIGHWAY_ROW + 3)] = 7;
    // The deep tile is 7 m up: no 1×3 lot over it, a 1×2 still fits.
    expect(spawnLot(state, 'R', idx(world, 2, HIGHWAY_ROW + 1))).toMatchObject({ w: 1, h: 2 });
    world.elevation[idx(world, 2, HIGHWAY_ROW + 3)] = 5;
    const anchor = { x: 2, y: HIGHWAY_ROW + 1, w: 1, h: 3 };
    expect(findLot(state, 'R', 5, { ...anchor, w: 2 }, () => true)).not.toBeNull();
    expect(findLot(state, 'R', 6, { ...anchor, w: 3 }, () => true)).toBeNull();
  });

  it('a growing building takes a larger lot over neighbours of its zone below the new stage, never over one at it', () => {
    const state = blankGame({ funds: 100_000 });
    zone(state, 'R', 2, HIGHWAY_ROW + 1, 6, 3, 'medium');
    const a = stampBuilding(state, { x: 2, y: HIGHWAY_ROW + 1, w: 1, h: 3, stage: 3 }) as ZoneBuilding;
    const b = stampBuilding(state, { x: 3, y: HIGHWAY_ROW + 1, w: 1, h: 3, stage: 2 }) as ZoneBuilding;
    a.facing = 0;
    b.facing = 0;
    const plan = growthLot(state, a, 4)!;
    expect(plan).toMatchObject({ inPlace: false, absorbed: [b.id], lot: { x: 2, y: HIGHWAY_ROW + 1, w: 2, h: 3, facing: 0 } });
    // Stage 2 → 3 takes the largest lot it can (a 2×3 over the empty tiles east of it, not over `a` at stage 3)…
    expect(growthLot(state, b, 3)).toMatchObject({ inPlace: false, absorbed: [], lot: { x: 3, w: 2, h: 3 } });
    // …and stays in place when its neighbours leave no room: 1×3 is a stage-3 size.
    zone(state, 'C', 4, HIGHWAY_ROW + 1, 4, 3, 'medium');
    expect(growthLot(state, b, 3)).toMatchObject({ inPlace: true, absorbed: [] });
    zone(state, 'R', 4, HIGHWAY_ROW + 1, 4, 3, 'medium');
    // A neighbour already at the new stage is no room (the lot may take only buildings below it).
    b.stage = 4;
    expect(growthLot(state, a, 4)).toBeNull();
    // The rebuild replaces both with one construction site of stage 4, as old as `a`, waste carried over.
    b.stage = 2;
    a.waste = 3;
    b.waste = 4;
    const ctx = newContext();
    const rebuilt = rebuildBuilding(state, ctx, a, growthLot(state, a, 4)!, { power: 0, water: 0 });
    expect(rebuilt).toMatchObject({ stage: 4, w: 2, h: 3, state: 'construction', bornAt: a.bornAt, waste: 7, facing: 0 });
    expect(state.buildingIndex.has(a.id) || state.buildingIndex.has(b.id)).toBe(false);
    expect(ctx.events).toContainEqual(expect.objectContaining({ kind: 'buildingRebuilt', from: 3, replaced: [a.id, b.id] }));
    expect(state.world.density[idx(state.world, 3, HIGHWAY_ROW + 1)]).toBe(DensityCode.medium);
  });
});
