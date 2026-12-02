import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorldChange, fullWorldChange, type SimEvent, type WorldChange } from '../core/events.ts';
import { diagnosticsContext } from '../core/sim/diagnostics.ts';
import { troubleTown } from '../core/sim/diagnostics-fixtures.ts';
import { isServiceMap, MAP_KINDS, mapData, type MapKind, type MapView } from '../core/sim/maps.ts';
import { createNewGame, type GameState } from '../core/state.ts';
import { chunkIdOf, markTileDirty } from '../core/world/chunks.ts';
import { idx } from '../core/world/world.ts';
import { dimmedOver, OVERLAY_KINDS, overlayTileColor, patternCode, SCENE_DIM, type OverlayMode } from './overlay-modes.ts';
import { TILE_PATTERN_KIND } from './tile-pattern-plugin.ts';
import { blockOfChunk, blockRect, MAP_DATA_INTERVAL_MS, OVERLAY_Y, OverlayLayer } from './overlays.ts';
import { applyDepartmentFunding } from '../core/rules/cmd-finance.ts';

let engine: NullEngine | null = null;

afterEach(() => {
  engine?.dispose();
  engine = null;
});

function setup(size: 32 | 64 | 128 = 64) {
  engine = new NullEngine();
  const scene = new Scene(engine);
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
  const overlays = new OverlayLayer(scene, session);
  const meshes = (): Mesh[] => scene.meshes.filter((m) => m.name.startsWith('overlay-')) as Mesh[];
  return { scene, session, overlays, meshes };
}

/** Colour of tile (x, y) as written to the vertex buffer of its block mesh (first vertex). */
function drawnColor(meshes: Mesh[], state: GameState, x: number, y: number): number[] {
  const id = blockOfChunk(state.world, chunkIdOf(state.world, x, y));
  const rect = blockRect(state.world, id);
  const mesh = meshes.find((m) => m.name === `overlay-${id}`)!;
  const colors = mesh.getVerticesData(VertexBuffer.ColorKind)!;
  const local = (y - rect.y) * rect.w + (x - rect.x);
  return [...colors.slice(local * 16, local * 16 + 4)];
}

function expected(mode: Exclude<OverlayMode, 'none'>, state: GameState, x: number, y: number): number[] {
  const out = new Float32Array(4);
  overlayTileColor(mode, state.world, x, y, out, 0);
  dimmedOver(out, 0, SCENE_DIM);
  return [...out];
}

