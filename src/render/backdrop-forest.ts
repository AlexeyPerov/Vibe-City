// Trees on the land around the map (T18, D-45): clumps of spruces and poplars in a band along the map
// edge, baked into static meshes (one per side, so close views skip them) with colours that fade
// into the haze like the land. They cast no real-time shadows; each gets a soft shadow blob baked on
// the ground instead, thrown away from the sun. Pure geometry and placement.

import { hash32 } from '../core/rng.ts';
import type { World } from '../core/world/world.ts';
import { decorTemplate, instancePoint, treeTransforms, type DecorInstance } from '../procgen/decor/index.ts';
import type { MeshData } from '../procgen/mesh-data.ts';
import { concat, distanceOutside, hazeAmount, hazeColor, hazeDistance, highwayExits, LAND_Y, landColor, roadExits, valueNoise } from './backdrop.ts';
import { SUN_DIRECTION } from './lighting.ts';
import type { TerrainSampler } from './terrain/height-sampler.ts';

/** Band of the outside trees, tiles past the edge. */
const FOREST_NEAR = 1.5;
const FOREST_FAR = 8;
/** Outside trees are the cheapest species (`tree` layer values): spruce mostly, some poplars. */
const SPRUCE = 2;
const POPLAR = 3;
const POPLAR_SHARE = 0.3;
/** Clumps: tiles whose noise beats this (rising with distance) get trees. */
const FOREST_THRESHOLD = 0.7;
const FOREST_THRESHOLD_RISE = 0.01;
const FOREST_PATCH = 7;
/** No outside trees this close to the highway, tiles (like the map, D-30). */
const FOREST_HIGHWAY_CLEAR = 2;

/**
 * Trees outside the map: clumps in a band along the edge, thinning out with distance, none on or
 * next to the highway. Groups of one tile's instances (`treeTransforms` of that tile).
 */
export function outsideTrees(world: World, seed: number, terrain: TerrainSampler | null = null): DecorInstance[][] {
  const { width, height } = world;
  // The highway and the roads to the edge (P5-04) run on outside: no trees on them.
  const exits = [...highwayExits(world), ...roadExits(world)];
  // On the outside stretch of a highway, or within the clear distance of it.
  const nearHighway = (x: number, y: number): boolean =>
    exits.some((e) =>
      e.dx !== 0
        ? Math.abs(y - e.y) <= FOREST_HIGHWAY_CLEAR && (x - e.x) * e.dx > 0
        : Math.abs(x - e.x) <= FOREST_HIGHWAY_CLEAR && (y - e.y) * e.dy > 0,
    );
  const far = Math.ceil(FOREST_FAR);
  const out: DecorInstance[][] = [];
  for (let y = -far; y < height + far; y++) {
    for (let x = -far; x < width + far; x++) {
      if (x >= 0 && y >= 0 && x < width && y < height) continue;
      const d = distanceOutside(width, height, x + 0.5, y + 0.5);
      if (d < FOREST_NEAR || d > FOREST_FAR || nearHighway(x, y)) continue;
      // No trees on the water going on past a water edge (P5-01).
      if (terrain?.isWater(x, y)) continue;
      if (valueNoise(seed, 0xf0e5, FOREST_PATCH, x, y) < FOREST_THRESHOLD + FOREST_THRESHOLD_RISE * d) continue;
      const pick = hash32(seed, 0x5bec, Math.floor(x / 4), Math.floor(y / 4)) / 0x1_0000_0000;
      // Trees only: undergrowth bushes would not be seen out there, but cost triangles.
      const trees = treeTransforms(x, y, pick < POPLAR_SHARE ? POPLAR : SPRUCE, seed).filter((t) => t.template.startsWith('tree-'));
      if (trees.length > 0) out.push(trees);
    }
  }
  return out;
}

/** Baked shadow under an outside tree: darkest in the middle, fading out at the rim. */
const BLOB_CORE = 0.62;
const BLOB_RIM = 0.97;
const BLOB_SIDES = 6;
/** Blobs sit just above the land; neighbours alternate over a few levels so overlaps never z-fight. */
const BLOB_LIFT = 0.001;
const BLOB_LEVELS = 12;
const BLOB_LEVEL_STEP = 0.0002;

/**
 * The outside trees as one static mesh (`outsideTrees` placement, decor templates): their colours
 * fade into the haze with the land, and since they cast no real-time shadows each gets a soft shadow
 * blob baked on the ground, thrown away from the sun.
 */
