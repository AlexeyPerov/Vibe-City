// Ground of one chunk on a map with terrain (P5-01, ARCHITECTURE §7): the same tiles as the flat ground (ground.ts) —
// grass, zoned lots, landfill, road and highway pieces — laid onto the height field (terrain/drape.ts), the water over
// the water tiles, bridges over the water with their ramps, and a skirt along the map edge down below the lowest
// ground, so the land around the map meets the edge without a crack.
//
// - Grass is a fan of four triangles per tile (the facets), with the terrain's smooth normals, coloured a little by
//   height: higher is drier and lighter, land just above the water is sandy.
// - Water: a plane at the water level over every water tile (part of this chunk's mesh, no extra draw call), its
//   colour from the depth under each vertex — light at the shore, deep blue in the middle. No reflections.
// - Bridges: the road piece on a deck that runs straight between its land ends (terrain/bridges.ts), a concrete slab
//   and railings under and along it, a pier down to the bed on every tile, an abutment at each land joint.

import { RoadType, DensityCode, ZoneType, type TileRect } from '../../core/types.ts';
import type { GameState } from '../../core/state.ts';
import { hash32 } from '../../core/rng.ts';
import { MeshBuilder, type MeshData, type Rgb } from '../../procgen/mesh-data.ts';
import { COMMON, hex, mix, shade } from '../../procgen/palette.ts';
import { bridgeRun, deckAt, rampLift, rampsAt, type BridgeRun } from '../terrain/bridges.ts';
import { drapeMesh, liftMesh, MeshAccumulator } from '../terrain/drape.ts';
import type { TerrainSampler } from '../terrain/height-sampler.ts';
import { METRES_PER_TILE } from '../../core/world/terrain.ts';
import { grassColor, landfillTile, lotZone, roadPieceAt, roadPieceMesh, zonedLot } from './ground.ts';

/** Light, dry grass of the heights. */
const GRASS_HIGH = hex(0xb4b878);
/** Sand of the shores. */
const SAND = hex(0xd8c98f);
/** Bare earth of the map-edge skirt. */
const EARTH = hex(0x6d5a43);
/** Water: at the shore, and at `DEEP_AT` metres and deeper. */
export const WATER_SHALLOW = hex(0x5fb3b0);
export const WATER_DEEP = hex(0x1f5f8f);
const DEEP_AT = 6;
/** The water plane lies this far over the water level (over the shore edges of its tiles, which lie at the level). */
export const WATER_LIFT = 0.003;
/** Height (metres) over which the grass gets its lightest. */
const HIGH_AT = 140;
/** Share of the dry colour at that height. */
const HIGH_MIX = 0.38;
/** Land within this many metres of the water level is sandy. */
const SAND_BAND = 3;
/** Bridge parts (world units). */
const SLAB = 0.07;
const RAIL_H = 0.06;
const RAIL_W = 0.025;
const PIER_HALF_ALONG = 0.07;
const PIER_HALF_ACROSS = 0.32;
/** The skirt along the map edge goes this far below the lowest ground. */
const SKIRT_DEPTH = 0.4;

/** Grass (or any land colour) tinted by its height `y` (world units): drier higher up, sandy at the water. */
export function heightTint(color: Rgb, y: number, terrain: TerrainSampler): Rgb {
  const metres = y * METRES_PER_TILE;
  let c = mix(color, GRASS_HIGH, HIGH_MIX * Math.min(1, Math.max(0, metres / HIGH_AT)));
  if (terrain.hasWater) {
    const over = metres - terrain.waterLevel;
    const sand = Math.min(1, Math.max(0, 1 - over / SAND_BAND));
    if (sand > 0) c = mix(c, SAND, 0.75 * sand);
  }
  return c;
}

/** Colour of the water over ground `depth` metres below it. */
export function waterColor(depth: number, jitter = 0): Rgb {
  const t = Math.min(1, Math.max(0, depth / DEEP_AT));
  return shade(mix(WATER_SHALLOW, WATER_DEEP, Math.sqrt(t)), 1 + jitter);
}

/** The five points of a tile's fan: corners NW, NE, SE, SW and the centre, as (x, z, y). */
function fanPoints(terrain: TerrainSampler, x: number, y: number): [number, number, number][] {
  return [
    [x, y, terrain.corner(x, y)],
    [x + 1, y, terrain.corner(x + 1, y)],
    [x + 1, y + 1, terrain.corner(x + 1, y + 1)],
    [x, y + 1, terrain.corner(x, y + 1)],
    [x + 0.5, y + 0.5, terrain.centre(x, y)],
  ];
}

function meanColor(colors: readonly Rgb[]): Rgb {
  const n = colors.length;
  return [colors.reduce((s, c) => s + c[0], 0) / n, colors.reduce((s, c) => s + c[1], 0) / n, colors.reduce((s, c) => s + c[2], 0) / n];
}

