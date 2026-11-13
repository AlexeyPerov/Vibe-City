import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { createWorldChange, fullWorldChange, type WorldChange } from '../../core/events.ts';
import { applyCommand } from '../../core/rules/apply.ts';
import type { Command } from '../../core/rules/commands.ts';
import { blankGame, newContext, stampBuilding } from '../../core/rules/test-helpers.ts';
import { upgradeBuilding } from '../../core/sim/growth-actions.ts';
import type { ZoneBuilding } from '../../core/sim/growth-rules.ts';
import type { GameState } from '../../core/state.ts';
import { RoadType } from '../../core/types.ts';
import { chunkIdOf, chunkRect } from '../../core/world/chunks.ts';
import { idx } from '../../core/world/world.ts';
import { generateBuilding, zoneKey } from '../../procgen/buildings/index.ts';
import { MeshBuilder, meshBounds, type MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData, type PackedMeshData } from '../mesh-convert.ts';
import { BuildingMeshCache } from './building-cache.ts';
import { assembleBuildings, buildingFacing, buildingKeyOf, BuildingLayer } from './buildings.ts';
import { ChunkManager, type ChunkSource } from './chunk-manager.ts';

/** 32×32 blank map, highway on row 4 (`blankGame`); chunks 0..3 (2 × 2). */
function game(): GameState {
  return blankGame({ funds: 1_000_000 });
}

function apply(state: GameState, cmd: Command): WorldChange {
  const ctx = newContext();
  expect(applyCommand(state, cmd, ctx).ok, JSON.stringify(cmd)).toBe(true);
  return ctx.changes;
}

const spawn = (state: GameState, x: number, y: number, extra: Record<string, unknown> = {}): WorldChange =>
  apply(state, { type: 'debugSpawnBuilding', kind: 'R', x, y, ...extra } as Command);

function road(state: GameState, x: number, y: number): void {
  state.world.road[idx(state.world, x, y)] = RoadType.Road;
}

describe('buildingFacing', () => {
  const world = (): GameState['world'] => blankGame({ highwayRow: null }).world;

  it('faces the road next to the lot: north 0, east 3, south 2, west 1', () => {
    const b = { x: 10, y: 10, w: 1 as const, h: 1 as const };
    for (const [dx, dy, turns] of [[0, -1, 0], [1, 0, 3], [0, 1, 2], [-1, 0, 1]] as const) {
      const w = world();
      w.road[idx(w, 10 + dx, 10 + dy)] = RoadType.Road;
      expect(buildingFacing(w, b), `${dx},${dy}`).toBe(turns);
    }
  });

  it('prefers the sides the camera sees on a corner lot, the nearest road otherwise; none in reach faces the camera', () => {
    const w = world();
    const b = { x: 10, y: 10, w: 1 as const, h: 1 as const };
    expect(buildingFacing(w, b)).toBe(0);
    w.road[idx(w, 10, 11)] = RoadType.Road; // south
    w.road[idx(w, 11, 10)] = RoadType.Road; // east
    expect(buildingFacing(w, b)).toBe(3);
    w.road[idx(w, 10, 9)] = RoadType.Road; // north
    expect(buildingFacing(w, b)).toBe(0);

    const far = world();
    far.road[idx(far, 10, 8)] = RoadType.Highway; // north, 2 away
    far.road[idx(far, 9, 10)] = RoadType.Road; // west, next to it
    expect(buildingFacing(far, b)).toBe(1);
    const out = world();
    out.road[idx(out, 10, 10 + BALANCE.roads.accessRadius + 1)] = RoadType.Road;
    expect(buildingFacing(out, b)).toBe(0);
  });

  it('checks the whole side of a 2×2', () => {
    const w = world();
    w.road[idx(w, 12, 11)] = RoadType.Road; // east of the lower-right tile
    expect(buildingFacing(w, { x: 10, y: 10, w: 2, h: 2 })).toBe(3);
  });
});

/** Reference: the same placement through MeshBuilder's transform stack (as the gallery does it). */
function viaBuilder(mesh: MeshData, x: number, z: number, size: number, turns: number): MeshData {
  const b = new MeshBuilder({ ao: null });
  b.translate(x + size / 2, 0, z + size / 2).rotateY(turns).translate(-size / 2, 0, -size / 2).merge(mesh);
  return b.build();
}

function expectClose(a: ArrayLike<number>, b: ArrayLike<number>, tolerance: number): void {
  expect(a.length).toBe(b.length);
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
  expect(worst).toBeLessThanOrEqual(tolerance);
}

