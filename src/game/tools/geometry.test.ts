import { describe, expect, it } from 'vitest';
import type { TileCoord } from '../../core/types.ts';
import { boundsOf, lPath, pathTileIndices, rectFromCorners, rectTileIndices } from './geometry.ts';

const xy = (path: TileCoord[]): string[] => path.map((t) => `${t.x},${t.y}`);

/** Every step moves to a 4-neighbour. */
function isContinuous(path: TileCoord[]): boolean {
  return path.every((t, i) => i === 0 || Math.abs(t.x - path[i - 1]!.x) + Math.abs(t.y - path[i - 1]!.y) === 1);
}

describe('lPath', () => {
  it('goes along the longer axis first (x), then turns', () => {
    const path = lPath({ x: 2, y: 3 }, { x: 6, y: 5 });
    expect(xy(path)).toEqual(['2,3', '3,3', '4,3', '5,3', '6,3', '6,4', '6,5']);
    expect(isContinuous(path)).toBe(true);
  });

  it('goes along the longer axis first (y), then turns', () => {
    const path = lPath({ x: 2, y: 3 }, { x: 4, y: 8 });
    expect(xy(path)).toEqual(['2,3', '2,4', '2,5', '2,6', '2,7', '2,8', '3,8', '4,8']);
    expect(isContinuous(path)).toBe(true);
  });

  it('swaps the axis order with Shift', () => {
    expect(xy(lPath({ x: 2, y: 3 }, { x: 6, y: 5 }, true))).toEqual(['2,3', '2,4', '2,5', '3,5', '4,5', '5,5', '6,5']);
    expect(xy(lPath({ x: 2, y: 3 }, { x: 4, y: 8 }, true))).toEqual(['2,3', '3,3', '4,3', '4,4', '4,5', '4,6', '4,7', '4,8']);
  });

  it('works in every direction', () => {
    const path = lPath({ x: 6, y: 5 }, { x: 2, y: 3 });
    expect(xy(path)).toEqual(['6,5', '5,5', '4,5', '3,5', '2,5', '2,4', '2,3']);
    const up = lPath({ x: 4, y: 8 }, { x: 3, y: 2 });
    expect(xy(up)).toEqual(['4,8', '4,7', '4,6', '4,5', '4,4', '4,3', '4,2', '3,2']);
    for (const [a, b] of [
      [{ x: 0, y: 0 }, { x: 5, y: -4 }],
      [{ x: 5, y: 5 }, { x: -2, y: 9 }],
    ] as const) {
      const p = lPath(a, b);
      expect(p[0]).toEqual(a);
      expect(p.at(-1)).toEqual(b);
      expect(p).toHaveLength(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + 1);
      expect(isContinuous(p)).toBe(true);
    }
  });

  it('starts along x on a diagonal tie', () => {
    expect(xy(lPath({ x: 0, y: 0 }, { x: 2, y: 2 }))).toEqual(['0,0', '1,0', '2,0', '2,1', '2,2']);
    expect(xy(lPath({ x: 0, y: 0 }, { x: 2, y: 2 }, true))).toEqual(['0,0', '0,1', '0,2', '1,2', '2,2']);
  });

  it('degenerates to one tile for a click', () => {
    expect(xy(lPath({ x: 7, y: 7 }, { x: 7, y: 7 }))).toEqual(['7,7']);
    expect(xy(lPath({ x: 7, y: 7 }, { x: 7, y: 7 }, true))).toEqual(['7,7']);
  });

  it('is a straight line when one offset is zero, whatever Shift says', () => {
    const straight = ['3,1', '4,1', '5,1', '6,1'];
    expect(xy(lPath({ x: 3, y: 1 }, { x: 6, y: 1 }))).toEqual(straight);
    expect(xy(lPath({ x: 3, y: 1 }, { x: 6, y: 1 }, true))).toEqual(straight);
    expect(xy(lPath({ x: 3, y: 4 }, { x: 3, y: 1 }, true))).toEqual(['3,4', '3,3', '3,2', '3,1']);
  });

  it('does not alias the input tiles', () => {
    const from = { x: 1, y: 1 };
    const path = lPath(from, { x: 3, y: 1 });
    path[0]!.x = 99;
    expect(from.x).toBe(1);
  });
});

describe('rectFromCorners', () => {
  const expected = { x: 2, y: 3, w: 4, h: 3 };

  it('normalises a drag in any direction to the same rectangle', () => {
    expect(rectFromCorners({ x: 2, y: 3 }, { x: 5, y: 5 })).toEqual(expected); // down-right
    expect(rectFromCorners({ x: 5, y: 5 }, { x: 2, y: 3 })).toEqual(expected); // up-left
    expect(rectFromCorners({ x: 5, y: 3 }, { x: 2, y: 5 })).toEqual(expected); // down-left
    expect(rectFromCorners({ x: 2, y: 5 }, { x: 5, y: 3 })).toEqual(expected); // up-right
  });

  it('gives one tile for a click and a one-wide strip for a straight drag', () => {
    expect(rectFromCorners({ x: 4, y: 4 }, { x: 4, y: 4 })).toEqual({ x: 4, y: 4, w: 1, h: 1 });
    expect(rectFromCorners({ x: 9, y: 4 }, { x: 4, y: 4 })).toEqual({ x: 4, y: 4, w: 6, h: 1 });
    expect(rectFromCorners({ x: 4, y: 0 }, { x: 4, y: 2 })).toEqual({ x: 4, y: 0, w: 1, h: 3 });
  });
});

describe('tile lists', () => {
  it('lists the in-bounds tiles of a rect row by row', () => {
    expect(rectTileIndices(4, 4, { x: 1, y: 1, w: 2, h: 2 })).toEqual([5, 6, 9, 10]);
    expect(rectTileIndices(4, 4, { x: 3, y: 3, w: 2, h: 2 })).toEqual([15]);
    expect(rectTileIndices(4, 4, { x: 5, y: 0, w: 2, h: 2 })).toEqual([]);
  });

  it('lists the in-bounds tiles of a path once each', () => {
    expect(pathTileIndices(4, 4, [{ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 0 }])).toEqual([0, 1]);
  });

  it('bounds a list of tiles', () => {
    expect(boundsOf([{ x: 3, y: 1 }, { x: 1, y: 4 }])).toEqual({ x: 1, y: 1, w: 3, h: 4 });
    expect(boundsOf([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});
