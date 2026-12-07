// Power lines of one chunk (P4-01 rules, final look P4-06; GAME_DESIGN proto-4 §2): pylons and sagging wires, our own
// shapes. A pylon stands on every end, bend and crossing of a line and on every third tile of a straight run (by
// position, so a pylon stays put when the line grows); between two pylons of one run hang two wires, sagging in the
// middle. A line that ends by a zone or a building ends at its last pylon — no wire into nothing; a line that jumps a
// road (P4-01: a gap of up to three tiles) carries its wires across it to the pylon on the other side.
//
// - Pylon: a tapered four-sided mast with a cross-arm across the line (a bend or a crossing gets two, one per axis)
//   and an insulator hanging from each arm end.
// - Wires: thin ribbons in a few straight pieces along a sag, drawn by the pylon west or north of the span (each span
//   once, even across a chunk border); a chunk's mesh may reach `WIRE_REACH` tiles into its east and south neighbours.

import type { WorldChange } from '../../core/events.ts';
import type { GameState } from '../../core/state.ts';
import type { TileRect } from '../../core/types.ts';
import { chunkIdOf, chunksInRect, type ChunkId, type DirtyChannel } from '../../core/world/chunks.ts';
import { PowerLineCode, type World } from '../../core/world/world.ts';
import { MeshBuilder, type MeshData, type Vec3 } from '../../procgen/mesh-data.ts';
import { hex } from '../../procgen/palette.ts';
import type { MeshBounds } from '../mesh-convert.ts';
import type { ChunkLayer } from './chunk-manager.ts';
import { terrainOf, type TerrainSampler } from '../terrain/height-sampler.ts';

/** Height of a pylon to the top of its mast (tile units). */
export const POLE_HEIGHT = 0.78;
/** Height of the cross-arm, where the wires hang. */
const ARM_Y = 0.66;
/** Half length of a cross-arm: the wires hang this far either side of the line. */
const ARM_HALF = 0.17;
/** Insulators hang this far under the arm; the wire is tied at their bottom. */
const INSULATOR = 0.05;
const WIRE_Y = ARM_Y - INSULATOR;
/** How much a wire sags at the middle of a span, per tile of span. */
const SAG_PER_TILE = 0.035;
/** Half thickness of a wire ribbon. */
const WIRE_HALF = 0.006;
/** Pieces a wire is drawn in along its sag. */
const WIRE_PIECES = 6;
/** The widest road gap a line jumps (P4-01: `lineRoute`'s MAX_GAP). */
export const MAX_GAP = 3;
/** How far a chunk's wires reach into the next chunks east and south: a span of a run or a jump. */
export const WIRE_REACH = MAX_GAP + 1;

const MAST = hex(0x6f747a);
const MAST_DARK = hex(0x4d5257);
const ARM = hex(0x5a5f65);
const INSULATOR_COLOR = hex(0x8fb0c4);
const WIRE = hex(0x2b2d30);
const PIER = hex(0x8f8c86);

function isLine(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height && world.powerLine[y * world.width + x] === PowerLineCode.Line;
}

function isRoad(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height && world.road[y * world.width + x] !== 0;
}

/** Which of the four neighbours of a line tile are line tiles: north (−y), east (+x), south (+y), west (−x). */
export function lineLinks(world: World, x: number, y: number): [boolean, boolean, boolean, boolean] {
  return [isLine(world, x, y - 1), isLine(world, x + 1, y), isLine(world, x, y + 1), isLine(world, x - 1, y)];
}

/**
 * Whether a line tile stands a pylon: an end (one link or none), a bend or a crossing (links not on one axis), or
 * every third tile of a straight run (by position, so a pylon stays put when the line grows).
 */
export function hasPole(world: World, x: number, y: number): boolean {
  const [n, e, s, w] = lineLinks(world, x, y);
  const links = Number(n) + Number(e) + Number(s) + Number(w);
  if (links <= 1) return true;
  const straight = (n && s && !e && !w) || (e && w && !n && !s);
  if (!straight) return true;
  return (n ? y : x) % 3 === 0;
}

/** A span of wires from the pylon at (x, y) east (`dx` 1) or south (`dy` 1) to the next pylon, if any. */
export interface Span {
  from: [number, number];
  to: [number, number];
  /** It crosses a gap (a road) instead of following line tiles. */
  jump: boolean;
}