describe('OverlayLayer', () => {
  it('makes no meshes until shown; then one flat mesh per block of 2×2 chunks with every tile coloured', () => {
    const { overlays, meshes, session } = setup();
    expect(meshes()).toHaveLength(0);
    expect(overlays.update()).toBe(0);
    overlays.setMode('desirability');
    expect(meshes()).toHaveLength(4);
    expect(meshes().every((m) => m.isEnabled())).toBe(true);
    const state = session.state;
    for (const [x, y] of [[0, 0], [17, 3], [63, 63], [40, 22]] as const) {
      expect(drawnColor(meshes(), state, x, y)).toEqual(expected('desirability', state, x, y));
    }
    const positions = meshes()[0]!.getVerticesData(VertexBuffer.PositionKind)!;
    expect(positions.length).toBe(32 * 32 * 4 * 3);
    expect(new Set(positions.filter((_, k) => k % 3 === 1))).toEqual(new Set([Math.fround(OVERLAY_Y)]));
    expect(overlays.stats).toMatchObject({ mode: 'desirability', meshes: 4, recolored: 4 });
  });

  it('switching modes recolours the same meshes; none hides them', () => {
    const { overlays, meshes, session, scene } = setup();
    overlays.setMode('access');
    const first = meshes();
    const count = scene.meshes.length;
    for (const mode of ['power', 'water', 'pollution', 'desirability', 'access'] as const) {
      overlays.setMode(mode);
      expect(scene.meshes.length).toBe(count);
      expect(meshes()).toEqual(first);
      expect(drawnColor(meshes(), session.state, 30, 30)).toEqual(expected(mode, session.state, 30, 30));
    }
    overlays.setMode('none');
    expect(meshes().some((m) => m.isEnabled())).toBe(false);
    expect(scene.meshes.length).toBe(count);
  });

  it('premultiplied colours show tint · alpha + (1 − alpha) · dim · scene', () => {
    const screen = (tint: number[], alpha: number, scene: number): number[] => {
      const out = new Float32Array([...tint, alpha]);
      dimmedOver(out, 0, SCENE_DIM);
      // The shader writes rgb · a, the blend keeps (1 − a) of what is under it.
      return [0, 1, 2].map((c) => out[c]! * out[3]! + (1 - out[3]!) * scene);
    };
    const [r, g, b] = screen([1, 0.5, 0], 0.6, 0.8);
    expect(r).toBeCloseTo(0.6 + 0.4 * SCENE_DIM * 0.8);
    expect(g).toBeCloseTo(0.3 + 0.4 * SCENE_DIM * 0.8);
    expect(b).toBeCloseTo(0.4 * SCENE_DIM * 0.8);
    expect(screen([0.3, 0.3, 0.3], 0, 1)).toEqual([0, 1, 2].map(() => expect.closeTo(SCENE_DIM)));
    expect(screen([0.2, 0.4, 0.6], 1, 1).map((c) => Math.round(c * 10) / 10)).toEqual([0.2, 0.4, 0.6]);
  });

  it('recolours only the blocks a change touches; road changes reach the neighbours in access range', () => {
    const { overlays, meshes, session } = setup();
    overlays.setMode('pollution');
    const { world } = session.state;
    const change = createWorldChange();
    world.pollution[idx(world, 20, 20)] = 70;
    markTileDirty(change.dirty, world, 'overlays', idx(world, 20, 20));
    session.emit(change);
    expect(overlays.update()).toBe(1);
    expect(drawnColor(meshes(), session.state, 20, 20)).toEqual(expected('pollution', session.state, 20, 20));
    expect(overlays.update()).toBe(0);

    const road = createWorldChange();
    markTileDirty(road.dirty, world, 'roads', idx(world, 31, 31)); // near the corner of four blocks
    session.emit(road);
    expect(overlays.update()).toBe(4);
    const one = createWorldChange(); // in reach of one block only
    markTileDirty(one.dirty, world, 'roads', idx(world, 20, 20));
    session.emit(one);
    expect(overlays.update()).toBe(1);

    // Hidden, changes are not tracked: the next show recolours everything.
    overlays.setMode('none');
    session.emit(change);
    expect(overlays.update()).toBe(0);
    overlays.setMode('power');
    expect(overlays.stats.recolored).toBe(4 + 1 + 4 + 1 + 4);
  });

  it('a new map recolours everything, a map of another size gets new meshes', () => {
    const { overlays, meshes, session } = setup(64);
    overlays.setMode('water');
    session.replace(createNewGame({ seed: 9, size: 64, createdAt: 'test' }));
    expect(overlays.update()).toBe(4);
    session.replace(createNewGame({ seed: 9, size: 128, createdAt: 'test' }));
    expect(overlays.update()).toBe(16);
    expect(meshes()).toHaveLength(16);
    expect(drawnColor(meshes(), session.state, 127, 127)).toEqual(expected('water', session.state, 127, 127));
    session.replace(createNewGame({ seed: 9, size: 32, createdAt: 'test' }));
    expect(overlays.update()).toBe(1);
    expect(meshes()).toHaveLength(1);
    expect(drawnColor(meshes(), session.state, 31, 31)).toEqual(expected('water', session.state, 31, 31));
  });

  it('patterns (P2-D59): a striped code per vertex where nothing serves a tile, the plugin on the material, counted in stats', () => {
    const { overlays, meshes, session } = setup(32);
    const state = session.state;
    // A lot of the city far from any road: out of reach on the access map — striped.
    const i = idx(state.world, 5, 5);
    state.world.zone[i] = 1;
    overlays.setMode('access');
    const mesh = meshes()[0]!;
    expect(mesh.material!.pluginManager?.getPlugin('TilePattern')).toBeTruthy();
    const patterns = (): number[] => [...mesh.getVerticesData(TILE_PATTERN_KIND)!];
    const at = (x: number, y: number): number[] => patterns().slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4);
    const raw = new Float32Array(4);
    const code = overlayTileColor('access', state.world, 5, 5, raw, 0);
    expect(code).toBe(patternCode('stripes'));
    expect(at(5, 5)).toEqual([code, code, code, code]);
    // Bare land out of reach is untinted, so it is not striped either.
    expect(at(6, 5)).toEqual([0, 0, 0, 0]);
    expect(overlays.stats.patterned).toBe(patterns().filter((v, k) => k % 4 === 0 && v !== 0).length);
    expect(overlays.stats.patterned).toBeGreaterThanOrEqual(1);
    // A ramp map draws no pattern: the codes go back to zero; hidden, nothing counts.
    overlays.setMode('pollution');
    expect(patterns().every((v) => v === 0)).toBe(true);
    expect(overlays.stats.patterned).toBe(0);
    overlays.setMode('access');
    overlays.setMode('none');
    expect(overlays.stats.patterned).toBe(0);
  });

  it('cycle and subscribe follow the O key order', () => {
    const { overlays } = setup(32);
    const seen: OverlayMode[] = [];
    const off = overlays.subscribe((m) => seen.push(m));
    for (let k = 0; k <= OVERLAY_KINDS.length; k++) overlays.cycle();
    off();
    overlays.cycle();
    expect(seen).toEqual(['none', 'access', 'power', 'water', 'underground', 'pollution', 'water_pollution', 'desirability', 'density', 'parks', 'police', 'fire', 'education', 'health', 'waste', 'none']);
    expect(overlays.mode).toBe('access');
    overlays.dispose();
  });
});

