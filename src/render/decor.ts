// Decor on the map (D-17, D-37): one host mesh per decor template for the whole map, drawn with
// thin instances. Trees come from the `tree` layer (`treeTransforms`), street lamps from `roadMask`
// (`lampPositions`, straight pieces only, on the sidewalk of streets and the shoulder of the highway).
// Trees under buildings and roads are never drawn.
//
// `DecorStore` keeps, per template, a growable matrix buffer and the tile of every slot, and per tile
// the (template, slot) pairs it owns: a tile edit removes its instances by swap-remove (the last
// instance moves into the hole) and appends the new ones, so nothing is rebuilt map-wide. The hosts
// then re-upload only the templates that changed (`thinInstanceBufferUpdated`).

import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Material } from '@babylonjs/core/Materials/material';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { WorldChange } from '../core/events.ts';
import type { GameState } from '../core/state.ts';
import { RoadType, type TileIndex } from '../core/types.ts';
import type { GameSession } from '../game/session.ts';
import { DECOR_IDS, DECOR_TEMPLATES, decorMatrix, lampPositions, treeTransforms, type DecorId, type DecorInstance } from '../procgen/decor/index.ts';
import type { ShadowCasterSink } from './chunks/chunk-manager.ts';
import { ROAD } from './chunks/road-pieces.ts';
import { toMesh } from './mesh-convert.ts';
import { roadSurfaceY } from './terrain/bridges.ts';
import { terrainOf } from './terrain/height-sampler.ts';

/** Trees on a slope sink this much per unit of rise across the tile, so their trunks never hang over the ground. */
const TREE_SINK = 0.08;

const FLOATS = 16;
const INITIAL_CAPACITY = 64;

/** Lamp foot height: on the sidewalk slab of a street, on the painted shoulder of the highway (D-38). */
export const LAMP_BASE: Readonly<Record<'road' | 'highway', number>> = { road: ROAD.sidewalkTop, highway: ROAD.paint };

/**
 * Decor instances of one tile in world coordinates: lamps on a straight road or highway tile, the
 * trees (and undergrowth) of a `tree` tile without a building, nothing otherwise.
 */
export function tileDecor(state: GameState, i: TileIndex): DecorInstance[] {
  const { world } = state;
  const x = i % world.width;
  const y = (i - x) / world.width;
  const terrain = terrainOf(state);
  const road = world.road[i] ?? RoadType.None;
  if (road !== RoadType.None) {
    const base = road === RoadType.Highway ? LAMP_BASE.highway : LAMP_BASE.road;
    const lamps = lampPositions(world.roadMask[i] ?? 0, x, y);
    // On terrain (P5-01): on the road's surface there — the ground, a ramp or a bridge deck.
    if (terrain.flat) return lamps.map((lamp) => ({ ...lamp, y: base }));
    return lamps.map((lamp) => ({ ...lamp, y: base + roadSurfaceY(world, terrain, x, y, lamp.x, lamp.z) }));
  }
  const tree = world.tree[i] ?? 0;
  if (tree === 0 || world.building[i] !== 0) return [];
  const trees = treeTransforms(x, y, tree, state.meta.seed);
  if (terrain.flat) return trees;
  const { min, max } = terrain.footprintRange({ x, y, w: 1, h: 1 });
  const sink = TREE_SINK * (max - min);
  return trees.map((t) => ({ ...t, y: terrain.groundY(t.x, t.z) - sink }));
}

/** Matrices of one template's instances; slots stay dense (`0..count-1`). */
export class InstanceBuffer {
  data = new Float32Array(INITIAL_CAPACITY * FLOATS);
  /** Owner tile of every slot. */
  tiles = new Int32Array(INITIAL_CAPACITY);
  count = 0;

  get capacity(): number {
    return this.tiles.length;
  }