/** Bounding box of packed or plain positions. */
function bounds(data: { positions: Float32Array }): { min: number[]; max: number[] } {
  return meshBounds({ positions: data.positions, normals: new Float32Array(0), colors: new Float32Array(0), indices: new Uint32Array(0) }) as unknown as {
    min: number[];
    max: number[];
  };
}

const packed = (key: Parameters<typeof generateBuilding>[0]): PackedMeshData => packMeshData(generateBuilding(key));

describe('assembleBuildings', () => {
  it('turns and moves meshes exactly like MeshBuilder.rotateY about the footprint centre', () => {
    const small = generateBuilding(zoneKey('C', 1, 3));
    const big = generateBuilding(zoneKey('R', 'large', 4));
    for (let turns = 0; turns < 4; turns++) {
      for (const [mesh, size] of [[small, 1], [big, 2]] as const) {
        const got = assembleBuildings([{ mesh: packMeshData(mesh), x: 5, z: 9, size, turns }]);
        const want = packMeshData(viaBuilder(mesh, 5, 9, size, turns));
        expectClose(got.positions, want.positions, 1e-5);
        expectClose(got.normals, want.normals, 1); // int8: the builder renormalises in float
        expect(got.colors).toEqual(want.colors);
        expect(got.indices).toEqual(mesh.indices);
      }
    }
  });

  it('puts the front where the turn says: a slab at the −Z edge ends up at the west edge for 1 turn', () => {
    const slab = packMeshData(new MeshBuilder({ ao: null }).box(0.2, 0, 0.1, 0.8, 0.5, 0.3, [1, 0, 0]).build());
    const { min, max } = bounds(assembleBuildings([{ mesh: slab, x: 3, z: 7, size: 1, turns: 1 }]));
    expect(min[0]).toBeCloseTo(3.1, 5);
    expect(max[0]).toBeCloseTo(3.3, 5);
    expect(min[2]).toBeCloseTo(7.2, 5);
    expect(max[2]).toBeCloseTo(7.8, 5);
  });

  it('concatenates several buildings with shifted indices', () => {
    const a = packed(zoneKey('I', 1, 0));
    const b = packed(zoneKey('I', 2, 1));
    const merged = assembleBuildings([
      { mesh: a, x: 0, z: 0, size: 1, turns: 0 },
      { mesh: b, x: 1, z: 0, size: 1, turns: 2 },
    ]);
    const va = a.positions.length / 3;
    expect(merged.positions.length).toBe(a.positions.length + b.positions.length);
    expect(merged.indices.length).toBe(a.indices.length + b.indices.length);
    expect(merged.indices[a.indices.length]).toBe(b.indices[0]! + va);
    expect(Math.max(...merged.indices)).toBe(merged.positions.length / 3 - 1);
  });
});