describe('zoning view (P2-08)', () => {
  it('a second layer with its own meshes, lighter tints and no dimming; follows waste edits; invalidate recolours all', () => {
    const { scene, session, overlays } = setup(32);
    const zoning = new OverlayLayer(scene, session, { name: 'zoning', dim: 1, alphaScale: 0.5 });
    const state = session.state;
    const i = idx(state.world, 5, 5);
    state.world.zone[i] = 1;
    state.world.density[i] = 3;
    zoning.setMode('density');
    const mesh = scene.meshes.find((m) => m.name === 'zoning-0') as Mesh;
    expect(mesh).toBeDefined();
    expect(scene.meshes.some((m) => m.name === 'overlay-0')).toBe(false);
    const raw = new Float32Array(4);
    overlayTileColor('density', state.world, 5, 5, raw, 0);
    const colors = mesh.getVerticesData(VertexBuffer.ColorKind)!;
    const o = (5 * 32 + 5) * 16;
    // dim 1: what is left of the scene is (1 − alpha): rgb · a' = alpha · tint with a' = alpha.
    expect(colors[o + 3]).toBeCloseTo(raw[3]! * 0.5, 5);
    expect(colors[o]).toBeCloseTo(raw[0]!, 5);

    const change = createWorldChange();
    markTileDirty(change.dirty, state.world, 'waste', i);
    session.emit(change);
    expect(zoning.update()).toBe(1);
    expect(zoning.update()).toBe(0);
    zoning.invalidate();
    expect(zoning.update()).toBe(1);
    // The map layer, not shown, ignores invalidate.
    overlays.invalidate();
    expect(overlays.update()).toBe(0);
    zoning.dispose();
  });
});

describe('P2-11 maps', () => {
  /** The trouble town in a fake session with events and an injectable clock. */
  function mapSetup() {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const changes = new Set<(c: WorldChange) => void>();
    const eventListeners = new Set<(e: SimEvent[]) => void>();
    let now = 0;
    const session = {
      state: troubleTown().state,
      onChange(cb: (c: WorldChange) => void) {
        changes.add(cb);
        return () => changes.delete(cb);
      },
      onEvents(cb: (e: SimEvent[]) => void) {
        eventListeners.add(cb);
        return () => eventListeners.delete(cb);
      },
      emit(c: WorldChange) {
        for (const cb of changes) cb(c);
      },
      events(e: SimEvent[]) {
        for (const cb of eventListeners) cb(e);
      },
    };
    const overlays = new OverlayLayer(scene, session, { now: () => now });
    const meshes = (): Mesh[] => scene.meshes.filter((m) => m.name.startsWith('overlay-')) as Mesh[];
    const tick = (ms: number) => (now += ms);
    return { scene, session, overlays, meshes, tick };
  }

  function mapColor(mode: MapKind, view: MapView, state: GameState, x: number, y: number): number[] {
    const ctx = isServiceMap(mode) ? diagnosticsContext(state) : null;
    const out = new Float32Array(4);
    overlayTileColor(mode, state.world, x, y, out, 0, mapData(state, mode, view, ctx));
    dimmedOver(out, 0, SCENE_DIM);
    return [...out];
  }

  it('each map colours every tile from its data; the service maps switch view', () => {
    const { overlays, meshes, session } = mapSetup();
    const state = session.state;
    const tiles = [[12, 9], [12, 25], [8, 20], [11, 6], [24, 20], [2, 2]] as const;
    for (const mode of MAP_KINDS) {
      overlays.setMode(mode);
      for (const [x, y] of tiles) expect(drawnColor(meshes(), state, x, y), `${mode} ${x},${y}`).toEqual(mapColor(mode, overlays.view, state, x, y));
    }
    overlays.setMode('police');
    const builds = overlays.stats.dataBuilds;
    overlays.setView('result');
    expect(overlays.stats).toMatchObject({ view: 'result', dataBuilds: builds + 1 });
    for (const [x, y] of tiles) expect(drawnColor(meshes(), state, x, y)).toEqual(mapColor('police', 'result', state, x, y));
    overlays.dispose();
  });

  it('world changes refresh the data at most every MAP_DATA_INTERVAL_MS; month closes and funding at once', () => {
    const { overlays, session, tick } = mapSetup();
    overlays.setMode('police');
    const builds = (): number => overlays.stats.dataBuilds;
    const start = builds();
    expect(overlays.update()).toBe(0); // nothing changed
    const change = createWorldChange();
    markTileDirty(change.dirty, session.state.world, 'buildings', idx(session.state.world, 12, 9));
    session.emit(change);
    tick(100);
    expect(overlays.update()).toBe(0);
    tick(MAP_DATA_INTERVAL_MS);
    expect(overlays.update()).toBe(1); // 32×32: one block
    expect(builds()).toBe(start + 1);
    session.events([{ kind: 'monthStarted', tick: 30 }]);
    expect(overlays.update()).toBe(1);
    applyDepartmentFunding(session.state, 'police', 100);
    expect(overlays.update()).toBe(1);
    expect(builds()).toBe(start + 3);
    // Another mode does not keep the map's data around.
    overlays.setMode('access');
    expect(overlays.data).toBeNull();
    overlays.dispose();
  });
});
