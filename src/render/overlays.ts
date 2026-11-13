// Data overlays (T15, ARCHITECTURE §7): one flat mesh per block of 2×2 chunks (32×32 tiles), a quad
// per tile with per-vertex RGBA from overlay-modes.ts. The geometry is made once per map size;
// switching modes and world changes only rewrite the colour buffer of the blocks concerned, so
// nothing is recreated. Blocks rather than single chunks keep the overlay at +4 draw calls on 64×64
// (+16 on 128×128); recolouring a block costs well under a millisecond (D-42).
//
// Readability (D-42): the overlay is drawn on top of everything (depth test off, no depth writes)
// as the first transparent mesh, so tall buildings never hide the tiles behind them; hover frame,
// selection, previews and the grid still draw over it. The same pass dims the city under it
// (premultiplied blending: tint + (1 − alpha) · SCENE_DIM · scene), so the colours read first.

import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { BALANCE } from '../core/config/balance.ts';
import type { WorldChange } from '../core/events.ts';
import { CHUNK_SIZE, chunkColumns, chunksInRect, type ChunkId } from '../core/world/chunks.ts';
import type { TileRect } from '../core/types.ts';
import type { World } from '../core/world/world.ts';
import type { Unsubscribe } from '../game/session.ts';
import type { ChunkSource } from './chunks/chunk-manager.ts';
import { dimmedOver, nextOverlayMode, overlayTileColor, SCENE_DIM, type OverlayKind, type OverlayMode } from './overlay-modes.ts';

/** Height of the overlay quads: above every ground detail (highway divider 0.014, helpers ≤ 0.024). */
export const OVERLAY_Y = 0.03;
/** Overlay blocks are this many chunks across (2 → 32×32 tiles). */
export const BLOCK_CHUNKS = 2;
const BLOCK_TILES = BLOCK_CHUNKS * CHUNK_SIZE;
/** A road change alters the "road nearby, not connected" state of tiles this far away. */
const ROAD_REACH = BALANCE.roads.accessRadius;

/** Overlay block id: `by * blockColumns + bx`. */
export type BlockId = number;

export function blockColumns(world: World): number {
  return Math.ceil(world.width / BLOCK_TILES);
}

export function blockRows(world: World): number {
  return Math.ceil(world.height / BLOCK_TILES);
}

/** The block that holds render chunk `chunk`. */
export function blockOfChunk(world: World, chunk: ChunkId): BlockId {
  const columns = chunkColumns(world);
  const cx = chunk % columns;
  const cy = (chunk - cx) / columns;
  return Math.floor(cy / BLOCK_CHUNKS) * blockColumns(world) + Math.floor(cx / BLOCK_CHUNKS);
}

/** Tiles of a block (edge blocks are clipped to the map). */
export function blockRect(world: World, block: BlockId): TileRect {
  const columns = blockColumns(world);
  const x = (block % columns) * BLOCK_TILES;
  const y = Math.floor(block / columns) * BLOCK_TILES;
  return { x, y, w: Math.min(BLOCK_TILES, world.width - x), h: Math.min(BLOCK_TILES, world.height - y) };
}

export interface OverlayStats {
  mode: OverlayMode;
  /** Block meshes made so far (they live as long as the map size). */
  meshes: number;
  /** Blocks recoloured since start. */
  recolored: number;
  /** The last recolouring (a mode switch or the changes of a frame) and the slowest one, ms. */
  lastMs: number;
  maxMs: number;
}

export interface OverlayOptions {
  /** Clock for the timings (injectable for tests). */
  now?: () => number;
  /** Mesh name prefix (default `overlay`); a second layer (the zoning view, P2-08) needs its own. */
  name?: string;
  /** Share of the scene left under an untinted tile (default `SCENE_DIM`); 1 leaves the city as it is. */
  dim?: number;
  /** Factor on every tint's opacity (default 1): the zoning view is lighter than a map. */
  alphaScale?: number;
}