export function buildOutsideForest(world: World, seed: number, terrain: TerrainSampler | null = null): { trees: MeshData[]; shadows: MeshData } {
  const { width, height } = world;
  const fade = hazeDistance(width, height);
  const flat = Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z);
  const ux = SUN_DIRECTION.x / flat;
  const uz = SUN_DIRECTION.z / flat;
  const tanElevation = -SUN_DIRECTION.y / flat;
  // Per side: west (x < 0), east (x > width), then north and south for the rest.
  const trees: MeshData[][] = [[], [], [], []];
  const shadows: MeshData[] = [];
  let k = 0;
  for (const inst of outsideTrees(world, seed, terrain).flat()) {
    const template = decorTemplate(inst.template);
    const haze = hazeAmount(distanceOutside(width, height, inst.x, inst.z), fade);
    // Shadow of the crown: along the sunlight, as long as the tree is tall.
    const h = template.height * inst.scaleY;
    const r = template.footprintRadius * inst.scaleXZ;
    const throwDistance = (0.55 * h) / tanElevation;
    const cx = inst.x + ux * throwDistance * 0.6;
    const cz = inst.z + uz * throwDistance * 0.6;
    const along = r * 0.9 + throwDistance * 0.5;
    const across = r * 0.85;
    shadows.push(shadowBlob(seed, width, height, fade, cx, cz, ux, uz, along, across, LAND_Y + BLOB_LIFT + (k++ % BLOB_LEVELS) * BLOB_LEVEL_STEP));
    const side = inst.x < 0 ? 0 : inst.x > width ? 1 : inst.z < 0 ? 2 : 3;
    trees[side]!.push(placeTemplate(template.meshData, inst, haze));
  }
  return { trees: trees.map(concat), shadows: concat(shadows) };
}

/** A template moved into the world like `decorMatrix` does it, its colours faded by `haze`. */
function placeTemplate(mesh: MeshData, inst: DecorInstance, haze: number): MeshData {
  const count = mesh.positions.length / 3;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(mesh.colors);
  const c = Math.cos(inst.rotation);
  const s = Math.sin(inst.rotation);
  for (let q = 0; q < count; q++) {
    const p = instancePoint(inst, [mesh.positions[q * 3]!, mesh.positions[q * 3 + 1]!, mesh.positions[q * 3 + 2]!]);
    positions.set(p, q * 3);
    // Normals: inverse scale, then the rotation.
    const nx = mesh.normals[q * 3]! / inst.scaleXZ;
    const ny = mesh.normals[q * 3 + 1]! / inst.scaleY;
    const nz = mesh.normals[q * 3 + 2]! / inst.scaleXZ;
    const rx = nx * c + nz * s;
    const rz = -nx * s + nz * c;
    const len = Math.hypot(rx, ny, rz) || 1;
    normals[q * 3] = rx / len;
    normals[q * 3 + 1] = ny / len;
    normals[q * 3 + 2] = rz / len;
    hazeColor(colors, q, haze);
  }
  return { positions, normals, colors, indices: mesh.indices };
}

/** Ellipse around (cx, cz), `along` the sunlight (ux, uz) and `across` it: a core and a soft rim ring. */
function shadowBlob(
  seed: number,
  width: number,
  height: number,
  fade: number,
  cx: number,
  cz: number,
  ux: number,
  uz: number,
  along: number,
  across: number,
  y: number,
): MeshData {
  const count = 1 + 2 * BLOB_SIDES;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const vertex = (v: number, x: number, z: number, light: number): void => {
    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals[v * 3 + 1] = 1;
    const color = landColor(seed, x, z, distanceOutside(width, height, x, z), fade, light);
    colors.set([color[0], color[1], color[2], 1], v * 4);
  };
  vertex(0, cx, cz, BLOB_CORE);
  // (vx, vz) is (ux, uz) turned a quarter towards +Z: angles grow from +X to +Z, facing up (D-25).
  const vx = -uz;
  const vz = ux;
  for (let i = 0; i < BLOB_SIDES; i++) {
    const t = (i / BLOB_SIDES) * Math.PI * 2;
    const ex = ux * along * Math.cos(t) + vx * across * Math.sin(t);
    const ez = uz * along * Math.cos(t) + vz * across * Math.sin(t);
    vertex(1 + i, cx + ex * 0.6, cz + ez * 0.6, BLOB_CORE + (BLOB_RIM - BLOB_CORE) * 0.45);
    vertex(1 + BLOB_SIDES + i, cx + ex, cz + ez, BLOB_RIM);
  }
  const indices = new Uint32Array(BLOB_SIDES * 9);
  for (let i = 0, n = 0; i < BLOB_SIDES; i++) {
    const j = (i + 1) % BLOB_SIDES;
    const inI = 1 + i;
    const inJ = 1 + j;
    const outI = 1 + BLOB_SIDES + i;
    const outJ = 1 + BLOB_SIDES + j;
    indices.set([0, inI, inJ, inI, outI, outJ, inI, outJ, inJ], n);
    n += 9;
  }
  return { positions, normals, colors, indices };
}
