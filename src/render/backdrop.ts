// Land around the map (T18, D-45): the ground goes on past the map edge so the city does not hang
// in a void. Outside the map the meadow is muted and darker (it is not playable), a dark rim marks
// the map edge, and the land fades into the haze colour of the sky with distance; the highway runs
// on to the horizon. Clumps of trees along the edge are backdrop-forest.ts, the Babylon side and the
// composition backdrop-layer.ts. Everything is static and built once per world, without a shadow
// pass; the flat parts (land, highway, the trees' baked shadows) are drawn unlit — under the clamped
// sun lit ground shows its own colour anyway, so this only saves the lighting of most of the screen.
//
// The land lies a hair below the map ground (`LAND_Y`), so the highway pieces continued outside sit
// on top of it without z-fighting; the step is far below a pixel.

import { hash32 } from '../core/rng.ts';
import { outwardMask, RoadMask } from '../core/rules/roads.ts';
import { RoadType } from '../core/types.ts';
import type { World } from '../core/world/world.ts';
import type { MeshData, Rgb } from '../procgen/mesh-data.ts';
import { desaturate, hex, mix, shade } from '../procgen/palette.ts';
import { GRASS, GRASS_DRY, GRASS_LUSH, roadPieceMesh } from './chunks/ground.ts';
import { highwayPieceFor, roadPieceFor } from './chunks/road-pieces.ts';
import type { TerrainSampler } from './terrain/height-sampler.ts';
import { heightTint, waterColor } from './chunks/ground-terrain.ts';

/** Colour of the far distance: the land fades into it and the scene is cleared with it. */
export const HAZE: Rgb = hex(0xc6d5d9);
export const LAND_Y = -0.005;
/** Width of the dark rim just outside the map edge, tiles. */
export const RIM = 0.5;
const RIM_SHADE = 0.8;
/** The outside meadow: less saturated and darker than the playable grass. */
const OUTSIDE_DESATURATE = 0.32;
const OUTSIDE_SHADE = 0.93;
/** Clear land before the haze sets in, tiles past the edge. */
const HAZE_START = 3;
/** Meadow patches outside, tiles. */
const OUTSIDE_PATCH = 9;
/** Land grid: the fine step within this many tiles of the map edge, four times coarser beyond. */
const FINE_BAND = 32;

/** How far the land reaches past the map edge, tiles: beyond the screen at the farthest zoom. */
export function backdropMargin(width: number, height: number): number {
  return Math.max(96, Math.max(width, height));
}

/** Distance over which the land fades into the haze (after `HAZE_START`), tiles. */
export function hazeDistance(width: number, height: number): number {
  return Math.max(28, 0.7 * Math.max(width, height));
}

/** Grid step of the land mesh outside the map, tiles (the map sizes are multiples of it). */
function gridStep(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) / 32));
}

/** Distance from (x, z) to the map rectangle [0, width] × [0, height]; 0 inside. */
export function distanceOutside(width: number, height: number, x: number, z: number): number {
  const dx = Math.max(0, -x, x - width);
  const dz = Math.max(0, -z, z - height);
  return Math.hypot(dx, dz);
}

/** Share of the haze in a colour `d` tiles outside the map: 0 near the edge, 1 far away. */
export function hazeAmount(d: number, fade: number): number {
  const t = Math.min(1, Math.max(0, (d - HAZE_START) / fade));
  return t * t * (3 - 2 * t);
}

/** Distance past the edge where the haze is complete, tiles. */
export function hazeReach(fade: number): number {
  return HAZE_START + fade;
}