describe('BuildingLayer', () => {
  it('draws the buildings anchored in the chunk, a 2×2 over a chunk border only in its anchor chunk', () => {
    const state = game();
    spawn(state, 15, 15, { w: 2 });
    spawn(state, 20, 20, { kind: 'C', level: 2 });
    const layer = new BuildingLayer();
    const at = (chunk: number): PackedMeshData | null => layer.build(state, chunk, chunkRect(state.world, chunk));
    const first = at(0)!;
    const { min, max } = bounds(first);
    expect(min[0]).toBeGreaterThanOrEqual(15);
    expect(max[0]).toBeLessThanOrEqual(17);
    expect(max[0]).toBeGreaterThan(16); // reaches into the next chunk
    expect(at(1)).toBeNull();
    expect(at(2)).toBeNull();
    expect(at(3)).not.toBeNull();
    expect(layer.stats.buildings).toBe(2);
    expect(layer.footprintOf(state.buildings[0]!.id)).toEqual({ x: 15, y: 15, w: 2, h: 2 });
  });

  it('keeps every vertex of a chunk inside its preset bounds, 2×2 over the border and tall buildings included (T19)', () => {
    const state = game();
    spawn(state, 15, 15, { w: 2, kind: 'C' });
    spawn(state, 0, 0, { w: 2, kind: 'I' });
    spawn(state, 14, 2, { kind: 'R', level: 3 });
    apply(state, { type: 'debugSpawnBuilding', kind: 'power_plant', x: 6, y: 10 } as Command);
    const layer = new BuildingLayer();
    const rect = chunkRect(state.world, 0);
    const data = layer.build(state, 0, rect)!;
    const { min, max } = bounds(data);
    const box = layer.bounds(rect);
    for (let k = 0; k < 3; k++) {
      expect(min[k]!).toBeGreaterThanOrEqual(box.min[k]!);
      expect(max[k]!).toBeLessThanOrEqual(box.max[k]!);
    }
    expect(max[0]).toBeGreaterThan(rect.x + rect.w); // the 2×2 reaches into the next chunk
  });

  it('draws civic buildings (P2-08) in their footprint like any other building', () => {
    const state = game();
    spawn(state, 6, 6, { kind: 'C' });
    const school = stampBuilding(state, { kind: 'school', x: 8, y: 6, w: 2, h: 2, variant: 5 });
    const park = stampBuilding(state, { kind: 'park', x: 12, y: 6, w: 1, h: 1, variant: 2, state: 'construction' });
    expect(buildingKeyOf(school)).toEqual({ kind: 'school', level: 1, w: 2, h: 2, variant: 5, state: 'active' });
    expect(buildingKeyOf(park)?.state).toBe('construction');
    const layer = new BuildingLayer();
    expect(layer.build(state, 0, chunkRect(state.world, 0))).not.toBeNull();
    expect(layer.stats.buildings).toBe(3);
    expect(layer.footprintOf(school.id)).toEqual({ x: 8, y: 6, w: 2, h: 2 });
    expect(layer.heightOf(school)).toBeGreaterThan(0.5);
    expect(layer.heightOf(park)).toBeLessThan(0.5);
  });

  it('keys a building abandoned by a fire as burnt out, a declined one as plainly abandoned', () => {
    const state = game();
    const burnt = stampBuilding(state, { kind: 'R', x: 6, y: 6, variant: 3, state: 'abandoned', abandonCause: 'fire' });
    const declined = stampBuilding(state, { kind: 'R', x: 8, y: 6, variant: 3, state: 'abandoned', abandonCause: 'decline' });
    expect(buildingKeyOf(burnt)).toEqual({ kind: 'R', level: 1, w: 1, h: 1, variant: 3, state: 'abandoned', burnt: true });
    expect(buildingKeyOf(declined)).toEqual({ kind: 'R', level: 1, w: 1, h: 1, variant: 3, state: 'abandoned' });
    const cache = new BuildingMeshCache();
    new BuildingLayer(cache).build(state, 0, chunkRect(state.world, 0));
    expect(cache.stats.misses).toBe(2);
  });

  it('a funding change reports no world change: no building chunk is rebuilt (P2-08)', () => {
    const state = game();
    stampBuilding(state, { kind: 'school', x: 8, y: 6, w: 2, h: 2 });
    const ctx = newContext();
    expect(applyCommand(state, { type: 'setFunding', department: 'education', level: 0 }, ctx).ok).toBe(true);
    expect([...new BuildingLayer().affectedChunks(ctx.changes, state.world, state)]).toEqual([]);
  });

  it('caches meshes by visual key: equal houses share one generated mesh', () => {
    const state = game();
    spawn(state, 6, 6, { variant: 3 });
    spawn(state, 8, 6, { variant: 3 });
    spawn(state, 10, 6, { variant: 3, state: 'abandoned' });
    const cache = new BuildingMeshCache();
    new BuildingLayer(cache).build(state, 0, chunkRect(state.world, 0));
    expect(cache.stats).toMatchObject({ misses: 2, hits: 1 });
    expect(buildingKeyOf(state.buildings[2]!)).toEqual({ kind: 'R', level: 1, w: 1, h: 1, variant: 3, state: 'abandoned' });
  });

  it('marks only the anchor chunk for added, changed and removed buildings and for roads beside them', () => {
    const state = game();
    const layer = new BuildingLayer();
    const added = spawn(state, 15, 15, { w: 2 });
    const big = state.buildings.at(-1)!;
    expect([...layer.affectedChunks(added, state.world, state)]).toEqual([0]);
    spawn(state, 20, 8, { level: 2 });
    const house = state.buildings.at(-1)! as ZoneBuilding;
    for (let c = 0; c < 4; c++) layer.build(state, c, chunkRect(state.world, c));

    const ctx = newContext();
    upgradeBuilding(state, ctx, house);
    expect([...layer.affectedChunks(ctx.changes, state.world, state)]).toEqual([chunkIdOf(state.world, 20, 8)]);

    const removed = apply(state, { type: 'bulldoze', rect: { x: 16, y: 16, w: 1, h: 1 } });
    expect(removed.buildingsRemoved).toEqual([big.id]);
    expect([...layer.affectedChunks(removed, state.world, state)]).toEqual([0]);

    // A road two tiles east of the house, across the chunk border from nothing else: the house turns.
    const beside = apply(state, { type: 'buildRoad', path: [{ x: 22, y: 8 }] });
    expect([...layer.affectedChunks(beside, state.world, state)]).toEqual([chunkIdOf(state.world, 20, 8)]);
    const far = apply(state, { type: 'buildRoad', path: [{ x: 28, y: 20 }] });
    expect([...layer.affectedChunks(far, state.world, state)]).toEqual([]);
  });

  it('a rebuild copies unchanged buildings from the last mesh and equals a fresh assembly', () => {
    const state = game();
    for (let x = 1; x < 15; x += 2) spawn(state, x, 8, { kind: 'C', level: 2 });
    spawn(state, 2, 10, { w: 2, state: 'construction' });
    const layer = new BuildingLayer();
    const rect = chunkRect(state.world, 0);
    layer.build(state, 0, rect);
    expect(layer.assembly).toEqual({ reused: 0, placed: 8 });

    const ctx = newContext();
    upgradeBuilding(state, ctx, state.buildings[2] as ZoneBuilding); // the third shop, mid-chunk
    apply(state, { type: 'buildRoad', path: [{ x: 4, y: 11 }] }); // the 2×2 now faces east
    const incremental = layer.build(state, 0, rect)!;
    expect(layer.assembly).toEqual({ reused: 6, placed: 10 });
    const fresh = new BuildingLayer().build(state, 0, rect)!;
    expect(incremental.positions).toEqual(fresh.positions);
    expect(incremental.normals).toEqual(fresh.normals);
    expect(incremental.colors).toEqual(fresh.colors);
    expect(incremental.indices).toEqual(fresh.indices);
  });

  it('forgets everything drawn for an old state (new game or load)', () => {
    const a = game();
    spawn(a, 3, 3);
    const layer = new BuildingLayer();
    layer.build(a, 0, chunkRect(a.world, 0));
    expect(layer.footprintOf(a.buildings[0]!.id)).toBeDefined();
    const b = game();
    expect(layer.build(b, 0, chunkRect(b.world, 0))).toBeNull();
    expect(layer.footprintOf(a.buildings[0]!.id)).toBeUndefined();
    expect(layer.stats).toEqual({ buildings: 0, triangles: 0 });
  });
});

