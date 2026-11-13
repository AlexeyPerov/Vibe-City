// Procedural waste (P2-08, art/parks-waste.png): what landfill tiles and street waste look like.
// Everything is aggregated: a landfill tile is one heap mesh per fill stage, a building's backlog or a
// street pile is one small cluster per level — never a mesh per unit of waste (GAME_DESIGN §5).
// Pure and deterministic: meshes depend only on their arguments, the renderer caches them by key.
//
// Frames: a landfill tile and a street pile use the tile [0, 1]² (y = 0 is the ground); litter at a
// building uses the building's footprint [0, size]² with its front at −Z, like the building itself,
// so the renderer turns both the same way.

import { fork, hash32, nextFloat, type RngState } from '../../core/rng.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';

/** Fill stages of a landfill tile: empty, then up to 25%, 60%, under 100% and full (art: 0/25/60/100%). */
export const LANDFILL_STAGES = 5;
export type LandfillStage = 0 | 1 | 2 | 3 | 4;
/** Lower bounds of stages 2, 3 and 4 as a share of the tile's capacity. */
export const LANDFILL_STAGE_FILL: readonly [number, number, number] = [0.25, 0.6, 1];

/** Stage of a landfill tile holding `stored` of `capacity` units: 0 only when it is empty. */
export function landfillStage(stored: number, capacity: number): LandfillStage {
  if (!(stored > 0)) return 0;
  const fill = capacity > 0 ? stored / capacity : 1;
  if (fill >= LANDFILL_STAGE_FILL[2]) return 4;
  if (fill >= LANDFILL_STAGE_FILL[1]) return 3;
  if (fill >= LANDFILL_STAGE_FILL[0]) return 2;
  return 1;
}

/** Levels of a waste cluster (litter at a building, a street pile): 0 is nothing drawn. */
export type WasteLevel = 0 | 1 | 2 | 3;
export const WASTE_LEVELS: readonly WasteLevel[] = [1, 2, 3];
/** Mesh variants per stage or level (picked by tile or building id). */
export const WASTE_VARIANTS = 4;

/** Fence sides of a landfill tile (bitmask): −Z, +X, +Z, −X — the same order as road masks' N, E, S, W. */
export const FENCE = { N: 1, E: 2, S: 4, W: 8 } as const;

const GARBAGE: readonly Rgb[] = [hex(0x4a4d52), hex(0x6b5a48), hex(0x8a7b62), hex(0x3d4247), hex(0xa58b72), hex(0x5f6b63), hex(0x54606b)];
const BRIGHT: readonly Rgb[] = [hex(0xc8402f), hex(0x3f7fbf), hex(0xe0b33a), hex(0xd9c08a), hex(0x4f9a5a)];
const BAGS: readonly Rgb[] = [hex(0x2d2f33), hex(0x3d4247), hex(0x4f5d4a), hex(0x5a6068)];
const MOUND = hex(0x55585a);
const BIN = hex(0x3f8a55);

function rngFor(...parts: number[]): RngState {
  return fork(hash32(0x3a57e, ...parts), 0x11);
}

function between(rng: RngState, min: number, max: number): number {
  return min + (max - min) * nextFloat(rng);
}

function pickOf<T>(rng: RngState, items: readonly T[]): T {
  return items[Math.floor(nextFloat(rng) * items.length)] ?? items[0]!;
}

/** Garbage bag: a squat box with a pyramid knot on top (14 triangles). */
function bag(b: MeshBuilder, x: number, z: number, r: number, y: number, color: Rgb): void {
  b.box(x - r, y, z - r * 0.85, x + r, y + r * 1.1, z + r * 0.85, color, { top: null });
  b.pyramid(x - r, z - r * 0.85, x + r, z + r * 0.85, y + r * 1.1, r * 0.7, shade(color, 1.15));
}

/** Loose box or crate (10 triangles). */
function crate(b: MeshBuilder, x: number, z: number, s: number, y: number, color: Rgb): void {
  b.box(x - s, y, z - s * 0.8, x + s, y + s * 1.2, z + s * 0.8, color, { top: shade(color, 1.1) });
}

/** Wheelie bin: green body and a dark lid. */
function bin(b: MeshBuilder, x: number, z: number, y: number): void {
  b.box(x - 0.032, y, z - 0.036, x + 0.032, y + 0.075, z + 0.036, BIN, { top: null });
  b.box(x - 0.035, y + 0.075, z - 0.039, x + 0.035, y + 0.083, z + 0.039, COMMON.frameDark);
}