/** Fan triangles of a tile in upward winding: N, E, S, W. */
const FAN = [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4] as const;

const normal: [number, number, number] = [0, 1, 0];

/**
 * A plain grass tile: the four facets with smooth normals, each corner tinted by its height and the centre by the
 * mean of its corners (a tint by the centre's own height would draw a saw of sand along every shore).
 */
function grassTile(out: MeshAccumulator, terrain: TerrainSampler, seed: number, x: number, y: number): void {
  const grass = grassColor(seed, x, y);
  const base = out.vertexCount;
  const points = fanPoints(terrain, x, y);
  const tints = points.slice(0, 4).map(([, , py]) => heightTint(grass, py, terrain));
  tints.push(meanColor(tints));
  points.forEach(([px, pz, py], k) => {
    terrain.normalAt(px, pz, normal);
    const c = tints[k]!;
    out.vertex(px, py, pz, normal[0], normal[1], normal[2], c[0], c[1], c[2]);
  });
  for (let k = 0; k < FAN.length; k += 3) out.tri(base + FAN[k]!, base + FAN[k + 1]!, base + FAN[k + 2]!);
}

/**
 * The water over a water tile: a level fan, coloured by the depth under each corner — light at the shore, deep in
 * the middle — and at the centre by the mean of its corners (smooth bands along a shore, no saw).
 */
function waterTile(out: MeshAccumulator, terrain: TerrainSampler, seed: number, x: number, y: number): void {
  const jitter = (((hash32(seed, x, y, 0x3a7e) & 0xff) / 0xff) - 0.5) * 0.04;
  const top = terrain.waterY + WATER_LIFT;
  const base = out.vertexCount;
  const points = fanPoints(terrain, x, y);
  const colors = points.slice(0, 4).map(([, , py]) => waterColor((terrain.waterY - py) * METRES_PER_TILE, jitter));
  colors.push(meanColor(colors));
  points.forEach(([px, pz], k) => {
    const c = colors[k]!;
    out.vertex(px, top, pz, 0, 1, 0, c[0], c[1], c[2]);
  });
  for (let k = 0; k < FAN.length; k += 3) out.tri(base + FAN[k]!, base + FAN[k + 1]!, base + FAN[k + 2]!);
}

/** A bridge tile: deck with the road piece, slab and railings, a pier down to the bed, abutments at the land joints. */
function bridgeTile(out: MeshAccumulator, state: GameState, terrain: TerrainSampler, run: BridgeRun, x: number, y: number): void {
  const { world } = state;
  const { type, piece } = roadPieceAt(world, x, y);
  const deck = (wx: number, wz: number): number => deckAt(run, wx, wz);
  liftMesh(out, roadPieceMesh(type, piece), x, y, deck);
  const b = new MeshBuilder({ ao: null });
  // Slab under the road surface (open on top: the asphalt is its top).
  b.box(0, -SLAB, 0, 1, 0, 1, COMMON.concreteDark, { top: null, bottom: true });
  // Railings along both sides of the axis.
  const rail = COMMON.concrete;
  if (run.alongX) {
    b.box(0, 0, 0, 1, RAIL_H, RAIL_W, rail);
    b.box(0, 0, 1 - RAIL_W, 1, RAIL_H, 1, rail);
  } else {
    b.box(0, 0, 0, RAIL_W, RAIL_H, 1, rail);
    b.box(1 - RAIL_W, 0, 0, 1, RAIL_H, 1, rail);
  }
  liftMesh(out, b.build(), x, y, deck);
  // Pier from the bed up to the slab, and abutments where the run meets land.
  const p = new MeshBuilder({ ao: null });
  const cx = x + 0.5;
  const cz = y + 0.5;
  const [hx, hz] = run.alongX ? [PIER_HALF_ALONG, PIER_HALF_ACROSS] : [PIER_HALF_ACROSS, PIER_HALF_ALONG];
  const bed = terrain.groundY(cx, cz) - 0.05;
  p.box(cx - hx, bed, cz - hz, cx + hx, deck(cx, cz) - SLAB, cz + hz, COMMON.concreteDark, { top: null });
  const pos = run.alongX ? x : y;
  for (const [joint, inward] of [[run.from, 1], [run.to, -1]] as const) {
    const edge = inward > 0 ? pos : pos + 1;
    if (edge !== joint) continue;
    const jx = run.alongX ? joint : cx;
    const jz = run.alongX ? cz : joint;
    const low = terrain.waterY - 0.1;
    const high = deck(jx, jz) - SLAB;
    if (high <= low) continue;
    const t = 0.12 * inward;
    if (run.alongX) p.box(Math.min(joint, joint + t), low, y, Math.max(joint, joint + t), high, y + 1, COMMON.concrete, { top: null });
    else p.box(x, low, Math.min(joint, joint + t), x + 1, high, Math.max(joint, joint + t), COMMON.concrete, { top: null });
  }
  out.append(p.build());
}