/** Smooth value noise in [0, 1) on a `period`-tile lattice (any real coordinates). */
export function valueNoise(seed: number, salt: number, period: number, x: number, z: number): number {
  const gx = x / period;
  const gz = z / period;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = smooth(gx - x0);
  const fz = smooth(gz - z0);
  const at = (ix: number, iz: number): number => hash32(seed, salt, ix, iz) / 0x1_0000_0000;
  const top = at(x0, z0) + (at(x0 + 1, z0) - at(x0, z0)) * fx;
  const bottom = at(x0, z0 + 1) + (at(x0 + 1, z0 + 1) - at(x0, z0 + 1)) * fx;
  return top + (bottom - top) * fz;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Colour of the outside land at (x, z), `d` tiles outside the map; `light` < 1 darkens it (baked shadow). */
export function landColor(seed: number, x: number, z: number, d: number, fade: number, light = 1): Rgb {
  const n = 0.25 + 0.5 * valueNoise(seed, 0xbacd, OUTSIDE_PATCH, x, z);
  const meadow = n < 0.5 ? mix(GRASS_LUSH, GRASS, n * 2) : mix(GRASS, GRASS_DRY, (n - 0.5) * 2);
  const grass = shade(desaturate(meadow, OUTSIDE_DESATURATE), OUTSIDE_SHADE * light);
  const rimmed = d < RIM ? shade(grass, RIM_SHADE + ((1 - RIM_SHADE) * d) / RIM) : grass;
  return mix(rimmed, HAZE, hazeAmount(d, fade));
}

/** Grid lines along one axis: fine near the map, coarse far out, the rim lines, the map edges. */
function axisLines(size: number, margin: number, step: number, everyTileNear = false): number[] {
  const lines = new Set<number>([-RIM, size + RIM]);
  for (let v = -margin; v <= size + margin; v += step) {
    const fine = v >= -FINE_BAND && v <= size + FINE_BAND;
    if (fine || (v + margin) % (step * 4) === 0) lines.add(v);
  }
  // On terrain the land must meet every tile corner along the edge, and follow the heights near it.
  if (everyTileNear) for (let v = -TERRAIN_BAND; v <= size + TERRAIN_BAND; v++) lines.add(v);
  return [...lines].sort((a, b) => a - b);
}

/** On terrain, the land within this many tiles of the map gets a line on every tile. */
const TERRAIN_BAND = 8;

/** Point of the map's edge nearest to (x, z): where the land outside takes its height from. */
function edgePoint(terrain: TerrainSampler, x: number, z: number): [number, number] {
  return [Math.min(terrain.width, Math.max(0, x)), Math.min(terrain.height, Math.max(0, z))];
}

/** Whether the map's edge tile nearest to (x, z) is water: the water goes on outside. */
function outsideWater(terrain: TerrainSampler, x: number, z: number): boolean {
  return terrain.hasWater && terrain.isWater(Math.floor(x), Math.floor(z));
}

/** Lifts every vertex of a backdrop mesh outside the map to the height of the map's edge nearest to it (P5-01). */
export function liftOutside(mesh: MeshData, terrain: TerrainSampler): void {
  const p = mesh.positions;
  for (let k = 0; k < p.length; k += 3) {
    const [ex, ez] = edgePoint(terrain, p[k]!, p[k + 2]!);
    p[k + 1] = p[k + 1]! + terrain.surfaceY(ex, ez);
  }
}

interface Highway {
  /** Edge tile the highway leaves the map from. */
  x: number;
  y: number;
  /** Step to the next tile outside. */
  dx: number;
  dy: number;
}

/**
 * Road tiles on the map edge that run on outside (P5-04, AP-52): a road that runs straight into the border is a
 * connection to SimNation and is drawn going on past the edge, like the highway (`outwardMask`).
 */
export function roadExits(world: World): Highway[] {
  const { width, height, road } = world;
  const out: Highway[] = [];
  const visit = (x: number, y: number): void => {
    if (road[y * width + x] !== RoadType.Road) return;
    const m = outwardMask(world, x, y);
    if (m & RoadMask.N) out.push({ x, y, dx: 0, dy: -1 });
    if (m & RoadMask.E) out.push({ x, y, dx: 1, dy: 0 });
    if (m & RoadMask.S) out.push({ x, y, dx: 0, dy: 1 });
    if (m & RoadMask.W) out.push({ x, y, dx: -1, dy: 0 });
  };
  for (let x = 0; x < width; x++) {
    visit(x, 0);
    if (height > 1) visit(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    visit(0, y);
    if (width > 1) visit(width - 1, y);
  }
  return out;
}

/** A key of the road exits: equal keys, equal outside roads (the backdrop is rebuilt when it changes). */
export function roadExitsKey(world: World): string {
  return roadExits(world)
    .map((e) => `${e.x},${e.y},${e.dx},${e.dy}`)
    .join('|');
}

/** Highway tiles on the map edge that run on outside (the highway crosses the whole map, D-30). */
export function highwayExits(world: World): Highway[] {
  const { width, height, road } = world;
  const isHighway = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && road[y * width + x] === RoadType.Highway;
  const out: Highway[] = [];
  for (let y = 0; y < height; y++) {
    if (isHighway(0, y) && (width === 1 || isHighway(1, y))) out.push({ x: 0, y, dx: -1, dy: 0 });
    if (isHighway(width - 1, y) && (width === 1 || isHighway(width - 2, y))) out.push({ x: width - 1, y, dx: 1, dy: 0 });
  }
  for (let x = 0; x < width; x++) {
    if (isHighway(x, 0) && (height === 1 || isHighway(x, 1))) out.push({ x, y: 0, dx: 0, dy: -1 });
    if (isHighway(x, height - 1) && (height === 1 || isHighway(x, height - 2))) out.push({ x, y: height - 1, dx: 0, dy: 1 });
  }
  return out;
}

/** The meadow: a shared-vertex grid (smooth colour fade) with the cells over the map left out. */
export function buildLand(world: World, seed: number, terrain: TerrainSampler | null = null): MeshData {
  const { width, height } = world;
  const margin = backdropMargin(width, height);
  const fade = hazeDistance(width, height);
  const xs = axisLines(width, margin, gridStep(width, height), terrain !== null);
  const zs = axisLines(height, margin, gridStep(width, height), terrain !== null);
  const nx = xs.length;
  const nz = zs.length;
  const cells: number[] = [];
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const inside = xs[i]! >= 0 && xs[i + 1]! <= width && zs[j]! >= 0 && zs[j + 1]! <= height;
      if (!inside) cells.push(i, j);
    }
  }
  const positions = new Float32Array(nx * nz * 3);
  const normals = new Float32Array(nx * nz * 3);
  const colors = new Float32Array(nx * nz * 4);
  const indices = new Uint32Array((cells.length / 2) * 6);
  for (let j = 0, v = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++, v++) {
      const x = xs[i]!;
      const z = zs[j]!;
      const d = distanceOutside(width, height, x, z);
      const c = terrain ? terrainLandColor(terrain, seed, x, z, d, fade) : landColor(seed, x, z, d, fade);
      positions[v * 3] = x;
      positions[v * 3 + 1] = LAND_Y;
      positions[v * 3 + 2] = z;
      normals[v * 3 + 1] = 1;
      colors.set([c[0], c[1], c[2], 1], v * 4);
    }
  }
  for (let c = 0, n = 0; c < cells.length; c += 2, n += 6) {
    const a = cells[c + 1]! * nx + cells[c]!;
    const b = a + 1;
    const d = a + nx;
    // Facing up in the MeshData winding (D-25): (a, b, c) with b along +X and c along +Z.
    indices.set([a, b, d, b, d + 1, d], n);
  }
  return { positions, normals, colors, indices };
}

