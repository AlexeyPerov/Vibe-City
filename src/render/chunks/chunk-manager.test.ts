import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorldChange, fullWorldChange, type WorldChange } from '../../core/events.ts';
import { createNewGame, type GameState } from '../../core/state.ts';
import { markTileDirty } from '../../core/world/chunks.ts';
import { MeshBuilder } from '../../procgen/mesh-data.ts';
import { ChunkManager, TIMING_WINDOW, type ChunkLayer, type ChunkSource } from './chunk-manager.ts';
import { groundLayer } from './ground.ts';

let engine: NullEngine | null = null;

afterEach(() => {
  engine?.dispose();
  engine = null;
});

/** A session stand-in whose changes the test emits by hand. */
function fakeSession(size: 32 | 64 | 128 = 64): ChunkSource & { emit(c: WorldChange): void; replace(s: GameState): void } {
  const listeners = new Set<(c: WorldChange) => void>();
  const session = {
    state: createNewGame({ seed: 7, size, createdAt: 'test' }),
    onChange(cb: (c: WorldChange) => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emit(c: WorldChange) {
      for (const cb of listeners) cb(c);
    },
    replace(s: GameState) {
      session.state = s;
      session.emit(fullWorldChange());
    },
  };
  return session;
}

function setup(size: 32 | 64 | 128 = 64, now?: () => number) {
  engine = new NullEngine();
  const scene = new Scene(engine);
  const session = fakeSession(size);
  const casters: AbstractMesh[] = [];
  const shadows = {
    addShadowCaster: (m: AbstractMesh) => casters.push(m),
    removeShadowCaster: (m: AbstractMesh) => casters.splice(casters.indexOf(m), 1),
  };
  const chunks = new ChunkManager(scene, session, { material: new StandardMaterial('m', scene), shadows, ...(now ? { now } : {}) });
  return { scene, session, chunks, casters };
}

/** Counts builds per chunk; draws a box only in chunks listed in `filled`. */
function countingLayer(id: string, filled: Set<number>, builds: number[]): ChunkLayer {
  return {
    id,
    channels: ['buildings'],
    castShadows: true,
    receiveShadows: true,
    build(_state, chunk, rect) {
      builds.push(chunk);
      if (!filled.has(chunk)) return null;
      return new MeshBuilder({ ao: null }).box(rect.x, 0, rect.y, rect.x + 1, 1, rect.y + 1, [1, 1, 1]).build();
    },
  };
}

describe('ChunkManager', () => {
  it('builds one ground mesh per chunk', () => {
    const { chunks, scene } = setup(64);
    chunks.addLayer(groundLayer);
    chunks.rebuildAll();
    expect(chunks.chunkCount).toBe(16);
    expect(scene.meshes.filter((m) => m.name.startsWith('ground-'))).toHaveLength(16);
    const mesh = chunks.getMesh('ground', 0)!; // seed 7: the highway runs on column 29, not here
    expect(mesh.getTotalVertices()).toBe(16 * 16 * 4);
    const box = mesh.getBoundingInfo().boundingBox;
    expect(box.minimumWorld.asArray()).toEqual([0, 0, 0]);
    expect(box.maximumWorld.asArray()).toEqual([16, 0, 16]);
    expect(chunks.stats.pending).toBe(0);
  });

  it('rebuilds only the chunks a change marks dirty in its channels', () => {
    const { chunks, session } = setup(64);
    const builds: number[] = [];
    chunks.addLayer(countingLayer('b', new Set([3]), builds));
    chunks.rebuildAll();
    builds.length = 0;

    const change = createWorldChange();
    markTileDirty(change.dirty, session.state.world, 'buildings', 20 * 64 + 40); // chunk (2, 1) = 6
    markTileDirty(change.dirty, session.state.world, 'overlays', 0); // other channel: ignored
    session.emit(change);
    expect(chunks.stats.pending).toBe(1);
    chunks.update(4);
    expect(builds).toEqual([6]);
  });

  it('spreads rebuilds over frames within the time budget', () => {
    let clock = 0;
    const { chunks } = setup(64, () => clock);
    const builds: number[] = [];
    const layer = countingLayer('b', new Set(), builds);
    const build = layer.build;
    chunks.addLayer({ ...layer, build: (...args) => ((clock += 3), build(...args)) });
    expect(chunks.update(4)).toBe(2);
    expect(chunks.update(4)).toBe(2);
    expect(chunks.stats.pending).toBe(12);
    expect(chunks.update(0)).toBe(1);
  });

  it('times chunk builds per layer over the last TIMING_WINDOW builds', () => {
    let clock = 0;
    const { chunks } = setup(64, () => clock);
    expect(chunks.timing('b')).toEqual({ builds: 0, lastMs: 0, avgMs: 0, maxMs: 0 });
    const layer = countingLayer('b', new Set(), []);
    let cost = 0;
    chunks.addLayer({ ...layer, build: (...args) => ((clock += ++cost), layer.build(...args)) });
    chunks.rebuildAll(); // 16 builds of 1..16 ms
    expect(chunks.timing('b')).toEqual({ builds: 16, lastMs: 16, avgMs: 8.5, maxMs: 16 });
    for (let k = 0; k < TIMING_WINDOW; k++) {
      chunks.markDirty(0, 'b');
      chunks.update(0);
    }
    const t = chunks.timing('b');
    expect(t.builds).toBe(16 + TIMING_WINDOW);
    expect(t.lastMs).toBe(16 + TIMING_WINDOW);
    expect(t.maxMs).toBe(16 + TIMING_WINDOW);
    expect(t.avgMs).toBeCloseTo(16 + (TIMING_WINDOW + 1) / 2, 6); // only the window counts
  });

  it('hides empty chunks and registers shadow casters once', () => {
    const { chunks, casters } = setup(32);
    const filled = new Set([1]);
    chunks.addLayer(countingLayer('b', filled, []));
    chunks.rebuildAll();
    expect(casters).toHaveLength(1);
    expect(chunks.getMesh('b', 0)).toBeNull();
    filled.clear();
    chunks.markDirty(1);
    chunks.update(4);
    expect(chunks.getMesh('b', 1)!.isEnabled()).toBe(false);
    filled.add(1);
    chunks.markDirty(1);
    chunks.update(4);
    expect(chunks.getMesh('b', 1)!.isEnabled()).toBe(true);
    expect(casters).toHaveLength(1);
  });

  it('rebuilds everything for a new world, resizing the chunk grid', () => {
    const { chunks, session, scene, casters } = setup(64);
    chunks.addLayer(groundLayer);
    chunks.addLayer(countingLayer('b', new Set([0, 1, 2]), []));
    chunks.rebuildAll();
    expect(casters).toHaveLength(3);
    session.replace(createNewGame({ seed: 9, size: 32, createdAt: 'test' }));
    chunks.update(0);
    expect(chunks.chunkCount).toBe(4);
    expect(scene.meshes.filter((m) => m.name.startsWith('ground-'))).toHaveLength(4);
    expect(casters).toHaveLength(3);
    expect(chunks.stats.pending).toBe(0);
  });
});
