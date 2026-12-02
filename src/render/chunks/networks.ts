// Power lines of one chunk (P4-01, GAME_DESIGN proto-4 §2): the simple look until P4-06 draws the final pylons and
// wires. Each line tile lays a dark strip from its centre towards every neighbouring line tile (so a line reads as
// one path across tiles and chunks) and stands a pole with a cross-arm at its ends, its bends and every third tile
// of a straight run. No wires: the strip shows where the line runs.

import type { WorldChange } from '../../core/events.ts';
import type { GameState } from '../../core/state.ts';
import type { TileRect } from '../../core/types.ts';
import { chunkIdOf, chunksInRect, type ChunkId, type DirtyChannel } from '../../core/world/chunks.ts';
import { PowerLineCode, type World } from '../../core/world/world.ts';
import { MeshBuilder, type MeshData } from '../../procgen/mesh-data.ts';
import { hex } from '../../procgen/palette.ts';
import type { MeshBounds } from '../mesh-convert.ts';
import type { ChunkLayer } from './chunk-manager.ts';

/** Height of a pole and its cross-arm (tile units). */
export const POLE_HEIGHT = 0.62;
const STRIP = hex(0x3d3a36);
const POLE = hex(0x5b5852);
const ARM = hex(0x46433e);
/** Half width of the ground strip and of a pole. */
const STRIP_HALF = 0.035;
const POLE_HALF = 0.035;
/** The strip lies just above the ground (no z-fighting with the tile). */
const STRIP_Y = 0.012;

function isLine(world: World, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < world.width && y < world.height && world.powerLine[y * world.width + x] === PowerLineCode.Line;
}

/** Which of the four neighbours of a line tile are line tiles: north (−y), east (+x), south (+y), west (−x). */
export function lineLinks(world: World, x: number, y: number): [boolean, boolean, boolean, boolean] {
  return [isLine(world, x, y - 1), isLine(world, x + 1, y), isLine(world, x, y + 1), isLine(world, x - 1, y)];
}

/**
 * Whether a line tile stands a pole: an end (one link or none), a bend or a crossing (links not on one axis), or
 * every third tile of a straight run (by position, so a pole stays put when the line grows).
 */
export function hasPole(world: World, x: number, y: number): boolean {
  const [n, e, s, w] = lineLinks(world, x, y);
  const links = Number(n) + Number(e) + Number(s) + Number(w);
  if (links <= 1) return true;
  const straight = (n && s && !e && !w) || (e && w && !n && !s);
  if (!straight) return true;
  return (n ? y : x) % 3 === 0;
}

/** The line tiles of `rect` as geometry: strips and poles. */
export function buildNetworksChunk(state: GameState, rect: TileRect): MeshData | null {
  const { world } = state;
  const b = new MeshBuilder({ ao: null });
  let any = false;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (!isLine(world, x, y)) continue;
      any = true;
      const cx = x + 0.5;
      const cz = y + 0.5;
      const [n, e, s, w] = lineLinks(world, x, y);
      // The centre square, then a half strip towards each linked neighbour (it meets the neighbour's half).
      b.box(cx - STRIP_HALF, 0, cz - STRIP_HALF, cx + STRIP_HALF, STRIP_Y, cz + STRIP_HALF, STRIP);
      if (n) b.box(cx - STRIP_HALF, 0, y, cx + STRIP_HALF, STRIP_Y, cz - STRIP_HALF, STRIP);
      if (s) b.box(cx - STRIP_HALF, 0, cz + STRIP_HALF, cx + STRIP_HALF, STRIP_Y, y + 1, STRIP);
      if (w) b.box(x, 0, cz - STRIP_HALF, cx - STRIP_HALF, STRIP_Y, cz + STRIP_HALF, STRIP);
      if (e) b.box(cx + STRIP_HALF, 0, cz - STRIP_HALF, x + 1, STRIP_Y, cz + STRIP_HALF, STRIP);
      if (!hasPole(world, x, y)) continue;
      b.box(cx - POLE_HALF, 0, cz - POLE_HALF, cx + POLE_HALF, POLE_HEIGHT, cz + POLE_HALF, POLE);
      // The cross-arm across the line's direction (along x for a north–south line).
      const alongX = n || s;
      const arm = 0.2;
      if (alongX) b.box(cx - arm, POLE_HEIGHT - 0.06, cz - 0.02, cx + arm, POLE_HEIGHT - 0.02, cz + 0.02, ARM);
      else b.box(cx - 0.02, POLE_HEIGHT - 0.06, cz - arm, cx + 0.02, POLE_HEIGHT - 0.02, cz + arm, ARM);
    }
  }
  return any ? b.build() : null;
}

/**
 * Chunks a change makes stale: those with a changed line tile, and those of its four neighbours — a neighbour's
 * strip and pole look at it.
 */
export function networkChunksFor(change: WorldChange, world: World): Set<ChunkId> {
  const out = new Set<ChunkId>(change.dirty.chunks.networks);
  for (const i of change.dirty.tiles.networks) {
    const x = i % world.width;
    const y = (i - x) / world.width;
    for (const id of chunksInRect(world, { x: x - 1, y: y - 1, w: 3, h: 3 })) out.add(id);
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

  bounds(rect: TileRect): MeshBounds {
    return { min: [rect.x, 0, rect.y], max: [rect.x + rect.w, POLE_HEIGHT, rect.y + rect.h] };
  }
}
