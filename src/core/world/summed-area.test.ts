import { describe, expect, it } from 'vitest';
import { areaSum, squareSum, summedArea } from './summed-area.ts';

const W = 7;
const H = 5;
const cells = Array.from({ length: W * H }, (_, i) => (i * 37 + 11) % 13);

function bruteSum(x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) sum += cells[y * W + x]!;
  }
  return sum;
}

describe('summed-area tables', () => {
  const table = summedArea(W, H, cells);

  it('match a brute-force sum over every rectangle, clipped to the grid', () => {
    for (let y0 = -2; y0 < H + 1; y0++) {
      for (let y1 = y0; y1 < H + 2; y1++) {
        for (let x0 = -2; x0 < W + 1; x0++) {
          for (let x1 = x0; x1 < W + 2; x1++) expect(areaSum(table, x0, y0, x1, y1)).toBe(bruteSum(x0, y0, x1, y1));
        }
      }
    }
  });

  it('give 0 for empty or fully outside ranges; squares are centred on the tile', () => {
    expect(areaSum(table, 3, 2, 2, 2)).toBe(0);
    expect(areaSum(table, W, 0, W + 3, H - 1)).toBe(0);
    expect(areaSum(table, -5, -5, -1, H)).toBe(0);
    expect(squareSum(table, 3, 2, 0)).toBe(cells[2 * W + 3]);
    expect(squareSum(table, 0, 0, 1)).toBe(bruteSum(-1, -1, 1, 1));
    expect(squareSum(table, 3, 2, 10)).toBe(cells.reduce((a, b) => a + b, 0));
  });
});