/** Highway pieces from each map exit outwards until they have faded into the haze completely. */
/** Colour of the land outside a map with terrain: water past a water edge, the land tinted by its height else. */
function terrainLandColor(terrain: TerrainSampler, seed: number, x: number, z: number, d: number, fade: number): Rgb {
  if (outsideWater(terrain, x, z)) return mix(shade(waterColor(4), d < RIM ? RIM_SHADE + ((1 - RIM_SHADE) * d) / RIM : 1), HAZE, hazeAmount(d, fade));
  const [ex, ez] = edgePoint(terrain, x, z);
  const land = landColor(seed, x, z, d, fade);
  const tinted = heightTint(land, terrain.surfaceY(ex, ez), terrain);
  return mix(tinted, land, hazeAmount(d, fade));
}

export function buildOutsideHighway(world: World): MeshData {
  return buildOutside(world, highwayExits(world), RoadType.Highway);
}

/** Road pieces from each road to the edge outwards until they have faded into the haze (P5-04). */
export function buildOutsideRoads(world: World): MeshData {
  return buildOutside(world, roadExits(world), RoadType.Road);
}

function buildOutside(world: World, exits: readonly Highway[], type: RoadType): MeshData {
  const { width, height } = world;
  const fade = hazeDistance(width, height);
  const reach = Math.min(backdropMargin(width, height), Math.ceil(hazeReach(fade)));
  const parts: MeshData[] = [];
  for (const exit of exits) {
    const alongX = exit.dx !== 0;
    const mask = alongX ? RoadMask.E | RoadMask.W : RoadMask.N | RoadMask.S;
    const piece = roadPieceMesh(type, type === RoadType.Highway ? highwayPieceFor(mask, alongX) : roadPieceFor(mask));
    for (let k = 1; k <= reach; k++) {
      const ox = exit.x + exit.dx * k;
      const oz = exit.y + exit.dy * k;
      const positions = new Float32Array(piece.positions);
      const colors = new Float32Array(piece.colors);
      for (let q = 0; q < positions.length / 3; q++) {
        positions[q * 3] = positions[q * 3]! + ox;
        positions[q * 3 + 2] = positions[q * 3 + 2]! + oz;
        hazeColor(colors, q, hazeAmount(distanceOutside(width, height, positions[q * 3]!, positions[q * 3 + 2]!), fade));
      }
      parts.push({ positions, normals: piece.normals, colors, indices: piece.indices });
    }
  }
  return concat(parts);
}

/** Mixes the colour of vertex `q` towards the haze. */
export function hazeColor(colors: Float32Array, q: number, t: number): void {
  for (let ch = 0; ch < 3; ch++) colors[q * 4 + ch] = colors[q * 4 + ch]! + (HAZE[ch]! - colors[q * 4 + ch]!) * t;
}

/** One mesh of all `parts`, indices shifted. */
export function concat(parts: readonly MeshData[]): MeshData {
  let vertices = 0;
  let indexCount = 0;
  for (const m of parts) {
    vertices += m.positions.length / 3;
    indexCount += m.indices.length;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 4);
  const indices = new Uint32Array(indexCount);
  let v = 0;
  let n = 0;
  for (const m of parts) {
    positions.set(m.positions, v * 3);
    normals.set(m.normals, v * 3);
    colors.set(m.colors, v * 4);
    for (let k = 0; k < m.indices.length; k++) indices[n + k] = m.indices[k]! + v;
    v += m.positions.length / 3;
    n += m.indices.length;
  }
  return { positions, normals, colors, indices };
}