  /** Appends an instance; doubles the buffers when full. Returns its slot. */
  add(tile: TileIndex, inst: DecorInstance): number {
    if (this.count === this.capacity) {
      const data = new Float32Array(this.data.length * 2);
      data.set(this.data);
      const tiles = new Int32Array(this.tiles.length * 2);
      tiles.set(this.tiles);
      this.data = data;
      this.tiles = tiles;
    }
    const slot = this.count++;
    decorMatrix(inst, this.data, slot * FLOATS);
    this.tiles[slot] = tile;
    return slot;
  }

  /** Swap-remove: the last instance moves into `slot`. Returns the tile of the moved one, or −1. */
  removeAt(slot: number): number {
    const last = --this.count;
    if (slot === last) return -1;
    this.data.copyWithin(slot * FLOATS, last * FLOATS, last * FLOATS + FLOATS);
    const moved = this.tiles[last]!;
    this.tiles[slot] = moved;
    return moved;
  }
}

/** All decor instances of the map by template, plus which tile owns which slots. */
export class DecorStore {
  readonly buffers: InstanceBuffer[] = DECOR_IDS.map(() => new InstanceBuffer());
  /** Templates whose buffers changed since the last `takeChanged`. */
  readonly #changed = new Set<number>();
  /** Per tile: flat (template index, slot) pairs. */
  readonly #tiles = new Map<TileIndex, number[]>();
  readonly #templateIndex = new Map<DecorId, number>(DECOR_IDS.map((id, k) => [id, k]));

  get instanceCount(): number {
    return this.buffers.reduce((sum, b) => sum + b.count, 0);
  }

  get tileCount(): number {
    return this.#tiles.size;
  }

  /** Replaces the instances of `tile`. */
  setTile(tile: TileIndex, instances: readonly DecorInstance[]): void {
    this.clearTile(tile);
    if (instances.length === 0) return;
    const pairs: number[] = [];
    for (const inst of instances) {
      const t = this.#templateIndex.get(inst.template);
      if (t === undefined) throw new RangeError(`DecorStore: unknown template ${inst.template}`);
      pairs.push(t, this.buffers[t]!.add(tile, inst));
      this.#changed.add(t);
    }
    this.#tiles.set(tile, pairs);
  }

  clearTile(tile: TileIndex): void {
    const pairs = this.#tiles.get(tile);
    if (!pairs) return;
    // Pop before removing: a moved instance of this very tile is then still found and re-pointed.
    while (pairs.length > 0) {
      const slot = pairs.pop()!;
      const t = pairs.pop()!;
      const buffer = this.buffers[t]!;
      const from = buffer.count - 1;
      const moved = buffer.removeAt(slot);
      if (moved >= 0) this.#repoint(moved, t, from, slot);
      this.#changed.add(t);
    }
    this.#tiles.delete(tile);
  }

  /** Slots of `tile` per template (tests, debugging). */
  slotsOf(tile: TileIndex): { template: DecorId; slot: number }[] {
    const pairs = this.#tiles.get(tile) ?? [];
    const out: { template: DecorId; slot: number }[] = [];
    for (let k = 0; k < pairs.length; k += 2) out.push({ template: DECOR_IDS[pairs[k]!]!, slot: pairs[k + 1]! });
    return out;
  }

  clear(): void {
    for (let t = 0; t < this.buffers.length; t++) {
      if (this.buffers[t]!.count > 0) this.#changed.add(t);
      this.buffers[t]!.count = 0;
    }
    this.#tiles.clear();
  }

  /** Template indices changed since the last call. */
  takeChanged(): number[] {
    const out = [...this.#changed].sort((a, b) => a - b);
    this.#changed.clear();
    return out;
  }

  #repoint(tile: TileIndex, template: number, from: number, to: number): void {
    const pairs = this.#tiles.get(tile);
    if (!pairs) throw new Error(`DecorStore: tile ${tile} owns no instances`);
    for (let k = 0; k < pairs.length; k += 2) {
      if (pairs[k] === template && pairs[k + 1] === from) {
        pairs[k + 1] = to;
        return;
      }
    }
    throw new Error(`DecorStore: tile ${tile} does not own slot ${from} of template ${template}`);
  }
}

export interface DecorLayerOptions {
  material: Material;
  shadows?: ShadowCasterSink | null;
}