/** `n` mixed items (bags, crates, bright bits) scattered over the rectangle at height `y(x, z)`. */
function scatter(b: MeshBuilder, rng: RngState, n: number, x0: number, z0: number, x1: number, z1: number, y: (x: number, z: number) => number): void {
  for (let i = 0; i < n; i++) {
    const x = between(rng, x0, x1);
    const z = between(rng, z0, z1);
    const kind = nextFloat(rng);
    const s = between(rng, 0.022, 0.036);
    if (kind < 0.45) bag(b, x, z, s, y(x, z), pickOf(rng, BAGS));
    else if (kind < 0.8) crate(b, x, z, s, y(x, z), pickOf(rng, GARBAGE));
    else crate(b, x, z, s * 0.8, y(x, z), pickOf(rng, BRIGHT));
  }
}

/** A truncated pyramid heap over [x0, x1] × [z0, z1], its top inset by `inset`, `h` high. */
function mound(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, inset: number, h: number, color: Rgb): void {
  b.hexahedron(
    [
      [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1],
      [x0 + inset, h, z0 + inset], [x1 - inset, h, z0 + inset], [x1 - inset, h, z1 - inset], [x0 + inset, h, z1 - inset],
    ],
    color,
    shade(color, 1.12),
  );
}

/** Inner area of a landfill cell (inside the berm and the fence). */
const CELL = { lo: 0.12, hi: 0.88 } as const;

/**
 * Contents of a landfill tile at a fill stage (tile frame): stage 0 is empty (the pit is the ground's),
 * 1 a few scattered bags and boxes, 2 a low heap, 3 a high heap, 4 a heap over the whole cell that
 * rises above the fence. Heights 0..~0.24.
 */
export function landfillHeap(stage: LandfillStage, variant: number): MeshData {
  const b = new MeshBuilder({ ao: { height: 0.12, strength: 0.25 } });
  const rng = rngFor(1, stage, variant % WASTE_VARIANTS);
  const { lo, hi } = CELL;
  if (stage === 1) {
    scatter(b, rng, 7, lo + 0.06, lo + 0.06, hi - 0.06, hi - 0.06, () => 0);
  } else if (stage >= 2) {
    // Grey garbage, not earth: the heap must read against the brown pit at a glance.
    const [cover, h, items] = stage === 2 ? [0.26, 0.05, 9] : stage === 3 ? [0.35, 0.12, 14] : [0.39, 0.19, 18];
    const c = 0.5 + between(rng, -0.03, 0.03);
    const x0 = Math.max(lo, c - cover);
    const x1 = Math.min(hi, c + cover);
    const z0 = Math.max(lo, 0.5 - cover);
    const z1 = Math.min(hi, 0.5 + cover);
    const inset = (x1 - x0) * (stage === 4 ? 0.16 : 0.22);
    mound(b, x0, z0, x1, z1, inset, h, shade(MOUND, between(rng, 0.94, 1.04)));
    let top = h;
    if (stage === 4) {
      // Lumps on the top: the full heap rises well over the fence and never reads as a flat block.
      mound(b, x0 + inset, z0 + inset, 0.54, 0.54, 0.07, h + 0.07, shade(MOUND, 0.92));
      mound(b, 0.44, 0.44, x1 - inset, z1 - inset, 0.08, h + 0.05, shade(MOUND, 1.06));
      top = h + 0.03;
    }
    scatter(b, rng, items, x0 + inset, z0 + inset, x1 - inset, z1 - inset, () => top);
    // Spill around the foot of the heap.
    scatter(b, rng, stage === 4 ? 5 : 3, x0 - 0.02, z0 - 0.02, x1 + 0.02, z0 + 0.06, () => 0);
  }
  return b.build();
}

/** Height of the landfill fence. */
export const FENCE_HEIGHT = 0.12;
const FENCE_INSET = 0.03;
const FENCE_METAL = hex(0x9aa1a8);
const FENCE_DARK = hex(0x5a6068);

/**
 * Chain-link fence along the sides of `sides` (FENCE bits) of a landfill tile, with a gate opening in
 * the middle of every side in `gates` (a side facing a road): posts, a mesh panel and a top rail.
 */
export function landfillFence(sides: number, gates: number): MeshData {
  const b = new MeshBuilder({ ao: null });
  const a = FENCE_INSET;
  const t = 0.006;
  const h = FENCE_HEIGHT;
  // Each side as a run along u from (x, z) in direction (dx, dz).
  const runs: readonly [number, number, number, number, number][] = [
    [FENCE.N, a, a, 1, 0],
    [FENCE.E, 1 - a, a, 0, 1],
    [FENCE.S, a, 1 - a, 1, 0],
    [FENCE.W, a, a, 0, 1],
  ];
  for (const [bit, x, z, dx, dz] of runs) {
    if ((sides & bit) === 0) continue;
    const len = 1 - 2 * a;
    const spans: [number, number][] = (gates & bit) !== 0 ? [[0, len * 0.32], [len * 0.68, len]] : [[0, len]];
    for (const [s0, s1] of spans) {
      const px0 = x + dx * s0;
      const pz0 = z + dz * s0;
      const px1 = x + dx * s1;
      const pz1 = z + dz * s1;
      const bx0 = Math.min(px0, px1) - (dz !== 0 ? t : 0);
      const bx1 = Math.max(px0, px1) + (dz !== 0 ? t : 0);
      const bz0 = Math.min(pz0, pz1) - (dx !== 0 ? t : 0);
      const bz1 = Math.max(pz0, pz1) + (dx !== 0 ? t : 0);
      b.box(bx0, 0.01, bz0, bx1, h - 0.012, bz1, FENCE_METAL, { top: null });
      b.box(bx0 - 0.002, h - 0.012, bz0 - 0.002, bx1 + 0.002, h, bz1 + 0.002, FENCE_DARK);
      for (const [px, pz] of [[px0, pz0], [px1, pz1], [(px0 + px1) / 2, (pz0 + pz1) / 2]] as const) {
        b.box(px - 0.009, 0, pz - 0.009, px + 0.009, h + 0.012, pz + 0.009, FENCE_DARK);
      }
    }
  }
  return b.build();
}

