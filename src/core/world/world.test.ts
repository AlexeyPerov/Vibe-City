import { describe, expect, it } from 'vitest';
import { clipRect, createWorld, forEachInRect, idx, inBounds, LAYER_NAMES, xy } from './world.ts';

describe('world', () => {
  it('creates every layer with width × height cells and the declared array type', () => {
    const world = createWorld(5, 3);
    for (const name of LAYER_NAMES) expect(world[name].length).toBe(15);
    expect(world.building).toBeInstanceOf(Int32Array);
    expect(world.roadNet).toBeInstanceOf(Uint16Array);
    expect(world.zone).toBeInstanceOf(Uint8Array);
  });

  it('rejects invalid sizes', () => {
    expect(() => createWorld(0, 4)).toThrow(RangeError);
    expect(() => createWorld(4, 2.5)).toThrow(RangeError);
    expect(() => createWorld(257, 4)).toThrow(RangeError);
  });

  it('maps coordinates to indices and back (row-major)', () => {
    const world = createWorld(7, 4);
    expect(idx(world, 0, 0)).toBe(0);
    expect(idx(world, 6, 0)).toBe(6);
    expect(idx(world, 0, 1)).toBe(7);
    for (let i = 0; i < 28; i++) {
      const { x, y } = xy(world, i);
      expect(idx(world, x, y)).toBe(i);
    }
  });

  it('checks bounds, including non-integer coordinates', () => {
    const world = createWorld(4, 3);
    expect(inBounds(world, 0, 0)).toBe(true);
    expect(inBounds(world, 3, 2)).toBe(true);
    expect(inBounds(world, 4, 2)).toBe(false);
    expect(inBounds(world, -1, 0)).toBe(false);
    expect(inBounds(world, 1.5, 1)).toBe(false);
  });

  it('clips rectangles to the map', () => {
    const world = createWorld(10, 10);
    expect(clipRect(world, { x: -2, y: 8, w: 5, h: 5 })).toEqual({ x: 0, y: 8, w: 3, h: 2 });
    expect(clipRect(world, { x: 10, y: 0, w: 2, h: 2 })).toBeNull();
    expect(clipRect(world, { x: 1, y: 1, w: 0, h: 3 })).toBeNull();
  });

  it('visits rectangle tiles row by row, skipping out-of-bounds ones', () => {
    const world = createWorld(4, 4);
    const visited: number[][] = [];
    forEachInRect(world, { x: 2, y: 2, w: 3, h: 3 }, (i, x, y) => visited.push([i, x, y]));
    expect(visited).toEqual([
      [10, 2, 2],
      [11, 3, 2],
      [14, 2, 3],
      [15, 3, 3],
    ]);
  });
});