/** Side walls of a ramp tile: from the ground up to the raised road along the two sides across its slope. */
function rampWalls(out: MeshAccumulator, terrain: TerrainSampler, lift: (x: number, z: number) => number, x: number, y: number, alongX: boolean): void {
  const b = new MeshBuilder({ ao: null });
  const sides = alongX
    ? ([[[x, y], [x + 1, y], [0, -1]], [[x, y + 1], [x + 1, y + 1], [0, 1]]] as const)
    : ([[[x, y], [x, y + 1], [-1, 0]], [[x + 1, y], [x + 1, y + 1], [1, 0]]] as const);
  for (const [[ax, az], [bx, bz], [ox, oz]] of sides) {
    const ga = terrain.groundY(ax, az);
    const gb = terrain.groundY(bx, bz);
    const ta = ga + lift(ax, az);
    const tb = gb + lift(bx, bz);
    if (ta - ga < 1e-4 && tb - gb < 1e-4) continue;
    // Facing outward: (a, b) along the edge with the outward side to the right as seen from outside.
    const forward = (bx - ax) * oz - (bz - az) * ox <= 0;
    const [p, q, gp, gq, tp, tq] = forward ? [[ax, az], [bx, bz], ga, gb, ta, tb] as const : [[bx, bz], [ax, az], gb, ga, tb, ta] as const;
    b.quad([p[0], gp, p[1]], [q[0], gq, q[1]], [q[0], tq, q[1]], [p[0], tp, p[1]], COMMON.concrete);
  }
  out.append(b.build());
}

/** Skirt of an edge tile: a wall from the top of its outer edge down below the lowest ground, facing out of the map. */
function edgeSkirt(out: MeshAccumulator, terrain: TerrainSampler, x: number, y: number): void {
  const { width, height } = terrain;
  const bottom = terrain.minY - SKIRT_DEPTH;
  const water = terrain.isWater(x, y);
  const top = (px: number, pz: number): number => (water ? terrain.waterY + WATER_LIFT : terrain.groundY(px, pz));
  const b = new MeshBuilder({ ao: null });
  const wall = (ax: number, az: number, bx: number, bz: number): void => {
    // MeshBuilder quads (a, b, top b, top a) face cross(up, b − a): pass the edge with the outside to its right.
    b.quad([ax, bottom, az], [bx, bottom, bz], [bx, top(bx, bz), bz], [ax, top(ax, az), az], shade(EARTH, water ? 0.8 : 1));
  };
  // Each edge in the order that faces out of the map.
  if (y === 0) wall(x, 0, x + 1, 0);
  if (y === height - 1) wall(x + 1, height, x, height);
  if (x === 0) wall(0, y + 1, 0, y);
  if (x === width - 1) wall(width, y, width, y + 1);
  out.append(b.build());
}

/** Ground mesh of the tiles in `rect` on a map with terrain (see the header). */
export function buildTerrainGroundChunk(state: GameState, rect: TileRect, terrain: TerrainSampler): MeshData {
  const { world } = state;
  const seed = state.meta.seed;
  const out = new MeshAccumulator();
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = y * world.width + x;
      const water = terrain.water[i] === 1;
      if (world.road[i] !== RoadType.None) {
        const run = water ? bridgeRun(world, terrain, x, y) : null;
        if (run) {
          waterTile(out, terrain, seed, x, y);
          bridgeTile(out, state, terrain, run, x, y);
        } else {
          const { type, piece } = roadPieceAt(world, x, y);
          const ramps = rampsAt(world, terrain, x, y);
          const lift = rampLift(ramps, x, y);
          drapeMesh(out, roadPieceMesh(type, piece), x, y, x, y, terrain, { extra: lift });
          if (lift) for (const along of new Set(ramps.map((r) => r.dx !== 0))) rampWalls(out, terrain, lift, x, y, along);
        }
      } else if (water) {
        waterTile(out, terrain, seed, x, y);
      } else if (world.zone[i] === ZoneType.Landfill) {
        const b = new MeshBuilder({ ao: null });
        landfillTile(b, world, x, y, seed);
        drapeMesh(out, b.build(), 0, 0, x, y, terrain);
      } else {
        const zone = lotZone(world, i);
        if (zone) {
          const grass = heightTint(grassColor(seed, x, y), terrain.centre(x, y), terrain);
          const b = new MeshBuilder({ ao: null });
          zonedLot(b, x, y, grass, zone, world.density[i] ?? DensityCode.low);
          drapeMesh(out, b.build(), 0, 0, x, y, terrain);
        } else {
          grassTile(out, terrain, seed, x, y);
        }
      }
      if (x === 0 || y === 0 || x === world.width - 1 || y === world.height - 1) edgeSkirt(out, terrain, x, y);
    }
  }
  return out.build();
}

