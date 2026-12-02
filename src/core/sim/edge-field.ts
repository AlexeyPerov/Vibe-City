// Fields that fall off from a footprint's edge (GAME_DESIGN proto-3 §8–§9, P3-08; BALANCE §17, §24): air
// pollution (air.ts) and the Res / Com effects of parks (parks.ts) put their full strength on every tile of the
// footprint and fall linearly to 0 at their radius from its edge — Euclidean between tile centres, so the tile
// next to the footprint is 1 away and the tile `radius` away gets nothing. Pure numbers, no state.

import type { Building } from '../world/buildings.ts';

type Rect = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/**
 * The share of a source a tile gets, by offset from the footprint's top-left tile: 1 on the footprint,
 * `1 − d / radius` within the radius (d: Euclidean from the nearest footprint tile, tile centres), `NaN` beyond.
 * Kept per (w, h, radius): a city has a handful of source shapes and a recompute stamps thousands of sources.
 */
interface Kernel {
  reach: number;
  /** Row length: `w + 2 · reach`. */
  cols: number;
  falloff: Float64Array;
}

const kernels = new Map<string, Kernel>();

/** Distance from tile offset `o` to the span [0, size − 1] of a footprint, in whole tiles (0 inside). */
function gap(o: number, size: number): number {
  return o < 0 ? -o : o > size - 1 ? o - (size - 1) : 0;
}

/** The share of a source of radius `radius` at `d` tiles from its footprint (0 on it): 1, linear, 0 at the radius. */
export function edgeFalloff(d: number, radius: number): number {
  if (d <= 0) return 1;
  return d >= radius ? 0 : 1 - d / radius;
}

export function kernelOf(w: number, h: number, radius: number): Kernel {
  const key = `${w},${h},${radius}`;
  const known = kernels.get(key);
  if (known) return known;
  const reach = Math.max(0, Math.ceil(radius) - 1);
  const cols = w + 2 * reach;
  const rows = h + 2 * reach;
  const falloff = new Float64Array(cols * rows);
  for (let oy = -reach; oy < h + reach; oy++) {
    const dy = gap(oy, h);
    for (let ox = -reach; ox < w + reach; ox++) {
      const dx = gap(ox, w);
      const share = edgeFalloff(Math.sqrt(dx * dx + dy * dy), radius);
      falloff[(oy + reach) * cols + ox + reach] = share > 0 ? share : Number.NaN;
    }
  }
  const kernel = { reach, cols, falloff };
  kernels.set(key, kernel);
  return kernel;
}

/**
 * Adds `strength · share` of one source (a footprint and its radius from the edge) to every tile of `acc` (one
 * value per tile of a `width × height` map) it reaches. Air and the Res / Com effects of parks (parks.ts) stamp
 * through it; so does a placement preview (`placement-effects.ts`).
 */
export function stampEdgeSource(
  width: number,
  height: number,
  acc: Float64Array,
  b: Rect,
  strength: number,
  radius: number,
): void {
  if (strength === 0) return;
  const { reach, cols, falloff } = kernelOf(b.w, b.h, radius);
  const y0 = Math.max(0, b.y - reach);
  const y1 = Math.min(height - 1, b.y + b.h - 1 + reach);
  const x0 = Math.max(0, b.x - reach);
  const x1 = Math.min(width - 1, b.x + b.w - 1 + reach);
  for (let y = y0; y <= y1; y++) {
    const row = (y - b.y + reach) * cols + reach - b.x;
    for (let x = x0; x <= x1; x++) {
      const k = falloff[row + x]!;
      if (k !== k) continue; // NaN: out of reach
      const i = y * width + x;
      acc[i] = (acc[i] ?? 0) + strength * k;
    }
  }
}

/** The tiles a source may reach, clipped to the map: inclusive column and row ranges. */
export function edgeSourceBox(
  b: Rect,
  radius: number,
  width: number,
  height: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const reach = Math.max(0, Math.ceil(radius) - 1);
  return {
    x0: Math.max(0, b.x - reach),
    y0: Math.max(0, b.y - reach),
    x1: Math.min(width - 1, b.x + b.w - 1 + reach),
    y1: Math.min(height - 1, b.y + b.h - 1 + reach),
  };
}

/**
 * Euclidean distance from tile (x, y) to the nearest tile of the footprint, between tile centres: 0 on it, 1 next
 * to it, √2 diagonally next to a corner — what `edgeFalloff` measures.
 */
export function edgeDistance(b: Rect, x: number, y: number): number {
  const right = b.x + b.w - 1;
  const bottom = b.y + b.h - 1;
  const dx = x < b.x ? b.x - x : x > right ? x - right : 0;
  const dy = y < b.y ? b.y - y : y > bottom ? y - bottom : 0;
  return dx === 0 || dy === 0 ? dx + dy : Math.sqrt(dx * dx + dy * dy);
}

