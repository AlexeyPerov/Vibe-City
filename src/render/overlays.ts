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
//
// The maps of P2-11 (parks, services, waste) colour derived data of the whole city (`mapData`: the
// service allocation, risks, the park field, backlogs) that changes without dirty tiles — a month
// close, funding. They recompute it and recolour every block at most every `MAP_DATA_INTERVAL_MS`
// while the city changes, at once on a mode or view switch, a month close, a funding change or a load.
//
// Patterns (P2-D59): next to its colour each tile gets a pattern code (stripes where nothing serves it)
// in a second per-vertex buffer, `tilePattern`, which the material's `TilePatternPlugin` turns into
// stripes. A block whose tiles had and have no pattern skips that upload.

import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { BALANCE } from '../core/config/balance.ts';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { diagnosticsContext, type DiagnosticsContext } from '../core/sim/diagnostics.ts';
import { isServiceMap, mapData, viewOf, type MapData, type MapKind, type MapView } from '../core/sim/maps.ts';
import type { GameState } from '../core/state.ts';
import { fundingKey } from '../core/sim/funding.ts';
import { CHUNK_SIZE, chunkColumns, chunksInRect, type ChunkId } from '../core/world/chunks.ts';
import type { TileRect } from '../core/types.ts';
import type { World } from '../core/world/world.ts';
import type { Unsubscribe } from '../game/session.ts';
import type { ChunkSource } from './chunks/chunk-manager.ts';
import { dimmedOver, isDataMode, nextOverlayMode, overlayTileColor, SCENE_DIM, UNDERGROUND_DIM, type OverlayKind, type OverlayMode } from './overlay-modes.ts';
import { TILE_PATTERN_KIND, TilePatternPlugin } from './tile-pattern-plugin.ts';
import { terrainOf, type TerrainSampler } from './terrain/height-sampler.ts';

/** Height of the overlay quads: above every ground detail (highway divider 0.014, helpers ≤ 0.024). */
export const OVERLAY_Y = 0.03;
/** Overlay blocks are this many chunks across (2 → 32×32 tiles). */
export const BLOCK_CHUNKS = 2;
const BLOCK_TILES = BLOCK_CHUNKS * CHUNK_SIZE;
/** A road change alters the "road nearby, not connected" state of tiles this far away. */
const ROAD_REACH = BALANCE.roads.accessRadius;

/** Shortest real time between two recomputations of a P2-11 map while the city changes. */
export const MAP_DATA_INTERVAL_MS = 500;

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
  /** View of the service maps (P2-11). */
  view: MapView;
  /** P2-11 map data computed so far. */
  dataBuilds: number;
  /** Block meshes made so far (they live as long as the map size). */
  meshes: number;
  /** Blocks recoloured since start. */
  recolored: number;
  /** The last recolouring (a mode switch or the changes of a frame) and the slowest one, ms. */
  lastMs: number;
  maxMs: number;
  /** Tiles drawn with a pattern now (stripes where nothing serves them, P2-D59). */
  patterned: number;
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

/** What the layer reads: the world and its changes; month closes and other events when available. */
/** `diagnostics`: the session's allocation of the moment, shared with the HUD and the markers (P2-13). */
export type OverlaySource = ChunkSource & {
  onEvents?: (listener: (events: SimEvent[]) => void) => () => void;
  diagnostics?: () => DiagnosticsContext;
};

/** Every funding level of the city (departments and buildings' own, P3-02). */
function fundingSignature(state: GameState): string {
  return fundingKey(state);
}

interface Slot {
  mesh: Mesh;
  /** Tile rect of the block and its colour buffer (4 vertices × RGBA per tile, row by row). */
  rect: TileRect;
  colors: Float32Array;
  /** Pattern code per vertex (4 per tile, `patternCode`) and how many tiles have one. */
  patterns: Float32Array;
  patterned: number;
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
  new TilePatternPlugin(m, 'attribute'); // registers itself with the material
  return m;
}

/**
 * Corner positions of a block's tile quads, `OVERLAY_Y` over the ground or the water (P5-01: the quads lie on the
 * terrain; drawn without a depth test, they need not follow every crease of it).
 */
export function blockPositions(rect: TileRect, terrain: TerrainSampler | null): Float32Array {
  const positions = new Float32Array(rect.w * rect.h * 12);
  const top = (x: number, z: number): number => OVERLAY_Y + (terrain && !terrain.flat ? terrain.surfaceY(x, z) : 0);
  let t = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++, t++) {
      positions.set([x, top(x, y), y, x + 1, top(x + 1, y), y, x + 1, top(x + 1, y + 1), y + 1, x, top(x, y + 1), y + 1], t * 12);
    }
  }
  return positions;
}

