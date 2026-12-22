// Babylon side of the land around the map (backdrop.ts, backdrop-forest.ts, T18): the unlit ground
// mesh and the trees, one mesh per side of the map, rebuilt for every new world. None of them casts
// shadows.
//
// Babylon culls by world-axis bounding boxes against the frustum planes; the view of the iso camera
// is diagonal, so a long forest strip along a map side is never rejected that way even when it is
// far off screen. `cull` hides a side whose box misses the box of the visible ground instead.

import type { Material } from '@babylonjs/core/Materials/material';
import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { World } from '../core/world/world.ts';
import type { MeshData } from '../procgen/mesh-data.ts';
import { buildLand, buildOutsideHighway, buildOutsideRoads, concat, liftOutside, roadExitsKey } from './backdrop.ts';
import type { TerrainSampler } from './terrain/height-sampler.ts';
import { buildOutsideForest } from './backdrop-forest.ts';
import { unlitVertexColorMaterial } from './materials.ts';
import { toMesh } from './mesh-convert.ts';

/** Geometry around the map, in world coordinates. */
export interface Backdrop {
  /** Flat parts lit by the clamped sun anyway (land, highway, baked tree shadows): drawn unlit. */
  ground: MeshData;
  /**
   * The outside trees, lit like the map's, no real-time shadows: one mesh per side of the map
   * (west, east, north, south), so a close view of the map does not draw any of them.
   */
  forest: MeshData[];
}

/**
 * The land around the map, the highway and the roads to the edge (P5-04) run on to the horizon and the trees. On terrain (P5-01) the land goes on at
 * the height of the map's edge straight out from it (and so does the water: the sea of a coast, a river), and no
 * tree stands where the edge is water.
 */
export function buildBackdrop(world: World, seed: number, terrain: TerrainSampler | null = null): Backdrop {
  const t = terrain && !terrain.flat ? terrain : null;
  const forest = buildOutsideForest(world, seed, t);
  const ground = concat([buildLand(world, seed, t), buildOutsideHighway(world), buildOutsideRoads(world), forest.shadows]);
  const trees = forest.trees.filter((m) => m.indices.length > 0);
  if (t) {
    liftOutside(ground, t);
    for (const m of trees) liftOutside(m, t);
  }
  return { ground, forest: trees };
}

/** Tallest outside tree (spruce at +15 %), for the visibility test. */
export const FOREST_TOP = 1;

export interface Rect2 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function rectsOverlap(a: Rect2, b: Rect2): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;
}

/** Box (x, z) around world points. */
export function boundsOf(points: readonly Vector3[]): Rect2 {
  const r = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const p of points) {
    r.minX = Math.min(r.minX, p.x);
    r.maxX = Math.max(r.maxX, p.x);
    r.minZ = Math.min(r.minZ, p.z);
    r.maxZ = Math.max(r.maxZ, p.z);
  }
  return r;
}

interface ForestSide {
  mesh: Mesh;
  bounds: Rect2;
}

export class BackdropLayer {
  readonly #scene: Scene;
  readonly #material: Material;
  #ground: Mesh | null = null;
  #forest: ForestSide[] = [];
  /** The roads to the edge it was built with (`roadExitsKey`). */
  #exits = '';

  constructor(scene: Scene, material: Material, world: World, seed: number, terrain: TerrainSampler | null = null) {
    this.#scene = scene;
    this.#material = material;
    this.rebuild(world, seed, terrain);
  }

  /** Forest sides drawn now (tests, debugging). */
  get visibleForests(): number {
    return this.#forest.filter((f) => f.mesh.isEnabled()).length;
  }

  rebuild(world: World, seed: number, terrain: TerrainSampler | null = null): void {
    this.#dispose();
    this.#exits = roadExitsKey(world);
    const { ground, forest } = buildBackdrop(world, seed, terrain);
    this.#ground = this.#static(toMesh('backdrop', ground, this.#scene), unlitVertexColorMaterial(this.#scene));
    this.#forest = forest.map((trees, k) => {
      const mesh = this.#static(toMesh(`backdrop-forest-${k}`, trees, this.#scene), this.#material);
      const box = mesh.getBoundingInfo().boundingBox;
      return { mesh, bounds: { minX: box.minimumWorld.x, minZ: box.minimumWorld.z, maxX: box.maximumWorld.x, maxZ: box.maximumWorld.z } };
    });
  }

  /**
   * After an edit: rebuilds when the roads to the map edge changed (P5-04: a road built to the edge or torn down there
   * runs on outside, or no longer does); whether it rebuilt. Cheap otherwise: a walk round the border.
   */
  refreshRoads(world: World, seed: number, terrain: TerrainSampler | null = null): boolean {
    if (roadExitsKey(world) === this.#exits) return false;
    this.rebuild(world, seed, terrain);
    return true;
  }

  /** Shows the forest sides that may be on screen; `visible` bounds the ground in view (and the treetops). */
  cull(visible: readonly Vector3[]): void {
    const view = boundsOf(visible);
    for (const side of this.#forest) side.mesh.setEnabled(rectsOverlap(side.bounds, view));
  }

  dispose(): void {
    this.#dispose();
  }

  #static(mesh: Mesh, material: Material): Mesh {
    mesh.material = material;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  #dispose(): void {
    this.#ground?.dispose();
    this.#ground = null;
    for (const side of this.#forest) side.mesh.dispose();
    this.#forest = [];
  }
}
