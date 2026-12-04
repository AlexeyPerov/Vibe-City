// World model: a set of typed-array layers of length width × height (D-13).
// Plain object + functions; the layers are the single source of truth for render and UI.

import type { TileCoord, TileIndex, TileRect } from '../types.ts';

/** Layer name → array type. Order here is the canonical order for hashing and saves. */
export const LAYER_TYPES = {
  // Base layers.
  zone: Uint8Array,
  road: Uint8Array,
  building: Int32Array,
  tree: Uint8Array,
  /** Proto-2: `DensityCode` of R/C/I tiles, 0 (`none`) everywhere else (density.ts keeps it in step with `zone`). */
  density: Uint8Array,
  /**
   * Proto-4 (P4-00): 1 on a power line tile (`PowerLineCode`), 0 elsewhere. A line lies only on land without a road,
   * building or zone (DECISIONS P4-D05); its rules come with P4-01.
   */
  powerLine: Uint8Array,
  /**
   * Proto-4 (P4-00): the underground pipe layer (`PipeCode`) — 0 none, 1 a pipe, 2 a broken pipe (P4-05). Pipes lie
   * under anything (DECISIONS P4-D06); their rules come with P4-02.
   */
  pipe: Uint8Array,
  /**
   * Proto-5 (P5-00): the height of each tile in metres, 0..`terrain.maxHeight` (AP-42); water is every tile below the
   * map's `waterLevel` (DECISIONS P5-D06). All 0 on a flat map; the generator and the rules come with P5-01. Named
   * `elevation`, not `height`: `World.height` is the map's side.
   */
  elevation: Uint8Array,
  // Derived layers (still saved, D-13).
  roadMask: Uint8Array,
  roadNet: Uint16Array,
  access: Uint8Array,
  accessNet: Uint16Array,
  power: Uint8Array,
  water: Uint8Array,
  pollution: Uint8Array,
  desirability: Uint8Array,
} as const;

export type LayerName = keyof typeof LAYER_TYPES;
export const LAYER_NAMES = Object.keys(LAYER_TYPES) as LayerName[];
/** Layers proto-2 added: a v1 save has none of them (the v1 → v2 migration derives them, persistence/v1-to-v2.ts). */
export const PROTO2_LAYERS: readonly LayerName[] = ['density'];

/** Values of the `powerLine` layer. */
export const PowerLineCode = { None: 0, Line: 1 } as const;
/**
 * Values of the derived `power` layer (P4-01): a building shows whether it gets power (a plant whether it works), any
 * other tile whether a powered grid reaches it (4 tiles, Chebyshev, AP-25) with power to spare. `Short`: a powered
 * grid reaches the tile but it gets no power — the grid has none to spare or the building is in a rolling blackout.
 * `None`: no powered grid reaches it (off every grid, or its grid has no working plant).
 */
export const PowerCode = { None: 0, On: 1, Short: 2 } as const;
/** Values of the `pipe` layer: no pipe, a pipe, a broken pipe (a burst, P4-05). */
export const PipeCode = { None: 0, Pipe: 1, Broken: 2 } as const;

export type World = { readonly width: number; readonly height: number } & {
  readonly [K in LayerName]: InstanceType<(typeof LAYER_TYPES)[K]>;
};

/** Largest supported side; Uint16 component ids and Int32 building ids stay far from overflow. */
export const MAX_WORLD_SIDE = 256;

export function createWorld(width: number, height: number): World {
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < 1 || side > MAX_WORLD_SIDE) {
      throw new RangeError(`World side must be an integer in 1..${MAX_WORLD_SIDE}, got ${side}`);
    }
  }
  const size = width * height;
  const layers = Object.fromEntries(LAYER_NAMES.map((name) => [name, new LAYER_TYPES[name](size)]));
  return { width, height, ...layers } as World;
}

export function idx(world: World, x: number, y: number): TileIndex {
  return y * world.width + x;
}

export function xy(world: World, i: TileIndex): TileCoord {
  return { x: i % world.width, y: Math.floor(i / world.width) };
}

export function inBounds(world: World, x: number, y: number): boolean {
  return (
    Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < world.width && y < world.height
  );
}

/** Part of `rect` inside the world, or `null` if nothing is left. */
export function clipRect(world: World, rect: TileRect): TileRect | null {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(world.width, Math.floor(rect.x + rect.w));
  const y1 = Math.min(world.height, Math.floor(rect.y + rect.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Visits the in-bounds tiles of `rect` row by row (fixed order — determinism relies on it). */
export function forEachInRect(
  world: World,
  rect: TileRect,
  visit: (i: TileIndex, x: number, y: number) => void,
): void {
  const clipped = clipRect(world, rect);
  if (!clipped) return;
  for (let y = clipped.y; y < clipped.y + clipped.h; y++) {
    for (let x = clipped.x; x < clipped.x + clipped.w; x++) {
      visit(y * world.width + x, x, y);
    }
  }
}
