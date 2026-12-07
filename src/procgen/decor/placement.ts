// Deterministic decor placement for the renderer (pure, no Babylon). Instances are in world
// coordinates: tile (x, y) covers [x, x + 1] × [y, y + 1] in XZ (ARCHITECTURE §3.1), y = 0 is the
// ground of a flat map; on terrain (P5-01) the renderer lifts each instance onto the ground under it
// (render/decor.ts). The renderer turns each instance into a thin-instance matrix with `decorMatrix`.

import { fork, hash32, nextFloat, nextInt, type RngState } from '../../core/rng.ts';
import { RoadMask } from '../../core/rules/roads.ts';
import type { Vec3 } from '../mesh-data.ts';
import { decorTemplate, treeSpecies, type DecorId } from './templates.ts';

export interface DecorInstance {
  readonly template: DecorId;
  /** World position of the template origin (the foot of the trunk or pole). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Rotation about +Y in radians, the same sense as Babylon's `rotation.y` (+Z turns to +X). */
  readonly rotation: number;
  /** Horizontal and vertical scale of the template. */
  readonly scaleXZ: number;
  readonly scaleY: number;
}

/** Instance scale stays within 1 ± this (T10: ±15 %), on each axis. */
export const DECOR_SCALE_JITTER = 0.15;
/** Two trees of a tile keep their trunks at least this share of their summed radii apart. */
export const TREE_SPACING = 0.7;
/** Chance of one undergrowth bush on a tile with trees (not under shrub trees). */
export const UNDERGROWTH_CHANCE = 0.35;
/** Lamp poles stand on the sidewalk this far in from the edge of the road tile. */
export const LAMP_EDGE_OFFSET = 0.07;

const TREE_SALT = 0x7ee5;
const LAMP_SALT = 0x1a3b;
const PLACE_ATTEMPTS = 12;
/** Weights of 1, 2 and 3 trees per tile by species: big crowns come in ones and twos. */
const TREE_COUNT_WEIGHTS: Readonly<Partial<Record<DecorId, readonly [number, number, number]>>> = {
  'tree-deciduous': [0.4, 0.4, 0.2],
  'tree-spruce': [0.25, 0.45, 0.3],
  'tree-poplar': [0.2, 0.4, 0.4],
  'tree-shrub': [0.45, 0.4, 0.15],
};

function pickCount(rng: RngState, weights: readonly [number, number, number]): number {
  let u = nextFloat(rng) * (weights[0] + weights[1] + weights[2]);
  for (let i = 0; i < 3; i++) {
    u -= weights[i]!;
    if (u < 0) return i + 1;
  }
  return 3;
}

function jitteredScale(rng: RngState): number {
  return 1 + (nextFloat(rng) * 2 - 1) * DECOR_SCALE_JITTER;
}

/** Radius an instance covers on the ground. */
export function instanceRadius(inst: DecorInstance): number {
  return decorTemplate(inst.template).footprintRadius * inst.scaleXZ;
}

/**
 * Tries to put `template` into tile (x, y) clear of the instances already there. The scale and
 * rotation are drawn first, then up to `PLACE_ATTEMPTS` positions; returns false if none fits.
 */
function place(rng: RngState, out: DecorInstance[], template: DecorId, x: number, y: number): boolean {
  const scaleXZ = jitteredScale(rng);
  const scaleY = jitteredScale(rng);
  const rotation = nextFloat(rng) * Math.PI * 2;
  const radius = decorTemplate(template).footprintRadius * scaleXZ;
  const span = Math.max(0, 1 - 2 * radius);
  for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
    const px = x + radius + nextFloat(rng) * span;
    const pz = y + radius + nextFloat(rng) * span;
    const clear = out.every((o) => Math.hypot(o.x - px, o.z - pz) >= TREE_SPACING * (radius + instanceRadius(o)));
    if (clear) {
      out.push({ template, x: px, y: 0, z: pz, rotation, scaleXZ, scaleY });
      return true;
    }
  }
  return false;
}