describe('BuildingLayer in the chunk manager', () => {
  let engine: NullEngine | null = null;
  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  function setup() {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const listeners = new Set<(c: WorldChange) => void>();
    const session: { state: GameState; emit(c: WorldChange): void } & ChunkSource = {
      state: game(),
      onChange(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      emit(c) {
        for (const cb of listeners) cb(c);
      },
    };
    const casters: unknown[] = [];
    const shadows = { addShadowCaster: (m: unknown) => casters.push(m), removeShadowCaster: () => undefined };
    const chunks = new ChunkManager(scene, session, { material: new StandardMaterial('m', scene), shadows });
    const layer = new BuildingLayer();
    chunks.addLayer(layer);
    chunks.rebuildAll();
    return { session, chunks, layer, casters };
  }

  it('an upgrade rebuilds exactly one chunk mesh, which casts and receives shadows', () => {
    const { session, chunks, casters } = setup();
    const { state } = session;
    session.emit(spawn(state, 4, 6, { level: 1 }));
    session.emit(spawn(state, 20, 20, { kind: 'I', level: 2 }));
    chunks.update(Infinity);
    const before = chunks.stats.rebuiltTotal;
    const mesh = chunks.getMesh('buildings', 0)!;
    expect(mesh.isEnabled()).toBe(true);
    expect(mesh.receiveShadows).toBe(true);
    expect(casters).toContain(mesh);
    const vertices = mesh.getTotalVertices();

    const ctx = newContext();
    upgradeBuilding(state, ctx, state.buildings[0] as ZoneBuilding);
    session.emit(ctx.changes);
    expect(chunks.stats.pending).toBe(1);
    chunks.update(Infinity);
    expect(chunks.stats.rebuiltTotal - before).toBe(1);
    expect(chunks.getMesh('buildings', 0)).toBe(mesh);
    expect(mesh.getTotalVertices()).not.toBe(vertices);
    expect(chunks.timing('buildings').builds).toBeGreaterThan(0);

    // Bulldozing the last building of a chunk hides its mesh.
    session.emit(apply(state, { type: 'bulldoze', rect: { x: 20, y: 20, w: 1, h: 1 } }));
    chunks.update(Infinity);
    expect(chunks.getMesh('buildings', 3)!.isEnabled()).toBe(false);
  });

  it('a full change rebuilds every chunk for the new state', () => {
    const { session, chunks, layer } = setup();
    const next = game();
    spawn(next, 30, 30);
    session.state = next;
    session.emit(fullWorldChange());
    chunks.update(0);
    expect(layer.stats.buildings).toBe(1);
    expect(chunks.getMesh('buildings', 3)!.isEnabled()).toBe(true);
    expect(createWorldChange().full).toBe(false);
  });
});