/**
 * Fractions `d / radius` of a source with a strength at its edge (water pollution, P4-04: the treatment plant is
 * −300 on its footprint and −250 at 48 tiles), by offset from the footprint's top-left tile: 0 on the footprint,
 * `d / radius` up to and including the radius, `NaN` beyond. The tile exactly `radius` away still gets the edge
 * strength; the next one nothing (BALANCE §17 P).
 */
const edgeKernels = new Map<string, Kernel>();

function edgeKernelOf(w: number, h: number, radius: number): Kernel {
  const key = `${w},${h},${radius}`;
  const known = edgeKernels.get(key);
  if (known) return known;
  const reach = Math.max(0, Math.floor(radius));
  const cols = w + 2 * reach;
  const rows = h + 2 * reach;
  const falloff = new Float64Array(cols * rows);
  for (let oy = -reach; oy < h + reach; oy++) {
    const dy = gap(oy, h);
    for (let ox = -reach; ox < w + reach; ox++) {
      const dx = gap(ox, w);
      const d = Math.sqrt(dx * dx + dy * dy);
      falloff[(oy + reach) * cols + ox + reach] = d === 0 ? 0 : d <= radius ? d / radius : Number.NaN;
    }
  }
  const kernel = { reach, cols, falloff };
  edgeKernels.set(key, kernel);
  return kernel;
}

/** The value of a source at `d` tiles from its footprint: `strength` on it, linear to `edge` at the radius, 0 beyond. */
export function edgeValue(d: number, strength: number, edge: number, radius: number): number {
  if (d <= 0) return strength;
  if (d > radius) return 0;
  return strength + ((edge - strength) * d) / radius;
}

/**
 * `stampEdgeSource` with a strength `edge` at the radius (P4-04): `strength` on the footprint, linear to `edge` at
 * `radius` tiles from its edge, nothing beyond. With `edge` 0 it is `stampEdgeSource` itself — air and parks are
 * stamped exactly as before.
 */
export function stampEdgeSourceTo(
  width: number,
  height: number,
  acc: Float64Array,
  b: Rect,
  strength: number,
  edge: number,
  radius: number,
): void {
  if (edge === 0) {
    stampEdgeSource(width, height, acc, b, strength, radius);
    return;
  }
  const { reach, cols, falloff } = edgeKernelOf(b.w, b.h, radius);
  const y0 = Math.max(0, b.y - reach);
  const y1 = Math.min(height - 1, b.y + b.h - 1 + reach);
  const x0 = Math.max(0, b.x - reach);
  const x1 = Math.min(width - 1, b.x + b.w - 1 + reach);
  const slope = edge - strength;
  for (let y = y0; y <= y1; y++) {
    const row = (y - b.y + reach) * cols + reach - b.x;
    for (let x = x0; x <= x1; x++) {
      const t = falloff[row + x]!;
      if (t !== t) continue; // NaN: out of reach
      const i = y * width + x;
      acc[i] = (acc[i] ?? 0) + strength + slope * t;
    }
  }
}

/** The tiles a source with an edge strength may reach (`stampEdgeSourceTo`), clipped to the map. */
export function edgeSourceBoxTo(b: Rect, edge: number, radius: number, width: number, height: number): { x0: number; y0: number; x1: number; y1: number } {
  if (edge === 0) return edgeSourceBox(b, radius, width, height);
  const reach = Math.max(0, Math.floor(radius));
  return {
    x0: Math.max(0, b.x - reach),
    y0: Math.max(0, b.y - reach),
    x1: Math.min(width - 1, b.x + b.w - 1 + reach),
    y1: Math.min(height - 1, b.y + b.h - 1 + reach),
  };
}

/**
 * `stampEdgeSourceTo` into whole units of `1 / scale` (water pollution keeps its field in milli-units, P4-04): every
 * tile gets `sign · round(value · scale)`, so stamping a source and stamping it again with `sign` −1 leaves the field
 * exactly as it was, whatever the order — an incremental field equals one built from scratch.
 */
export function stampEdgeSourceScaled(
  width: number,
  height: number,
  acc: Int32Array,
  b: Rect,
  strength: number,
  edge: number,
  radius: number,
  scale: number,
  sign: 1 | -1,
): void {
  if (strength === 0 && edge === 0) return;
  const plain = edge === 0;
  const { reach, cols, falloff } = plain ? kernelOf(b.w, b.h, radius) : edgeKernelOf(b.w, b.h, radius);
  const y0 = Math.max(0, b.y - reach);
  const y1 = Math.min(height - 1, b.y + b.h - 1 + reach);
  const x0 = Math.max(0, b.x - reach);
  const x1 = Math.min(width - 1, b.x + b.w - 1 + reach);
  const slope = edge - strength;
  for (let y = y0; y <= y1; y++) {
    const row = (y - b.y + reach) * cols + reach - b.x;
    for (let x = x0; x <= x1; x++) {
      const k = falloff[row + x]!;
      if (k !== k) continue; // NaN: out of reach
      const value = plain ? strength * k : strength + slope * k;
      const i = y * width + x;
      acc[i] = (acc[i] ?? 0) + sign * Math.round(value * scale);
    }
  }
}
