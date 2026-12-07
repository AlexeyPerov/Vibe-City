import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import {
  footprintRange,
  footprintRise,
  hasWater,
  heightAt,
  isWaterTile,
  rectHasWater,
  slopeAt,
  surfaceHeight,
  waterDistance,
  zoneSlopeFactor,
  type TerrainView,
} from './terrain.ts';
import { createWorld } from './world.ts';

/** A 6×4 map from rows of heights and a water level. */
function terrain(rows: number[][], waterLevel: number): TerrainView {
  const world = createWorld(rows[0]!.length, rows.length);
  rows.forEach((row, y) => row.forEach((h, x) => (world.elevation[y * world.width + x] = h)));
  return { world, map: { waterLevel } };
}

describe('terrain (P5-01, GAME_DESIGN proto-5 §1, AP-42, AP-43)', () => {
  const t = terrain(
    [
      [10, 10, 12, 20, 30, 30],
      [5, 10, 12, 20, 30, 31],
      [5, 5, 12, 18, 26, 30],
      [5, 5, 10, 14, 22, 28],
    ],
    8,
  );

  it('height of a tile, the edge tile off the map; water below the level, its surface at the level', () => {
    expect(heightAt(t.world, 3, 1)).toBe(20);
    expect(heightAt(t.world, -4, 0)).toBe(10);
    expect(heightAt(t.world, 9, 9)).toBe(28);
    expect(isWaterTile(t, 6)).toBe(true); // (0, 1) at 5
    expect(isWaterTile(t, 1)).toBe(false);
    expect(surfaceHeight(t, 6)).toBe(8);
    expect(surfaceHeight(t, 3)).toBe(20);
    expect(hasWater(t)).toBe(true);
    expect(hasWater({ world: t.world, map: { waterLevel: 0 } })).toBe(false);
  });

  it('slope: the largest step to a side neighbour, water at its level (a shore rises over the water, not the bed)', () => {
    expect(slopeAt(t, 3, 1)).toBe(10); // 20 → 30 east
    expect(slopeAt(t, 1, 1)).toBe(2); // 10 next to water at 8 (bed 5): 2
    expect(slopeAt(t, 0, 3)).toBe(0); // water among water
    expect(slopeAt(t, 5, 0)).toBe(1);
  });

  it('footprint range and rise; water in a rect; distance to water in 8-neighbour steps, capped', () => {
    expect(footprintRange(t.world, { x: 2, y: 0, w: 2, h: 2 })).toEqual({ min: 12, max: 20 });
    expect(footprintRise(t.world, { x: 4, y: 0, w: 2, h: 2 })).toBe(1);
    expect(footprintRange(t.world, { x: 9, y: 9, w: 2, h: 2 })).toEqual({ min: 0, max: 0 });
    expect(rectHasWater(t, { x: 1, y: 1, w: 2, h: 2 })).toBe(true);
    expect(rectHasWater(t, { x: 2, y: 0, w: 4, h: 4 })).toBe(false);
    const d = waterDistance(t, 3);
    expect(d[6]).toBe(0);
    expect(d[1]).toBe(1); // (1, 0) touches (0, 1) diagonally
    expect(d[2]).toBe(2);
    expect(d[5]).toBe(3); // capped
    expect(waterDistance({ world: t.world, map: { waterLevel: 0 } })[0]).toBe(10);
  });

  it('zoning price on a slope: ×(1 + slope / 8), at most ×2', () => {
    const { zoneCostPer, zoneCostMax } = BALANCE.terrain.slope;
    expect(zoneSlopeFactor(0)).toBe(1);
    expect(zoneSlopeFactor(4)).toBe(1 + 4 / zoneCostPer);
    expect(zoneSlopeFactor(8)).toBe(2);
    expect(zoneSlopeFactor(20)).toBe(zoneCostMax);
  });
});