/** Quads of a block's tiles on the terrain, wound like D-25 (front face up). */
function blockGeometry(rect: Slot['rect'], terrain: TerrainSampler | null): VertexData {
  const n = rect.w * rect.h;
  const positions = blockPositions(rect, terrain);
  const normals = new Float32Array(n * 12);
  const indices = new Uint32Array(n * 6);
  let t = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++, t++) {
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
  readonly #session: OverlaySource;
  readonly #now: () => number;
  readonly #name: string;
  readonly #dim: number;
  readonly #alphaScale: number;
  readonly #listeners = new Set<(mode: OverlayMode) => void>();
  readonly #dirty = new Set<BlockId>();
  readonly #unsubscribe: (() => void)[];
  #material: StandardMaterial | null = null;
  #slots: Slot[] = [];
  #columns = 0;
  #rows = 0;
  #terrain: TerrainSampler | null = null;
  #mode: OverlayMode = 'none';
  #view: MapView = 'coverage';
  #all = true;
  #stats = { recolored: 0, lastMs: 0, maxMs: 0, dataBuilds: 0 };
  /** P2-11 map data of the shown mode; stale after changes, rebuilt now when forced, else throttled. */
  #data: MapData | null = null;
  #dataStale = true;
  #dataForced = true;
  #dataAt = Number.NEGATIVE_INFINITY;
  #funding = '';

  constructor(scene: Scene, session: OverlaySource, options: OverlayOptions = {}) {
    this.#scene = scene;
    this.#session = session;
    this.#now = options.now ?? (() => performance.now());
    this.#name = options.name ?? 'overlay';
    this.#dim = options.dim ?? SCENE_DIM;
    this.#alphaScale = options.alphaScale ?? 1;
    this.#unsubscribe = [session.onChange((change) => this.#onChange(change))];
    if (session.onEvents) this.#unsubscribe.push(session.onEvents((events) => this.#onEvents(events)));
  }

  /**
   * Recolours every block on the next `update`: for data that changes without a dirty tile (funding,
   * a month's service allocation — the maps of P2-11 recompute their data too). Free while no mode is shown.
   */
  invalidate(): void {
    if (this.#mode === 'none') return;
    this.#all = true;
    this.#forceData();
  }

  /** View of the service maps: the actual coverage of each building or the indicator it moves. */
  get view(): MapView {
    return this.#view;
  }

  /**
   * Switches the service maps' view; shown at once when a service map is on. One choice for every service map:
   * a map without the chosen view (hazard is the fire map's only, P3-12) shows its coverage (`viewOf`).
   */
  setView(view: MapView): void {
    if (view === this.#view) return;
    this.#view = view;
    if (isDataMode(this.#mode) && isServiceMap(this.#mode)) {
      this.#forceData();
      this.update();
    }
    for (const listener of this.#listeners) listener(this.#mode);
  }

  /** The map data drawn now (P2-11 modes), `null` for the other modes. */
  get data(): MapData | null {
    return isDataMode(this.#mode) ? this.#data : null;
  }

  get mode(): OverlayMode {
    return this.#mode;
  }

  get stats(): OverlayStats {
    let patterned = 0;
    if (this.#mode !== 'none') for (const slot of this.#slots) patterned += slot.patterned;
    return { mode: this.#mode, view: this.#view, meshes: this.#slots.length, patterned, ...this.#stats };
  }

  /** Shows a mode (`none` hides the overlay); the colours are ready in the same frame. */
  setMode(mode: OverlayMode): void {
    if (mode === this.#mode) return;
    this.#mode = mode;
    if (mode === 'none') {
      for (const slot of this.#slots) slot.mesh.setEnabled(false);
    } else {
      this.#all = true;
      this.#forceData();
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

  /** Store contract: `run` is called right away and on every mode or view change. */
  subscribe(run: (mode: OverlayMode) => void): Unsubscribe {
    this.#listeners.add(run);
    run(this.#mode);
    return () => this.#listeners.delete(run);
  }

  /** Recolours the blocks changed since the last call (every block after a switch or a new map). Returns how many. */
  update(): number {
    const mode = this.#mode;
    if (mode === 'none') return 0;
    if (isDataMode(mode)) this.#refreshData(mode);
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
    for (const off of this.#unsubscribe.splice(0)) off();
    this.#disposeMeshes();
    this.#material?.dispose();
    this.#material = null;
    this.#listeners.clear();
  }

  #forceData(): void {
    this.#dataStale = true;
    this.#dataForced = true;
  }

  /**
   * A P2-11 map: rebuilds its data when stale — at once when forced or funding moved, else at most every
   * `MAP_DATA_INTERVAL_MS` — and then recolours every block (the data covers the whole city).
   */
  #refreshData(mode: MapKind): void {
    const state = this.#session.state;
    const funding = fundingSignature(state);
    if (funding !== this.#funding) {
      this.#funding = funding;
      this.#forceData();
    }
    if (this.#data?.kind !== mode || (isServiceMap(mode) && this.#data.view !== viewOf(mode, this.#view))) this.#forceData();
    this.#dirty.clear();
    if (!this.#dataStale) return;
    const now = this.#now();
    if (!this.#dataForced && now - this.#dataAt < MAP_DATA_INTERVAL_MS) return;
    this.#data = mapData(state, mode, this.#view, isServiceMap(mode) ? (this.#session.diagnostics?.() ?? diagnosticsContext(state)) : null);
    this.#stats.dataBuilds += 1;
    this.#dataAt = now;
    this.#dataStale = false;
    this.#dataForced = false;
    this.#all = true;
  }

  #onEvents(events: readonly SimEvent[]): void {
    // A month close moves indicators, backlogs and landfills without dirty tiles.
    if (isDataMode(this.#mode) && events.some((e) => e.kind === 'monthStarted' || e.kind === 'localFire')) this.#forceData();
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.#all = true;
      this.#dirty.clear();
      this.#forceData();
      return;
    }
    if (isDataMode(this.#mode)) {
      this.#dataStale = true;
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
    const { rect, colors, patterns } = slot;
    const had = slot.patterned;
    let patterned = 0;
    let o = 0;
    let p = 0;
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++, o += 16, p += 4) {
        const pattern = overlayTileColor(mode, world, x, y, colors, o, this.#data);
        if (this.#alphaScale !== 1) colors[o + 3] = (colors[o + 3] ?? 0) * this.#alphaScale;
        // The Underground view steps the surface further back (P4-02); the zoning view's own dim stays as set.
        dimmedOver(colors, o, mode === 'underground' && this.#dim === SCENE_DIM ? UNDERGROUND_DIM : this.#dim);
        colors.copyWithin(o + 4, o, o + 4);
        colors.copyWithin(o + 8, o, o + 8);
        if (pattern !== 0) patterned++;
        if (pattern !== 0 || had > 0) patterns.fill(pattern, p, p + 4);
      }
    }
    slot.patterned = patterned;
    slot.mesh.updateVerticesData(VertexBuffer.ColorKind, colors, false, false);
    if (patterned > 0 || had > 0) slot.mesh.updateVerticesData(TILE_PATTERN_KIND, patterns, false, false);
  }

  /** One mesh per block of the current map; a map of another size gets new ones, another terrain new heights. */
  #ensureMeshes(): void {
    const world = this.#session.state.world;
    const columns = blockColumns(world);
    const rows = blockRows(world);
    const terrain = terrainOf(this.#session.state);
    if (columns === this.#columns && rows === this.#rows && this.#slots.length > 0) {
      if (terrain === this.#terrain) return;
      this.#terrain = terrain;
      for (const slot of this.#slots) {
        slot.mesh.updateVerticesData(VertexBuffer.PositionKind, blockPositions(slot.rect, terrain), false, false);
        slot.mesh.refreshBoundingInfo();
      }
      return;
    }
    this.#terrain = terrain;
    this.#disposeMeshes();
    this.#columns = columns;
    this.#rows = rows;
    const material = (this.#material ??= overlayMaterial(this.#scene, this.#name));
    for (let id = 0; id < columns * rows; id++) {
      const rect = blockRect(world, id);
      const mesh = new Mesh(`${this.#name}-${id}`, this.#scene);
      const vd = blockGeometry(rect, terrain);
      vd.applyToMesh(mesh, true);
      const patterns = new Float32Array(rect.w * rect.h * 4);
      mesh.setVerticesData(TILE_PATTERN_KIND, patterns, true, 1);
      mesh.material = material;
      mesh.hasVertexAlpha = true;
      mesh.alphaIndex = 0; // first among the transparent meshes: helpers draw over it
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      mesh.setEnabled(this.#mode !== 'none');
      this.#slots.push({ mesh, rect, colors: vd.colors as Float32Array, patterns, patterned: 0 });
    }
  }

  #disposeMeshes(): void {
    for (const slot of this.#slots) slot.mesh.dispose(false, false);
    this.#slots = [];
    this.#columns = 0;
    this.#rows = 0;
  }
}