interface Slot {
  mesh: Mesh;
  /** Tile rect of the block and its colour buffer (4 vertices × RGBA per tile, row by row). */
  rect: TileRect;
  colors: Float32Array;
}

function overlayMaterial(scene: Scene, name: string): StandardMaterial {
  const m = new StandardMaterial(`${name}-map`, scene);
  m.disableLighting = true;
  m.emissiveColor = Color3.White(); // × vertex colour
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.backFaceCulling = false;
  m.transparencyMode = Material.MATERIAL_ALPHABLEND;
  m.alphaMode = Constants.ALPHA_PREMULTIPLIED; // ONE, ONE_MINUS_SRC_ALPHA; the shader multiplies rgb by alpha
  m.disableDepthWrite = true;
  m.depthFunction = Constants.ALWAYS;
  return m;
}

/** Flat quads of a block's tiles at `OVERLAY_Y`, wound like D-25 (front face up). */
function blockGeometry(rect: Slot['rect']): VertexData {
  const n = rect.w * rect.h;
  const positions = new Float32Array(n * 12);
  const normals = new Float32Array(n * 12);
  const indices = new Uint32Array(n * 6);
  let t = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++, t++) {
      positions.set([x, OVERLAY_Y, y, x + 1, OVERLAY_Y, y, x + 1, OVERLAY_Y, y + 1, x, OVERLAY_Y, y + 1], t * 12);
      for (let k = 0; k < 4; k++) normals[t * 12 + k * 3 + 1] = 1;
      const v = t * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], t * 6);
    }
  }
  const vd = new VertexData();
  vd.positions = positions;
  vd.normals = normals;
  vd.indices = indices;
  vd.colors = new Float32Array(n * 16);
  return vd;
}

export class OverlayLayer {
  readonly #scene: Scene;
  readonly #session: ChunkSource;
  readonly #now: () => number;
  readonly #name: string;
  readonly #dim: number;
  readonly #alphaScale: number;
  readonly #listeners = new Set<(mode: OverlayMode) => void>();
  readonly #dirty = new Set<BlockId>();
  readonly #unsubscribe: () => void;
  #material: StandardMaterial | null = null;
  #slots: Slot[] = [];
  #columns = 0;
  #rows = 0;
  #mode: OverlayMode = 'none';
  #all = true;
  #stats = { recolored: 0, lastMs: 0, maxMs: 0 };

  constructor(scene: Scene, session: ChunkSource, options: OverlayOptions = {}) {
    this.#scene = scene;
    this.#session = session;
    this.#now = options.now ?? (() => performance.now());
    this.#name = options.name ?? 'overlay';
    this.#dim = options.dim ?? SCENE_DIM;
    this.#alphaScale = options.alphaScale ?? 1;
    this.#unsubscribe = session.onChange((change) => this.#onChange(change));
  }

