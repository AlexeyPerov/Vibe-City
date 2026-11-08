// Summed-area tables (2D prefix sums): the sum of a grid over any rectangle in O(1).
// Used by the fields system (T07) for "how many X within radius r" on every tile of the map.

/** Prefix sums of a `width × height` grid, stored as `(width + 1) × (height + 1)` with a zero first row and column. */
export interface SummedArea {
  readonly width: number;
  readonly height: number;
  readonly sums: Float64Array;
}

/** Builds the table of `cells` (row-major, `width × height`). */
export function summedArea(width: number, height: number, cells: ArrayLike<number>): SummedArea {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    const above = y * stride;
    const here = above + stride;
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += cells[y * width + x] ?? 0;
      sums[here + x + 1] = (sums[above + x + 1] ?? 0) + row;
    }
  }
  return { width, height, sums };
}

/** Sum over the tiles `x0..x1 × y0..y1` (inclusive), clipped to the grid; 0 when nothing is left. */
export function areaSum(table: SummedArea, x0: number, y0: number, x1: number, y1: number): number {
  const { width, height, sums } = table;
  const left = Math.max(0, x0);
  const top = Math.max(0, y0);
  const right = Math.min(width - 1, x1);
  const bottom = Math.min(height - 1, y1);
  if (left > right || top > bottom) return 0;
  const stride = width + 1;
  const a = top * stride;
  const b = (bottom + 1) * stride;
  return (sums[b + right + 1] ?? 0) - (sums[a + right + 1] ?? 0) - (sums[b + left] ?? 0) + (sums[a + left] ?? 0);
}

/** Sum over the square of Chebyshev radius `r` around `(x, y)` (side `2r + 1`), clipped to the grid. */
export function squareSum(table: SummedArea, x: number, y: number, r: number): number {
  return areaSum(table, x - r, y - r, x + r, y + r);
}
