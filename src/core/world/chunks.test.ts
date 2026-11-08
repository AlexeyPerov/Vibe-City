import { describe, expect, it } from 'vitest';
import {
  CHUNK_SIZE,
  chunkColumns,
  chunkIdOf,
  chunkRect,
  chunkRows,
  chunksInRect,
  createDirtySet,
  isDirtyEmpty,
  markRectDirty,
  markTileDirty,
  mergeDirty,
} from './chunks.ts';
import { createWorld, idx } from './world.ts';

describe('chunks', () => {
  it('splits the map into 16×16 chunks', () => {
    const world = createWorld(64, 64);
    expect(CHUNK_SIZE).toBe(16);
    expect(chunkColumns(world)).toBe(4);
    expect(chunkRows(world)).toBe(4);
    expect(chunkIdOf(world, 0, 0)).toBe(0);
    expect(chunkIdOf(world, 15, 15)).toBe(0);
    expect(chunkIdOf(world, 16, 0)).toBe(1);
    expect(chunkIdOf(world, 0, 16)).toBe(4);
    expect(chunkIdOf(world, 63, 63)).toBe(15);
  });

  it('clips edge chunks of maps that are not a multiple of 16', () => {
    const world = createWorld(20, 20);
    expect(chunkColumns(world)).toBe(2);
    expect(chunkRect(world, 3)).toEqual({ x: 16, y: 16, w: 4, h: 4 });
  });

  it('lists chunks touched by a rectangle', () => {
    const world = createWorld(64, 64);
    expect(chunksInRect(world, { x: 14, y: 14, w: 4, h: 4 })).toEqual([0, 1, 4, 5]);
    expect(chunksInRect(world, { x: 0, y: 0, w: 16, h: 16 })).toEqual([0]);
    expect(chunksInRect(world, { x: 70, y: 0, w: 2, h: 2 })).toEqual([]);
  });

  it('tracks dirty tiles and their chunks per channel and merges sets', () => {
    const world = createWorld(64, 64);
    const a = createDirtySet();
    expect(isDirtyEmpty(a)).toBe(true);
    markTileDirty(a, world, 'roads', idx(world, 17, 3));
    expect([...a.tiles.roads]).toEqual([idx(world, 17, 3)]);
    expect([...a.chunks.roads]).toEqual([1]);
    expect(a.tiles.ground.size).toBe(0);

    const b = createDirtySet();
    markRectDirty(b, world, 'buildings', { x: 15, y: 15, w: 2, h: 2 });
    expect(b.tiles.buildings.size).toBe(4);
    expect([...b.chunks.buildings].sort((p, q) => p - q)).toEqual([0, 1, 4, 5]);

    mergeDirty(a, b);
    expect(a.tiles.buildings.size).toBe(4);
    expect(a.tiles.roads.size).toBe(1);
    expect(isDirtyEmpty(a)).toBe(false);
  });
});