  /**
   * Recolours every block on the next `update`: for data that changes without a dirty tile (funding,
   * a month's service allocation — the maps of P2-11). Free while no mode is shown.
   */
  invalidate(): void {
    if (this.#mode !== 'none') this.#all = true;
  }

  get mode(): OverlayMode {
    return this.#mode;
  }

  get stats(): OverlayStats {
    return { mode: this.#mode, meshes: this.#slots.length, ...this.#stats };
  }

  /** Shows a mode (`none` hides the overlay); the colours are ready in the same frame. */
  setMode(mode: OverlayMode): void {
    if (mode === this.#mode) return;
    this.#mode = mode;
    if (mode === 'none') {
      for (const slot of this.#slots) slot.mesh.setEnabled(false);
    } else {
      this.#all = true;
      this.update();
      for (const slot of this.#slots) slot.mesh.setEnabled(true);
    }
    for (const listener of this.#listeners) listener(mode);
  }

  /** The `O` key: the next mode, back to `none` after the last one. */
  cycle(): OverlayMode {
    this.setMode(nextOverlayMode(this.#mode));
    return this.#mode;
  }

  /** Store contract: `run` is called right away and on every mode change. */
  subscribe(run: (mode: OverlayMode) => void): Unsubscribe {
    this.#listeners.add(run);
    run(this.#mode);
    return () => this.#listeners.delete(run);
  }

  /** Recolours the blocks changed since the last call (every block after a switch or a new map). Returns how many. */
  update(): number {
    const mode = this.#mode;
    if (mode === 'none') return 0;
    if (this.#all || this.#dirty.size > 0) {
      const start = this.#now();
      const count = this.#all ? this.#recolorAll(mode) : this.#recolorDirty(mode);
      const ms = this.#now() - start;
      this.#stats.recolored += count;
      this.#stats.lastMs = ms;
      this.#stats.maxMs = Math.max(this.#stats.maxMs, ms);
      return count;
    }
    return 0;
  }

  dispose(): void {
    this.#unsubscribe();
    this.#disposeMeshes();
    this.#material?.dispose();
    this.#material = null;
    this.#listeners.clear();
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.#all = true;
      this.#dirty.clear();
      return;
    }
    if (this.#mode === 'none' || this.#all) return; // recoloured in full when shown
    const { world } = this.#session.state;
    const { chunks, tiles } = change.dirty;
    for (const channel of ['overlays', 'ground', 'buildings', 'waste'] as const) {
      for (const id of chunks[channel]) this.#dirty.add(blockOfChunk(world, id));
    }
    for (const i of tiles.roads) {
      const x = i % world.width;
      const y = (i - x) / world.width;
      const r = ROAD_REACH;
      for (const id of chunksInRect(world, { x: x - r, y: y - r, w: 2 * r + 1, h: 2 * r + 1 })) this.#dirty.add(blockOfChunk(world, id));
    }
  }

  #recolorAll(mode: OverlayKind): number {
    this.#all = false;
    this.#dirty.clear();
    this.#ensureMeshes();
    for (const slot of this.#slots) this.#recolor(slot, mode);
    return this.#slots.length;
  }

  #recolorDirty(mode: OverlayKind): number {
    let count = 0;
    for (const id of this.#dirty) {
      const slot = this.#slots[id];
      if (slot) {
        this.#recolor(slot, mode);
        count++;
      }
    }
    this.#dirty.clear();
    return count;
  }

  #recolor(slot: Slot, mode: OverlayKind): void {
    const { world } = this.#session.state;
    const { rect, colors } = slot;
    let o = 0;
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++, o += 16) {
        overlayTileColor(mode, world, x, y, colors, o);
        if (this.#alphaScale !== 1) colors[o + 3] = (colors[o + 3] ?? 0) * this.#alphaScale;
        dimmedOver(colors, o, this.#dim);
        colors.copyWithin(o + 4, o, o + 4);
        colors.copyWithin(o + 8, o, o + 8);
      }
    }
    slot.mesh.updateVerticesData(VertexBuffer.ColorKind, colors, false, false);
  }

  /** One mesh per block of the current map; a map of another size gets new ones. */
  #ensureMeshes(): void {
    const world = this.#session.state.world;
    const columns = blockColumns(world);
    const rows = blockRows(world);
    if (columns === this.#columns && rows === this.#rows && this.#slots.length > 0) return;
    this.#disposeMeshes();
    this.#columns = columns;
    this.#rows = rows;
    const material = (this.#material ??= overlayMaterial(this.#scene, this.#name));
    for (let id = 0; id < columns * rows; id++) {
      const rect = blockRect(world, id);
      const mesh = new Mesh(`${this.#name}-${id}`, this.#scene);
      const vd = blockGeometry(rect);
      vd.applyToMesh(mesh, true);
      mesh.material = material;
      mesh.hasVertexAlpha = true;
      mesh.alphaIndex = 0; // first among the transparent meshes: helpers draw over it
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      mesh.setEnabled(this.#mode !== 'none');
      this.#slots.push({ mesh, rect, colors: vd.colors as Float32Array });
    }
  }

  #disposeMeshes(): void {
    for (const slot of this.#slots) slot.mesh.dispose(false, false);
    this.#slots = [];
    this.#columns = 0;
    this.#rows = 0;
  }
}
