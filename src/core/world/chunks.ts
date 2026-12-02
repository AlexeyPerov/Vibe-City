// Chunk grid (16×16, D-17) and dirty tracking that tells the renderer what to rebuild.

import type { TileIndex, TileRect } from '../types.ts';
import { clipRect, type World } from './world.ts';

export const CHUNK_SIZE = 16;

/** Chunk id: `cy * chunkColumns(world) + cx`. */
export type ChunkId = number;

/**
 * `waste` (proto-2): street waste and landfill fill changed on these tiles — P2-05 marks it, P2-08
 * draws it. Civic buildings use `buildings` like every other building. `networks` (proto-4, P4-00): power
 * lines or pipes changed on these tiles — P4-01 and P4-02 mark it, the networks layer draws it.
 */
export const DIRTY_CHANNELS = ['ground', 'roads', 'buildings', 'decor', 'overlays', 'waste', 'networks'] as const;
export type DirtyChannel = (typeof DIRTY_CHANNELS)[number];

export function chunkColumns(world: World): number {
  return Math.ceil(world.width / CHUNK_SIZE);
}

export function chunkRows(world: World): number {
  return Math.ceil(world.height / CHUNK_SIZE);
}

export function chunkIdOf(world: World, x: number, y: number): ChunkId {
  return Math.floor(y / CHUNK_SIZE) * chunkColumns(world) + Math.floor(x / CHUNK_SIZE);
}

/** Tiles covered by a chunk (edge chunks are clipped to the world). */
export function chunkRect(world: World, id: ChunkId): TileRect {
  const cols = chunkColumns(world);
  const x = (id % cols) * CHUNK_SIZE;
  const y = Math.floor(id / cols) * CHUNK_SIZE;
  return { x, y, w: Math.min(CHUNK_SIZE, world.width - x), h: Math.min(CHUNK_SIZE, world.height - y) };
}

/** Chunks touching the in-bounds part of `rect`, in ascending id order. */
export function chunksInRect(world: World, rect: TileRect): ChunkId[] {
  const clipped = clipRect(world, rect);
  if (!clipped) return [];
  const cols = chunkColumns(world);
  const cx0 = Math.floor(clipped.x / CHUNK_SIZE);
  const cy0 = Math.floor(clipped.y / CHUNK_SIZE);
  const cx1 = Math.floor((clipped.x + clipped.w - 1) / CHUNK_SIZE);
  const cy1 = Math.floor((clipped.y + clipped.h - 1) / CHUNK_SIZE);
  const ids: ChunkId[] = [];
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) ids.push(cy * cols + cx);
  }
  return ids;
}

/** Dirty tiles and chunks per channel. Sets survive structured clone (worker-ready, D-12). */
export interface DirtySet {
  tiles: Record<DirtyChannel, Set<TileIndex>>;
  chunks: Record<DirtyChannel, Set<ChunkId>>;
}

function channelSets<T>(): Record<DirtyChannel, Set<T>> {
  return { ground: new Set(), roads: new Set(), buildings: new Set(), decor: new Set(), overlays: new Set(), waste: new Set(), networks: new Set() };
}

export function createDirtySet(): DirtySet {
  return { tiles: channelSets(), chunks: channelSets() };
}

export function markTileDirty(dirty: DirtySet, world: World, channel: DirtyChannel, i: TileIndex): void {
  dirty.tiles[channel].add(i);
  dirty.chunks[channel].add(chunkIdOf(world, i % world.width, Math.floor(i / world.width)));
}

export function markRectDirty(dirty: DirtySet, world: World, channel: DirtyChannel, rect: TileRect): void {
  const clipped = clipRect(world, rect);
  if (!clipped) return;
  for (let y = clipped.y; y < clipped.y + clipped.h; y++) {
    for (let x = clipped.x; x < clipped.x + clipped.w; x++) {
      markTileDirty(dirty, world, channel, y * world.width + x);
    }
  }
}

export function mergeDirty(into: DirtySet, from: DirtySet): DirtySet {
  for (const channel of DIRTY_CHANNELS) {
    for (const i of from.tiles[channel]) into.tiles[channel].add(i);
    for (const id of from.chunks[channel]) into.chunks[channel].add(id);
  }
  return into;
}

export function isDirtyEmpty(dirty: DirtySet): boolean {
  return DIRTY_CHANNELS.every((c) => dirty.tiles[c].size === 0 && dirty.chunks[c].size === 0);
}
