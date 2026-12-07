// Flat helper quads on the terrain (P5-01): the hover frame and the tool previews are rectangles over tiles. On a
// map with terrain each rectangle is cut at the tile borders, and every piece becomes a plane fitted to the ground
// (or water) under its corners and lifted over every bump of the facets inside it, so the piece is never hidden in
// the ground; the helpers' depth offset does the rest. The scene registry lets helpers that know only their scene
// (the tool previews) find the terrain the renderer draws.

import type { Scene } from '@babylonjs/core/scene';
import type { TerrainSampler } from './height-sampler.ts';

/** A piece of a rectangle within one tile and the heights of its corners: (x0, z0), (x1, z0), (x1, z1), (x0, z1). */
export interface QuadPiece {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Corner heights (world units) of the fitted plane, lifted over the surface. */
  h: [number, number, number, number];
}

/** Calls `fn` for the parts of [x0, x1] × [z0, z1] in each tile it covers. */
export function splitByTiles(x0: number, z0: number, x1: number, z1: number, fn: (x0: number, z0: number, x1: number, z1: number) => void): void {
  for (let z = z0; z < z1 - 1e-9; ) {
    const zn = Math.min(z1, Math.floor(z + 1e-9) + 1);
    for (let x = x0; x < x1 - 1e-9; ) {
      const xn = Math.min(x1, Math.floor(x + 1e-9) + 1);
      fn(x, z, xn, zn);
      x = xn;
    }
    z = zn;
  }
}

/** The piece [x0, x1] × [z0, z1] (within one tile) as a plane over the terrain's surface. */
export function pieceOver(terrain: TerrainSampler, x0: number, z0: number, x1: number, z1: number): QuadPiece {
  const h00 = terrain.surfaceY(x0, z0);
  const h10 = terrain.surfaceY(x1, z0);
  const h11 = terrain.surfaceY(x1, z1);
  const h01 = terrain.surfaceY(x0, z1);
  // Least-squares plane through the four corners: h = c + a·s + b·t over s, t ∈ [0, 1].
  const a = (h10 - h00 + h11 - h01) / 2;
  const b = (h01 - h00 + h11 - h10) / 2;
  const c = (h00 + h10 + h11 + h01) / 4 - a / 2 - b / 2;
  // Lift it over every point of the surface where the facets bend: the corners, the edge middles, the centre and the
  // tile's own centre if it lies inside.
  let lift = 0;
  const check = (s: number, t: number): void => {
    const y = terrain.surfaceY(x0 + (x1 - x0) * s, z0 + (z1 - z0) * t);
    lift = Math.max(lift, y - (c + a * s + b * t));
  };
  for (const [s, t] of SAMPLES) check(s, t);
  const tx = Math.floor((x0 + x1) / 2) + 0.5;
  const tz = Math.floor((z0 + z1) / 2) + 0.5;
  if (tx > x0 && tx < x1 && tz > z0 && tz < z1) check((tx - x0) / (x1 - x0), (tz - z0) / (z1 - z0));
  const base = c + lift;
  return { x0, z0, x1, z1, h: [base, base + a, base + a + b, base + b] };
}

const SAMPLES: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0.5, 0],
  [1, 0.5],
  [0.5, 1],
  [0, 0.5],
  [0.5, 0.5],
];

/** The pieces of a rectangle over the terrain (one per tile it covers). */
export function piecesOver(terrain: TerrainSampler, x0: number, z0: number, x1: number, z1: number): QuadPiece[] {
  const out: QuadPiece[] = [];
  splitByTiles(x0, z0, x1, z1, (a, b, c, d) => out.push(pieceOver(terrain, a, b, c, d)));
  return out;
}

const sceneTerrain = new WeakMap<Scene, () => TerrainSampler | null>();

/** Registers where the helpers of `scene` find the terrain (the renderer: the current state's). */
export function setSceneTerrain(scene: Scene, terrain: () => TerrainSampler | null): void {
  sceneTerrain.set(scene, terrain);
}

/** The terrain registered for `scene`, `null` if none (a flat map counts as none for the helpers). */
export function sceneTerrainOf(scene: Scene): TerrainSampler | null {
  const t = sceneTerrain.get(scene)?.() ?? null;
  return t && !t.flat ? t : null;
}