/**
 * Decor of one tile of the `tree` layer: 1-3 trees of the tile's species (`variant` 1..4, see
 * `TREE_SPECIES`) at random spots with random rotation and ±15 % scale, sometimes an undergrowth
 * bush. Footprints stay inside the tile, so nothing hangs over a neighbouring road or lot.
 * Pure: the same (x, y, variant, seed) always gives the same instances; `variant` 0 gives none.
 */
export function treeTransforms(x: number, y: number, variant: number, seed: number): DecorInstance[] {
  const species = treeSpecies(variant);
  if (!species) return [];
  const rng = fork(seed, TREE_SALT, x, y, variant);
  const count = pickCount(rng, TREE_COUNT_WEIGHTS[species] ?? [1, 1, 1]);
  const out: DecorInstance[] = [];
  for (let i = 0; i < count; i++) place(rng, out, species, x, y);
  if (species !== 'tree-shrub' && nextFloat(rng) < UNDERGROWTH_CHANCE) {
    place(rng, out, nextInt(rng, 3) === 0 ? 'bush-flowering' : 'bush-round', x, y);
  }
  return out;
}

const NORTH_SOUTH = RoadMask.N | RoadMask.S;
const EAST_WEST = RoadMask.E | RoadMask.W;

/**
 * Street lamps of one road tile, from its `roadMask` (N = 1, E = 2, S = 4, W = 8; north is −Z).
 * Only straight pieces get lamps — never crossings, tees, corners or dead ends. Along a street the
 * rule is fixed by the tile position: every street (column or row) has its own period of 3 or 4
 * tiles and phase, and consecutive lamps alternate between the two sidewalks. The pole stands
 * `LAMP_EDGE_OFFSET` in from the tile edge, mid-tile, with the arm over the roadway.
 */
export function lampPositions(roadMask: number, x: number, y: number): DecorInstance[] {
  const ns = roadMask === NORTH_SOUTH;
  if (!ns && roadMask !== EAST_WEST) return [];
  const along = ns ? y : x;
  const across = ns ? x : y;
  const h = hash32(LAMP_SALT, ns ? 1 : 2, across);
  const period = 3 + (h & 1);
  const k = along + ((h >>> 1) % period);
  if (((k % period) + period) % period !== 0) return [];
  const side = Math.floor(k / period) % 2 === 0 ? 0 : 1;
  const near = LAMP_EDGE_OFFSET;
  const far = 1 - LAMP_EDGE_OFFSET;
  // The template's arm points to -Z; `rotation` turns it towards the road's centre line.
  const lamp = ns
    ? { x: x + (side === 0 ? near : far), z: y + 0.5, rotation: side === 0 ? -Math.PI / 2 : Math.PI / 2 }
    : { x: x + 0.5, z: y + (side === 0 ? near : far), rotation: side === 0 ? Math.PI : 0 };
  return [{ template: 'street-lamp', x: lamp.x, y: 0, z: lamp.z, rotation: lamp.rotation, scaleXZ: 1, scaleY: 1 }];
}

/**
 * Writes the instance's world matrix into `out[offset..offset + 16]` in Babylon's layout
 * (scale, then rotation about Y, then translation; translation in elements 12-14), ready for
 * `thinInstanceSetBuffer('matrix', out, 16)`.
 */
export function decorMatrix(inst: DecorInstance, out: Float32Array, offset = 0): void {
  const c = Math.cos(inst.rotation);
  const s = Math.sin(inst.rotation);
  const h = inst.scaleXZ;
  out.fill(0, offset, offset + 16);
  out[offset] = h * c;
  out[offset + 2] = -h * s;
  out[offset + 5] = inst.scaleY;
  out[offset + 8] = h * s;
  out[offset + 10] = h * c;
  out[offset + 12] = inst.x;
  out[offset + 13] = inst.y;
  out[offset + 14] = inst.z;
  out[offset + 15] = 1;
}

/** A template-space point moved into the world by an instance (same transform as `decorMatrix`). */
export function instancePoint(inst: DecorInstance, p: Vec3): Vec3 {
  const c = Math.cos(inst.rotation);
  const s = Math.sin(inst.rotation);
  const px = p[0] * inst.scaleXZ;
  const pz = p[2] * inst.scaleXZ;
  return [inst.x + px * c + pz * s, inst.y + p[1] * inst.scaleY, inst.z - px * s + pz * c];
}