/** What decor needs from the session: the current state and its change feed. */
export type DecorSource = Pick<GameSession, 'state' | 'onChange'>;

/** The map's decor: host meshes, the instance store and the tiles waiting for an update. */
export class DecorLayer {
  readonly store = new DecorStore();
  readonly hosts: readonly Mesh[];
  readonly #session: DecorSource;
  readonly #shadows: ShadowCasterSink | null;
  readonly #pending = new Set<TileIndex>();
  /** Buffer currently bound to each host (a grown buffer must be bound again). */
  readonly #bound: Float32Array[] = [];
  readonly #unsubscribe: () => void;
  #full = true;
  #updatedTiles = 0;

  constructor(scene: Scene, session: DecorSource, options: DecorLayerOptions) {
    this.#session = session;
    this.#shadows = options.shadows ?? null;
    this.hosts = DECOR_TEMPLATES.map((t, k) => {
      const host = toMesh(`decor-${t.id}`, t.meshData, scene);
      host.material = options.material;
      host.isPickable = false;
      host.receiveShadows = true;
      // Instances span the whole map: no per-frame culling or bounding-box sync for the hosts.
      host.alwaysSelectAsActiveMesh = true;
      host.doNotSyncBoundingInfo = true;
      const buffer = this.store.buffers[k]!;
      host.thinInstanceSetBuffer('matrix', buffer.data, FLOATS, false);
      this.#bound[k] = buffer.data;
      host.thinInstanceCount = 0;
      host.freezeWorldMatrix();
      host.setEnabled(false);
      this.#shadows?.addShadowCaster(host, false);
      return host;
    });
    this.#unsubscribe = session.onChange((change) => this.#onChange(change));
  }

  /** Tiles updated by the last `update`. */
  get updatedTiles(): number {
    return this.#updatedTiles;
  }

  /** Instances per template id (debugging, e2e). */
  counts(): Record<DecorId, number> {
    return Object.fromEntries(DECOR_IDS.map((id, k) => [id, this.store.buffers[k]!.count])) as Record<DecorId, number>;
  }

  /**
   * Applies pending tile changes (everything after a new game or load) and syncs the GPU buffers.
   * Returns whether any instance changed (the shadow map then needs a redraw, T19).
   */
  update(): boolean {
    const state = this.#session.state;
    let tiles = 0;
    if (this.#full) {
      this.#full = false;
      this.#pending.clear();
      this.store.clear();
      const size = state.world.width * state.world.height;
      for (let i = 0; i < size; i++) this.store.setTile(i, tileDecor(state, i));
      tiles = size;
    } else if (this.#pending.size > 0) {
      for (const i of this.#pending) this.store.setTile(i, tileDecor(state, i));
      tiles = this.#pending.size;
      this.#pending.clear();
    }
    this.#updatedTiles = tiles;
    let changed = false;
    for (const k of this.store.takeChanged()) {
      this.#sync(k);
      changed = true;
    }
    return changed;
  }

  dispose(): void {
    this.#unsubscribe();
    for (const host of this.hosts) {
      this.#shadows?.removeShadowCaster(host, false);
      host.dispose(false, false);
    }
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.#full = true;
      return;
    }
    // Trees come and go on `decor`; lamps follow road masks (`roads` includes changed neighbours);
    // a building on a tree tile hides its trees.
    const { tiles } = change.dirty;
    for (const channel of ['decor', 'roads', 'buildings'] as const) for (const i of tiles[channel]) this.#pending.add(i);
  }

  #sync(k: number): void {
    const host = this.hosts[k]!;
    const buffer = this.store.buffers[k]!;
    if (this.#bound[k] !== buffer.data) {
      host.thinInstanceSetBuffer('matrix', buffer.data, FLOATS, false);
      this.#bound[k] = buffer.data;
    }
    host.thinInstanceCount = buffer.count;
    if (buffer.count > 0) host.thinInstanceBufferUpdated('matrix');
    // With no instances Babylon would draw the host itself at the origin.
    host.setEnabled(buffer.count > 0);
  }
}