/**
 * The spans a pylon at (x, y) hangs east and south: along its line to the next pylon of the run, or — from the end
 * of a line facing that way — across a gap of up to `MAX_GAP` tiles to a line tile straight ahead.
 */
export function spansFrom(world: World, x: number, y: number): Span[] {
  if (!isLine(world, x, y) || !hasPole(world, x, y)) return [];
  const out: Span[] = [];
  const [n, e, s, w] = lineLinks(world, x, y);
  const links = Number(n) + Number(e) + Number(s) + Number(w);
  for (const [dx, dy, linked, back] of [[1, 0, e, w], [0, 1, s, n]] as const) {
    if (linked) {
      let tx = x + dx;
      let ty = y + dy;
      while (!hasPole(world, tx, ty)) {
        tx += dx;
        ty += dy;
      }
      out.push({ from: [x, y], to: [tx, ty], jump: false });
    } else if (links <= 1 && (back || links === 0)) {
      // The end of a line, its run coming from behind: a jump across a gap straight ahead.
      for (let k = 2; k <= MAX_GAP + 1; k++) {
        const tx = x + dx * k;
        const ty = y + dy * k;
        // Only over a road (the gap a line jumps): never a wire over a building or into a zone.
        if (!isRoad(world, tx - dx, ty - dy)) break;
        if (isLine(world, tx, ty)) {
          out.push({ from: [x, y], to: [tx, ty], jump: true });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Where a pylon on tile (x, y) stands (P5-01): the ground at the tile's centre, or the water's surface over a water
 * tile — a line may cross water, its pylons standing on piers from the bed up.
 */
export function poleBase(terrain: TerrainSampler, x: number, y: number): number {
  return terrain.flat ? 0 : terrain.surfaceY(x + 0.5, y + 0.5);
}

/** A pylon: tapered mast, cross-arm(s) across the line, insulators at the arm ends. */
function pylon(b: MeshBuilder, world: World, terrain: TerrainSampler, x: number, y: number): void {
  const cx = x + 0.5;
  const cz = y + 0.5;
  const base = poleBase(terrain, x, y);
  if (!terrain.flat) {
    // A pier from the bed in the water, or a deeper footing on a slope.
    const ground = terrain.groundY(cx, cz);
    if (ground < base - 1e-4) b.box(cx - 0.09, ground - 0.03, cz - 0.09, cx + 0.09, base + 0.03, cz + 0.09, PIER);
    else b.box(cx - 0.07, base - 0.06, cz - 0.07, cx + 0.07, base, cz + 0.07, MAST_DARK, { top: null });
  }
  b.push().translate(0, base, 0);
  pylonBody(b, cx, cz, lineLinks(world, x, y));
  b.pop();
}

function pylonBody(b: MeshBuilder, cx: number, cz: number, links: [boolean, boolean, boolean, boolean]): void {
  const [n, e, s, w] = links;
  const ns = n || s;
  const ew = e || w;
  // A four-sided frustum (a lattice mast seen from afar) on a small concrete footing.
  b.box(cx - 0.07, 0, cz - 0.07, cx + 0.07, 0.03, cz + 0.07, MAST_DARK);
  b.cylinder(cx, cz, 0.075, 0.03, POLE_HEIGHT, 4, MAST, { topRadius: 0.022, startAngle: Math.PI / 4, top: MAST_DARK });
  // Arms: across x for a north–south line, across z for an east–west one; both at a bend, a crossing or a lone pylon.
  const armsX = ns || !ew;
  const armsZ = ew || !ns;
  const t = 0.018;
  if (armsX) {
    b.box(cx - ARM_HALF, ARM_Y - t, cz - t, cx + ARM_HALF, ARM_Y + t, cz + t, ARM);
    for (const sx of [-1, 1]) b.box(cx + sx * ARM_HALF - 0.012, WIRE_Y, cz - 0.012, cx + sx * ARM_HALF + 0.012, ARM_Y - t, cz + 0.012, INSULATOR_COLOR);
  }
  if (armsZ) {
    b.box(cx - t, ARM_Y - t, cz - ARM_HALF, cx + t, ARM_Y + t, cz + ARM_HALF, ARM);
    for (const sz of [-1, 1]) b.box(cx - 0.012, WIRE_Y, cz + sz * ARM_HALF - 0.012, cx + 0.012, ARM_Y - t, cz + sz * ARM_HALF + 0.012, INSULATOR_COLOR);
  }
  // A short top spire.
  b.box(cx - 0.01, POLE_HEIGHT, cz - 0.01, cx + 0.01, POLE_HEIGHT + 0.05, cz + 0.01, MAST_DARK);
}

/** One wire from `a` to `b` (both at wire height) sagging `sag` at the middle, as a two-sided vertical ribbon. */
function wire(b: MeshBuilder, a: Vec3, c: Vec3, sag: number): void {
  const point = (t: number): Vec3 => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (c[2] - a[2]) * t];
  let prev = point(0);
  for (let k = 1; k <= WIRE_PIECES; k++) {
    const next = point(k / WIRE_PIECES);
    const p0: Vec3 = [prev[0], prev[1] - WIRE_HALF, prev[2]];
    const p1: Vec3 = [next[0], next[1] - WIRE_HALF, next[2]];
    const p2: Vec3 = [next[0], next[1] + WIRE_HALF, next[2]];
    const p3: Vec3 = [prev[0], prev[1] + WIRE_HALF, prev[2]];
    b.quad(p0, p1, p2, p3, WIRE);
    b.quad(p3, p2, p1, p0, WIRE);
    prev = next;
  }
}

/** Both wires of a span, tied to the arm ends across its direction. */
function spanWires(b: MeshBuilder, terrain: TerrainSampler, span: Span): void {
  const [x0, y0] = span.from;
  const [x1, y1] = span.to;
  const h0 = WIRE_Y + poleBase(terrain, x0, y0);
  const h1 = WIRE_Y + poleBase(terrain, x1, y1);
  const alongX = y0 === y1;
  const length = Math.abs(x1 - x0) + Math.abs(y1 - y0);
  const sag = SAG_PER_TILE * length;
  for (const side of [-1, 1]) {
    const ox = alongX ? 0 : side * ARM_HALF;
    const oz = alongX ? side * ARM_HALF : 0;
    wire(b, [x0 + 0.5 + ox, h0, y0 + 0.5 + oz], [x1 + 0.5 + ox, h1, y1 + 0.5 + oz], sag);
  }
}

/** The line tiles of `rect` as geometry: pylons, and the wires of the spans that start there. */
export function buildNetworksChunk(state: GameState, rect: TileRect): MeshData | null {
  const { world } = state;
  const terrain = terrainOf(state);
  const b = new MeshBuilder({ ao: null });
  let any = false;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (!isLine(world, x, y) || !hasPole(world, x, y)) continue;
      any = true;
      pylon(b, world, terrain, x, y);
      for (const span of spansFrom(world, x, y)) spanWires(b, terrain, span);
    }
  }
  return any ? b.build() : null;
}

/**
 * Chunks a change makes stale: those with a changed line tile, and every chunk within `WIRE_REACH` tiles of it — a
 * pylon there may gain or lose a span, and a neighbour's pylon looks at it.
 */
export function networkChunksFor(change: WorldChange, world: World): Set<ChunkId> {
  const out = new Set<ChunkId>(change.dirty.chunks.networks);
  const r = WIRE_REACH;
  for (const i of change.dirty.tiles.networks) {
    const x = i % world.width;
    const y = (i - x) / world.width;
    for (const id of chunksInRect(world, { x: x - r, y: y - r, w: 2 * r + 1, h: 2 * r + 1 })) out.add(id);
    out.add(chunkIdOf(world, x, y));
  }
  return out;
}

export class NetworkLayer implements ChunkLayer {
  readonly id = 'networks';
  readonly channels: readonly DirtyChannel[] = ['networks'];
  readonly castShadows = true;
  readonly receiveShadows = true;

  affectedChunks(change: WorldChange, world: World): Set<ChunkId> {
    return networkChunksFor(change, world);
  }

  build(state: GameState, _chunk: ChunkId, rect: TileRect): MeshData | null {
    return buildNetworksChunk(state, rect);
  }

  bounds(rect: TileRect, state?: GameState): MeshBounds {
    const terrain = state ? terrainOf(state) : null;
    const area = { x: rect.x, y: rect.y, w: rect.w + WIRE_REACH, h: rect.h + WIRE_REACH };
    const { min, max } = terrain && !terrain.flat ? terrain.footprintRange(area) : { min: 0, max: 0 };
    const top = terrain?.hasWater ? Math.max(max, terrain.waterY) : max;
    const low = Math.min(0, min - 0.06);
    return { min: [rect.x, low, rect.y], max: [rect.x + rect.w + WIRE_REACH, top + POLE_HEIGHT + 0.05, rect.y + rect.h + WIRE_REACH] };
  }
}