/** Where litter stands on a building's lot: the front corner on the right, inside the footprint margin. */
function litterArea(size: number, level: WasteLevel): [number, number, number, number] {
  const w = level === 3 ? 0.42 : level === 2 ? 0.32 : 0.22;
  return [size - 0.07 - w, 0.07, size - 0.07, level === 3 ? 0.27 : 0.22];
}

/** Light litter that reads against asphalt and shadow: cardboard, white and blue bags. */
const LIGHT: readonly Rgb[] = [hex(0xc49a5e), hex(0xd8cdb6), hex(0xe9e6de), hex(0x6f9fd0)];

/**
 * Uncollected waste at a building (its backlog, building frame): a few bags and a box at level 1,
 * a bin with more at 2, two bins, bags and boxes at 3. Stands on the lot slab (y 0.02), below 0.11.
 */
export function litterMesh(level: WasteLevel, variant: number, size: 1 | 2): MeshData {
  const b = new MeshBuilder({ ao: null });
  if (level === 0) return b.build();
  const rng = rngFor(2, level, variant % WASTE_VARIANTS, size);
  const [x0, z0, x1, z1] = litterArea(size, level);
  const y = 0.02;
  if (level >= 2) bin(b, x1 - 0.04, z1 - 0.045, y);
  if (level === 3) bin(b, x1 - 0.115, z1 - 0.045, y);
  const bags = level === 1 ? 2 : level === 2 ? 3 : 5;
  const free = level === 1 ? x1 - x0 : x1 - x0 - (level === 2 ? 0.08 : 0.16);
  for (let i = 0; i < bags; i++) {
    const x = x0 + 0.04 + ((free - 0.08) * (i + nextFloat(rng) * 0.6)) / bags;
    const color = i % 2 === 0 ? pickOf(rng, BAGS) : pickOf(rng, LIGHT);
    bag(b, x, between(rng, z0 + 0.035, z0 + 0.06), between(rng, 0.028, 0.036), y, color);
  }
  const boxes = level === 3 ? 3 : 1;
  for (let i = 0; i < boxes; i++) crate(b, between(rng, x0 + 0.04, x0 + free - 0.04), between(rng, z0 + 0.09, z1 - 0.04), between(rng, 0.024, 0.032), y, pickOf(rng, LIGHT));
  return b.build();
}

/**
 * A street pile (tile frame, centred): what a demolished or burnt building left — a few bags at level 1,
 * a low heap at 2, a wider heap at 3. Below 0.12.
 */
export function pileMesh(level: WasteLevel, variant: number): MeshData {
  const b = new MeshBuilder({ ao: { height: 0.08, strength: 0.25 } });
  if (level === 0) return b.build();
  const rng = rngFor(3, level, variant % WASTE_VARIANTS);
  if (level === 1) {
    scatter(b, rng, 3, 0.36, 0.36, 0.64, 0.64, () => 0);
    return b.build();
  }
  const r = level === 2 ? 0.17 : 0.27;
  const h = level === 2 ? 0.04 : 0.07;
  mound(b, 0.5 - r, 0.5 - r, 0.5 + r, 0.5 + r, r * 0.45, h, shade(MOUND, 1.05));
  scatter(b, rng, level === 2 ? 4 : 7, 0.5 - r * 0.55, 0.5 - r * 0.55, 0.5 + r * 0.55, 0.5 + r * 0.55, () => h);
  scatter(b, rng, level === 2 ? 2 : 4, 0.5 - r - 0.04, 0.5 - r - 0.04, 0.5 + r + 0.04, 0.5 - r + 0.04, () => 0);
  return b.build();
}

/** Dirt colours of a landfill tile (the ground layer draws them): berm around a darker pit. */
export const LANDFILL_GROUND = { berm: hex(0x9a8466), pit: hex(0x7d6247), pitDark: hex(0x6e5640) } as const;
