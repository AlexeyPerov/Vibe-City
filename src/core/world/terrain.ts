// Terrain and water (GAME_DESIGN proto-5 §1, DECISIONS P5-D06): the one source of tile heights, water and slope for
// the rules, the simulation, the renderer and the autoplayer. A tile's height is its `elevation` (metres, AP-42); a
// tile is water when it lies below the map's one water level (`map.waterLevel`); the slope of a tile is the largest
// height difference to its side neighbours (AP-43). The map never changes after founding (answer В2 «а»: no
// terraforming), so nothing here is cached in the state.

import { BALANCE } from '../config/balance.ts';
import type { MapTerrain } from '../state.ts';
import type { TileIndex, TileRect } from '../types.ts';
import type { World } from './world.ts';

/** What the terrain functions read: the world's `elevation` layer and the map's water level. */
export interface TerrainView {
  readonly world: World;
  readonly map: Pick<MapTerrain, 'waterLevel'>;
}

/** Metres of height per world unit of the renderer (1 tile = 1 unit, an SC4 tile is 16 m; AP-42). */
export const METRES_PER_TILE = 16;

/** Height of tile (x, y) in metres; tiles off the map take the height of the nearest edge tile. */
export function heightAt(world: World, x: number, y: number): number {
  const cx = x < 0 ? 0 : x >= world.width ? world.width - 1 : x;
  const cy = y < 0 ? 0 : y >= world.height ? world.height - 1 : y;
  return world.elevation[cy * world.width + cx] ?? 0;
}

/** Whether tile `i` is water: its height is below the map's water level (DECISIONS P5-D06). */
export function isWaterTile(t: TerrainView, i: TileIndex): boolean {
  return (t.world.elevation[i] ?? 0) < t.map.waterLevel;
}

/** Whether the map has any water at all (a flat map never has). */
export function hasWater(t: TerrainView): boolean {
  if (t.map.waterLevel <= 0) return false;
  const { elevation } = t.world;
  for (let i = 0; i < elevation.length; i++) if ((elevation[i] ?? 0) < t.map.waterLevel) return true;
  return false;
}

/**
 * Surface height of tile `i`: its height, or the water level over water — what the eye and the slope rules see (a
 * shore tile is as steep as its rise over the water, not over the river bed).
 */
export function surfaceHeight(t: TerrainView, i: TileIndex): number {
  const h = t.world.elevation[i] ?? 0;
  return h < t.map.waterLevel ? t.map.waterLevel : h;
}

/**
 * Slope of tile (x, y): the largest surface height difference to a side neighbour on the map, in metres (AP-43;
 * water counts at its level).
 */
export function slopeAt(t: TerrainView, x: number, y: number): number {
  const { width, height } = t.world;
  const i = y * width + x;
  const h = surfaceHeight(t, i);
  let s = 0;
  if (x > 0) s = Math.max(s, Math.abs(h - surfaceHeight(t, i - 1)));
  if (x < width - 1) s = Math.max(s, Math.abs(h - surfaceHeight(t, i + 1)));
  if (y > 0) s = Math.max(s, Math.abs(h - surfaceHeight(t, i - width)));
  if (y < height - 1) s = Math.max(s, Math.abs(h - surfaceHeight(t, i + width)));
  return s;
}

/** Slope of tile index `i`. */
export function slopeOf(t: TerrainView, i: TileIndex): number {
  const x = i % t.world.width;
  return slopeAt(t, x, (i - x) / t.world.width);
}

/** Lowest and highest tile height under `rect` (clipped to the map; an empty rect gives 0, 0). */
export function footprintRange(world: World, rect: TileRect): { min: number; max: number } {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(world.width, rect.x + rect.w);
  const y1 = Math.min(world.height, rect.y + rect.h);
  let min = Infinity;
  let max = -Infinity;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const h = world.elevation[y * world.width + x] ?? 0;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  return min === Infinity ? { min: 0, max: 0 } : { min, max };
}

/** Height difference across `rect`: what the placement and lot rules limit (AP-43). */
export function footprintRise(world: World, rect: TileRect): number {
  const { min, max } = footprintRange(world, rect);
  return max - min;
}

/** Whether any tile of `rect` (clipped to the map) is water. */
export function rectHasWater(t: TerrainView, rect: TileRect): boolean {
  const { world } = t;
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(world.width, rect.x + rect.w);
  const y1 = Math.min(world.height, rect.y + rect.h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (isWaterTile(t, y * world.width + x)) return true;
  return false;
}

/**
 * Distance from every tile to the nearest water tile in tiles (8-neighbour steps, so a diagonal counts 1), capped at
 * `cap` (default 10: the reach of the water bonus of land value, BALANCE §13 P); water tiles are 0, and every tile is
 * `cap` on a map without water. Derived, never saved (GAME_DESIGN §11).
 */
export function waterDistance(t: TerrainView, cap = 10): Uint8Array {
  const { width, height } = t.world;
  const size = width * height;
  const out = new Uint8Array(size).fill(cap);
  const queue = new Int32Array(size);
  let tail = 0;
  for (let i = 0; i < size; i++) {
    if (isWaterTile(t, i)) {
      out[i] = 0;
      queue[tail++] = i;
    }
  }
  let head = 0;
  while (head < tail) {
    const i = queue[head++] ?? 0;
    const d = (out[i] ?? 0) + 1;
    if (d >= cap) continue;
    const x = i % width;
    const y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const j = ny * width + nx;
        if ((out[j] ?? 0) > d) {
          out[j] = d;
          queue[tail++] = j;
        }
      }
    }
  }
  return out;
}

/** The zoning price factor of a tile with slope `slope` (AP-43): ×(1 + slope / 8), at most ×2. */
export function zoneSlopeFactor(slope: number): number {
  const { zoneCostPer, zoneCostMax } = BALANCE.terrain.slope;
  return Math.min(zoneCostMax, 1 + slope / zoneCostPer);
}
