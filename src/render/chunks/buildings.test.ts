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
import { placeableSpec } from '../../core/config/civic.ts';
import type { PlaceableKind } from '../../core/types.ts';
import { FOOTPRINT_MARGIN, generateBuilding, placedKey, zoneKey } from '../../procgen/buildings/index.ts';
import type { Facing } from '../../core/types.ts';
import { MeshBuilder, meshBounds, type MeshData } from '../../procgen/mesh-data.ts';
import { packMeshData, type PackedMeshData } from '../mesh-convert.ts';
import { BuildingMeshCache } from './building-cache.ts';
import { assembleBuildings, buildingFacing, buildingKeyOf, BuildingLayer, buildingTurns, facingTurns, placedPoint, plinthMesh } from './buildings.ts';
import { terrainOf } from '../terrain/height-sampler.ts';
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

  it('turns an oblong footprint only north or south, to the nearer of those roads (P3-00)', () => {
    const station = { x: 10, y: 10, w: 3, h: 2 };
    const narrow = { x: 10, y: 10, w: 1, h: 2 };
    const east = world();
    east.road[idx(east, 13, 10)] = RoadType.Road;
    expect(buildingFacing(east, station)).toBe(0); // a road only east: the default north
    expect(buildingFacing(east, { x: 10, y: 10, w: 2, h: 2 })).toBe(3); // a square one would turn
    const south = world();
    south.road[idx(south, 12, 12)] = RoadType.Road; // south of the lower-right tile
    expect(buildingFacing(south, station)).toBe(2);
    south.road[idx(south, 11, 10)] = RoadType.Road; // east of the narrow 1×2, beside it: ignored
    expect(buildingFacing(south, narrow)).toBe(0); // nothing straight off its north or south side
    south.road[idx(south, 10, 12)] = RoadType.Road;
    expect(buildingFacing(south, narrow)).toBe(2);
    const both = world();
    both.road[idx(both, 11, 8)] = RoadType.Road; // north, 2 away
    both.road[idx(both, 11, 12)] = RoadType.Road; // south, next to it
    expect(buildingFacing(both, station)).toBe(2);
    both.road[idx(both, 10, 9)] = RoadType.Road; // north, next to it: ties go north
    expect(buildingFacing(both, station)).toBe(0);
  });
});

/**
 * Reference: the same placement through MeshBuilder's transform stack (as the gallery does it): the local w × h frame
 * (h × w for an odd turn) turned about its centre onto the world footprint's.
 */
function viaBuilder(mesh: MeshData, x: number, z: number, w: number, h: number, turns: number): MeshData {
  const odd = turns % 2 === 1;
  const b = new MeshBuilder({ ao: null });
  b.translate(x + w / 2, 0, z + h / 2).rotateY(turns).translate(-(odd ? h : w) / 2, 0, -(odd ? w : h) / 2).merge(mesh);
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
    const big = generateBuilding(zoneKey('R', 7, 4, 'active', [2, 2]));
    for (let turns = 0; turns < 4; turns++) {
      for (const [mesh, size] of [[small, 1], [big, 2]] as const) {
        const got = assembleBuildings([{ mesh: packMeshData(mesh), x: 5, z: 9, w: size, h: size, turns }]);
        const want = packMeshData(viaBuilder(mesh, 5, 9, size, size, turns));
        expectClose(got.positions, want.positions, 1e-5);
        expectClose(got.normals, want.normals, 1); // int8: the builder renormalises in float
        expect(got.colors).toEqual(want.colors);
        expect(got.indices).toEqual(mesh.indices);
      }
    }
  });

  it('puts the front where the turn says: a slab at the −Z edge ends up at the west edge for 1 turn', () => {
    const slab = packMeshData(new MeshBuilder({ ao: null }).box(0.2, 0, 0.1, 0.8, 0.5, 0.3, [1, 0, 0]).build());
    const { min, max } = bounds(assembleBuildings([{ mesh: slab, x: 3, z: 7, w: 1, h: 1, turns: 1 }]));
    expect(min[0]).toBeCloseTo(3.1, 5);
    expect(max[0]).toBeCloseTo(3.3, 5);
    expect(min[2]).toBeCloseTo(7.2, 5);
    expect(max[2]).toBeCloseTo(7.8, 5);
  });

  it('turns an oblong footprint half round about its centre: it stays on its w × h tiles', () => {
    for (const kind of ['police_station', 'fire_station', 'wind_turbine', 'recycling_center'] as const satisfies readonly PlaceableKind[]) {
      const { w, h } = placeableSpec(kind);
      const mesh = generateBuilding(placedKey(kind, 3));
      for (const turns of [0, 2]) {
        const got = assembleBuildings([{ mesh: packMeshData(mesh), x: 5, z: 9, w, h, turns }]);
        expectClose(got.positions, packMeshData(viaBuilder(mesh, 5, 9, w, h, turns)).positions, 1e-5);
        const { min, max } = bounds(got);
        expect(min[0], `${kind} ${turns}`).toBeGreaterThanOrEqual(5 + FOOTPRINT_MARGIN - 1e-5);
        expect(min[2], `${kind} ${turns}`).toBeGreaterThanOrEqual(9 + FOOTPRINT_MARGIN - 1e-5);
        expect(max[0], `${kind} ${turns}`).toBeLessThanOrEqual(5 + w - FOOTPRINT_MARGIN + 1e-5);
        expect(max[2], `${kind} ${turns}`).toBeLessThanOrEqual(9 + h - FOOTPRINT_MARGIN + 1e-5);
      }
    }
    // A point of the local frame lands where the mesh puts it: the near corner of a 3×2 turned south.
    expect(placedPoint(5, 9, 3, 2, 0, 0.5, 0.25)).toEqual([5.5, 9.25]);
    expect(placedPoint(5, 9, 3, 2, 2, 0.5, 0.25)).toEqual([7.5, 10.75]);
  });

  it('turns an oblong lot a quarter onto its swapped tiles: a 1×3 lot facing east covers 3 × 1 (P5-02)', () => {
    const mesh = generateBuilding(zoneKey('R', 2, 5, 'active', [1, 3]));
    for (const turns of [1, 3]) {
      const got = assembleBuildings([{ mesh: packMeshData(mesh), x: 5, z: 9, w: 3, h: 1, turns }]);
      expectClose(got.positions, packMeshData(viaBuilder(mesh, 5, 9, 3, 1, turns)).positions, 1e-5);
      const { min, max } = bounds(got);
      expect(min[0], `${turns}`).toBeGreaterThanOrEqual(5 + FOOTPRINT_MARGIN - 1e-5);
      expect(max[0], `${turns}`).toBeLessThanOrEqual(8 - FOOTPRINT_MARGIN + 1e-5);
      expect(min[2], `${turns}`).toBeGreaterThanOrEqual(9 + FOOTPRINT_MARGIN - 1e-5);
      expect(max[2], `${turns}`).toBeLessThanOrEqual(10 - FOOTPRINT_MARGIN + 1e-5);
    }
    // The middle of the front edge (local z = 0) ends up on the east side for 3 turns, the west side for 1.
    expect(placedPoint(5, 9, 3, 1, 3, 0.5, 0)).toEqual([8, 9.5]);
    expect(placedPoint(5, 9, 3, 1, 1, 0.5, 0)).toEqual([5, 9.5]);
  });

  it('concatenates several buildings with shifted indices', () => {
    const a = packed(zoneKey('I', 1, 0));
    const b = packed(zoneKey('I', 2, 1));
    const merged = assembleBuildings([
      { mesh: a, x: 0, z: 0, w: 1, h: 1, turns: 0 },
      { mesh: b, x: 1, z: 0, w: 1, h: 1, turns: 2 },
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
    spawn(state, 20, 20, { kind: 'C', stage: 2 });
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
    spawn(state, 14, 2, { kind: 'R', stage: 3 });
    // A stage-8 tower on a 4×4 lot (P5-02): the tallest growing building.
    spawn(state, 0, 5, { kind: 'C', stage: 8, w: 4, h: 4 });
    // A 4×4 coal plant (the tallest stack) anchored on the chunk's last column reaches three tiles past it.
    stampBuilding(state, { kind: 'coal_plant', x: 15, y: 9, w: 4, h: 4, variant: 1 });
    stampBuilding(state, { kind: 'waste_to_energy', x: 6, y: 10, w: 4, h: 4 });
    const layer = new BuildingLayer();
    const rect = chunkRect(state.world, 0);
    const data = layer.build(state, 0, rect)!;
    const { min, max } = bounds(data);
    const box = layer.bounds(rect);
    for (let k = 0; k < 3; k++) {
      expect(min[k]!).toBeGreaterThanOrEqual(box.min[k]!);
      expect(max[k]!).toBeLessThanOrEqual(box.max[k]!);
    }
    expect(max[0]).toBeGreaterThan(rect.x + rect.w + 2); // the 4×4 reaches deep into the next chunk
    expect(max[1]).toBeGreaterThan(5.5);
  });

  it('turns finished parks run-down below 60 % parks funding by recolouring the drawn chunk in place (P3-12)', () => {
    const state = game();
    const park = stampBuilding(state, { kind: 'park', x: 3, y: 3, w: 1, h: 1, variant: 2 });
    const site = stampBuilding(state, { kind: 'lawn', x: 20, y: 20, w: 1, h: 1, variant: 2, state: 'construction' });
    const school = stampBuilding(state, { kind: 'primary_school', x: 8, y: 6, w: 2, h: 2, variant: 5 });
    expect(buildingKeyOf(park, true)).toMatchObject({ kind: 'park', neglected: true });
    expect(buildingKeyOf(site, true)).not.toHaveProperty('neglected');
    expect(buildingKeyOf(school, true)).not.toHaveProperty('neglected');
    const layer = new BuildingLayer();
    const fine = layer.build(state, 0, chunkRect(state.world, 0))!;
    const before = fine.colors.slice();
    expect(layer.restyleParks(state)).toEqual([]);
    // Below 60 %: the chunk's own colour array changes in place, the geometry does not; asked once per flip.
    state.economy.funding.parks = 50;
    const flipped = layer.restyleParks(state);
    expect(flipped.map((f) => f.chunk)).toEqual([chunkIdOf(state.world, 3, 3)]);
    expect(flipped[0]!.colors).toBe(fine.colors);
    expect(fine.colors).not.toEqual(before);
    expect(layer.restyleParks(state)).toEqual([]);
    // A rebuild draws the same look, and reuses every building as drawn.
    const rebuilt = layer.build(state, 0, chunkRect(state.world, 0))!;
    expect(Array.from(rebuilt.colors)).toEqual(Array.from(fine.colors));
    expect(Array.from(rebuilt.positions)).toEqual(Array.from(fine.positions));
    // Back at 60 %: the original colours.
    state.economy.funding.parks = 60;
    const back = layer.restyleParks(state);
    expect(back).toHaveLength(1);
    expect(Array.from(back[0]!.colors)).toEqual(Array.from(before));
  });

  it('draws civic buildings (P2-08) in their footprint like any other building', () => {
    const state = game();
    spawn(state, 6, 6, { kind: 'C' });
    const school = stampBuilding(state, { kind: 'primary_school', x: 8, y: 6, w: 2, h: 2, variant: 5 });
    const park = stampBuilding(state, { kind: 'park', x: 12, y: 6, w: 1, h: 1, variant: 2, state: 'construction' });
    expect(buildingKeyOf(school)).toEqual({ kind: 'primary_school', stage: 1, w: 2, h: 2, variant: 5, state: 'active' });
    expect(buildingKeyOf(park)?.state).toBe('construction');
    const layer = new BuildingLayer();
    expect(layer.build(state, 0, chunkRect(state.world, 0))).not.toBeNull();
    expect(layer.stats.buildings).toBe(3);
    expect(layer.footprintOf(school.id)).toEqual({ x: 8, y: 6, w: 2, h: 2 });
    expect(layer.heightOf(school)).toBeGreaterThan(0.5);
    expect(layer.heightOf(park)).toBeLessThan(0.5);
  });

  it('draws an oblong building on its own tiles, facing the road south of it (P3-00)', () => {
    const state = game();
    const station = stampBuilding(state, { kind: 'police_station', x: 8, y: 8, w: 3, h: 2, variant: 4 });
    road(state, 9, 10);
    road(state, 11, 8); // east, but an oblong building only looks north or south
    expect(buildingFacing(state.world, station)).toBe(2);
    const layer = new BuildingLayer();
    const { min, max } = bounds(layer.build(state, 0, chunkRect(state.world, 0))!);
    expect(min[0]).toBeGreaterThanOrEqual(8);
    expect(max[0]).toBeLessThanOrEqual(11);
    expect(min[2]).toBeGreaterThanOrEqual(8);
    expect(max[2]).toBeLessThanOrEqual(10);
    expect(layer.footprintOf(station.id)).toEqual({ x: 8, y: 8, w: 3, h: 2 });
  });

  it('keys a building abandoned by a fire as burnt out, a declined one as plainly abandoned', () => {
    const state = game();
    const burnt = stampBuilding(state, { kind: 'R', x: 6, y: 6, variant: 3, state: 'abandoned', abandonCause: 'fire' });
    const declined = stampBuilding(state, { kind: 'R', x: 8, y: 6, variant: 3, state: 'abandoned', abandonCause: 'decline' });
    expect(buildingKeyOf(burnt)).toEqual({ kind: 'R', stage: 1, w: 1, h: 1, variant: 3, state: 'abandoned', burnt: true });
    expect(buildingKeyOf(declined)).toEqual({ kind: 'R', stage: 1, w: 1, h: 1, variant: 3, state: 'abandoned' });
    const cache = new BuildingMeshCache();
    new BuildingLayer(cache).build(state, 0, chunkRect(state.world, 0));
    expect(cache.stats.misses).toBe(2);
  });

  it('a funding change reports no world change: no building chunk is rebuilt (P2-08)', () => {
    const state = game();
    stampBuilding(state, { kind: 'primary_school', x: 8, y: 6, w: 2, h: 2 });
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
    expect(buildingKeyOf(state.buildings[2]!)).toEqual({ kind: 'R', stage: 1, w: 1, h: 1, variant: 3, state: 'abandoned' });
  });

  it('marks only the anchor chunk for added, changed and removed buildings and for roads beside them', () => {
    const state = game();
    const layer = new BuildingLayer();
    const added = spawn(state, 15, 15, { w: 2 });
    const big = state.buildings.at(-1)!;
    expect([...layer.affectedChunks(added, state.world, state)]).toEqual([0]);
    spawn(state, 20, 8, { stage: 2 });
    const house = state.buildings.at(-1)! as ZoneBuilding;
    for (let c = 0; c < 4; c++) layer.build(state, c, chunkRect(state.world, c));

    const ctx = newContext();
    upgradeBuilding(state, ctx, house);
    expect([...layer.affectedChunks(ctx.changes, state.world, state)]).toEqual([chunkIdOf(state.world, 20, 8)]);

    const removed = apply(state, { type: 'bulldoze', rect: { x: 16, y: 16, w: 1, h: 1 } });
    expect(removed.buildingsRemoved).toEqual([big.id]);
    expect([...layer.affectedChunks(removed, state.world, state)]).toEqual([0]);

    // A road two tiles east of the house, across the chunk border from nothing else: its chunk is looked at again.
    const beside = apply(state, { type: 'buildRoad', path: [{ x: 22, y: 8 }] });
    expect([...layer.affectedChunks(beside, state.world, state)]).toEqual([chunkIdOf(state.world, 20, 8)]);
    const far = apply(state, { type: 'buildRoad', path: [{ x: 28, y: 20 }] });
    expect([...layer.affectedChunks(far, state.world, state)]).toEqual([]);
  });

  it('a rebuild copies unchanged buildings from the last mesh and equals a fresh assembly', () => {
    const state = game();
    for (let x = 1; x < 15; x += 2) spawn(state, x, 8, { kind: 'C', stage: 2 });
    // A placed building still turns to its road (a growing one keeps its `facing`).
    stampBuilding(state, { kind: 'primary_school', x: 2, y: 10, w: 2, h: 2, state: 'construction' });
    const layer = new BuildingLayer();
    const rect = chunkRect(state.world, 0);
    layer.build(state, 0, rect);
    expect(layer.assembly).toEqual({ reused: 0, placed: 8 });

    const ctx = newContext();
    upgradeBuilding(state, ctx, state.buildings[2] as ZoneBuilding); // the third shop, mid-chunk
    apply(state, { type: 'buildRoad', path: [{ x: 4, y: 11 }] }); // the school now faces east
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
    session.emit(spawn(state, 4, 6, { stage: 1 }));
    session.emit(spawn(state, 20, 20, { kind: 'I', stage: 2 }));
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

describe('growing buildings on lots (P5-02)', () => {
  /** Mean (x, z) of the vertices higher than `y`: where the tall part of a building stands. */
  function tallPart(data: { positions: Float32Array }, y: number): [number, number] {
    let sx = 0;
    let sz = 0;
    let n = 0;
    for (let i = 0; i < data.positions.length; i += 3) {
      if (data.positions[i + 1]! <= y) continue;
      sx += data.positions[i]!;
      sz += data.positions[i + 2]!;
      n++;
    }
    return [sx / n, sz / n];
  }

  it('turns the front to `facing`, not to the nearest road: north 0, east 3, south 2, west 1', () => {
    expect([0, 1, 2, 3].map((f) => facingTurns(f as Facing))).toEqual([0, 3, 2, 1]);
    const world = game().world;
    world.road[idx(world, 10, 9)] = RoadType.Road; // a road north of it does not matter
    for (const facing of [0, 1, 2, 3] as const) {
      expect(buildingTurns(world, { kind: 'C', x: 10, y: 10, w: 2, h: 2, facing }), `${facing}`).toBe(facingTurns(facing));
    }
  });

  it('keys a lot in its own frame: one facing east or west swaps its sides back; a farm is keyed as a farm', () => {
    const state = game();
    const north = stampBuilding(state, { kind: 'R', x: 6, y: 6, w: 1, h: 3, stage: 2, variant: 4, facing: 0 });
    const east = stampBuilding(state, { kind: 'R', x: 8, y: 6, w: 3, h: 1, stage: 2, variant: 4, facing: 1 });
    expect(buildingKeyOf(north)).toEqual({ kind: 'R', stage: 2, w: 1, h: 3, variant: 4, state: 'active' });
    expect(buildingKeyOf(east)).toEqual(buildingKeyOf(north));
    const farm = stampBuilding(state, { kind: 'I', x: 12, y: 12, w: 6, h: 6, stage: 1, developer: 'IA', facing: 3 });
    expect(buildingKeyOf(farm)).toMatchObject({ kind: 'I', stage: 1, w: 6, h: 6, farm: true });
    const factory = stampBuilding(state, { kind: 'I', x: 20, y: 20, w: 3, h: 4, stage: 2, facing: 2 });
    expect(buildingKeyOf(factory)).not.toHaveProperty('farm');
    // Placed kinds keep their catalog footprint whatever their facing.
    const station = stampBuilding(state, { kind: 'police_station', x: 24, y: 6, w: 3, h: 2, facing: 1 });
    expect(buildingKeyOf(station)).toMatchObject({ w: 3, h: 2 });
  });

  it('draws a 1×2 house lot with the house on the road side for every facing, on its own tiles', () => {
    for (const facing of [0, 1, 2, 3] as const) {
      const state = game();
      const across = facing === 1 || facing === 3;
      const b = stampBuilding(state, { kind: 'R', x: 8, y: 8, w: across ? 2 : 1, h: across ? 1 : 2, stage: 1, variant: 2, facing });
      const layer = new BuildingLayer();
      const data = layer.build(state, 0, chunkRect(state.world, 0))!;
      const { min, max } = bounds(data);
      expect(min[0], `${facing}`).toBeGreaterThanOrEqual(8 + FOOTPRINT_MARGIN - 1e-5);
      expect(min[2], `${facing}`).toBeGreaterThanOrEqual(8 + FOOTPRINT_MARGIN - 1e-5);
      expect(max[0], `${facing}`).toBeLessThanOrEqual(8 + b.w - FOOTPRINT_MARGIN + 1e-5);
      expect(max[2], `${facing}`).toBeLessThanOrEqual(8 + b.h - FOOTPRINT_MARGIN + 1e-5);
      // The house (everything above the yard's fence and trees) stands on the front tile.
      const [x, z] = tallPart(data, 0.4);
      const front: Record<Facing, [number, number]> = { 0: [8.5, 8.5], 1: [9.5, 8.5], 2: [8.5, 9.5], 3: [8.5, 8.5] };
      expect(Math.abs(x - front[facing][0]), `${facing}: x ${x}`).toBeLessThan(0.5);
      expect(Math.abs(z - front[facing][1]), `${facing}: z ${z}`).toBeLessThan(0.5);
    }
  });

  it('draws every stage on a lot of its sizes inside the footprint and the chunk bounds', () => {
    const state = game();
    let x = 0;
    for (const [kind, stage, w, h, facing] of [
      ['R', 4, 2, 3, 1], ['R', 6, 3, 3, 2], ['C', 7, 4, 3, 3], ['C', 8, 4, 4, 0], ['I', 3, 6, 4, 1],
    ] as const) {
      stampBuilding(state, { kind, x, y: 8, w, h, stage, variant: 7, facing });
      x += w;
    }
    const layer = new BuildingLayer();
    for (let c = 0; c < 4; c++) {
      const rect = chunkRect(state.world, c);
      const data = layer.build(state, c, rect);
      if (!data) continue;
      const { min, max } = bounds(data);
      const box = layer.bounds(rect);
      for (let k = 0; k < 3; k++) {
        expect(min[k]!).toBeGreaterThanOrEqual(box.min[k]!);
        expect(max[k]!).toBeLessThanOrEqual(box.max[k]!);
      }
    }
    for (const b of state.buildings) {
      const rect = layer.footprintOf(b.id)!;
      expect(rect).toEqual({ x: b.x, y: b.y, w: b.w, h: b.h });
      expect(layer.heightOf(b)).toBeGreaterThan(0.5);
    }
  });
});

describe('buildings on terrain (P5-01)', () => {
  /** A slope rising 8 m a tile to +X (set before the terrain is first sampled: heights never change). */
  function slope(): GameState {
    const state = game();
    const { world } = state;
    for (let y = 0; y < world.height; y++) for (let x = 0; x < world.width; x++) world.elevation[y * world.width + x] = 8 * x;
    return state;
  }

  it('stands a building at the highest ground of its footprint, on a plinth down to the lowest', () => {
    const state = slope();
    spawn(state, 10, 10);
    const layer = new BuildingLayer();
    const rect = chunkRect(state.world, chunkIdOf(state.world, 10, 10));
    const data = layer.build(state, chunkIdOf(state.world, 10, 10), rect)!;
    const terrain = terrainOf(state);
    const { min, max } = terrain.footprintRange({ x: 10, y: 10, w: 1, h: 1 });
    const ys = [];
    for (let i = 1; i < data.positions.length; i += 3) ys.push(data.positions[i]!);
    expect(Math.min(...ys)).toBeLessThan(min);
    expect(Math.min(...ys)).toBeGreaterThan(min - 0.05);
    expect(Math.max(...ys)).toBeGreaterThan(max);
    const box = layer.bounds(rect, state);
    expect(box.min[1]).toBeLessThanOrEqual(Math.min(...ys));
    expect(box.max[1]).toBeGreaterThanOrEqual(Math.max(...ys));
    expect(plinthMesh(terrain, { x: 10, y: 10, w: 1, h: 1 })).not.toBeNull();
  });

  it('draws no plinth on a flat map', () => {
    const state = game();
    expect(terrainOf(state).flat).toBe(true);
    spawn(state, 10, 10);
    const layer = new BuildingLayer();
    const data = layer.build(state, chunkIdOf(state.world, 10, 10), chunkRect(state.world, chunkIdOf(state.world, 10, 10)))!;
    let low = Infinity;
    for (let i = 1; i < data.positions.length; i += 3) low = Math.min(low, data.positions[i]!);
    expect(low).toBeGreaterThanOrEqual(0);
  });

  it('turns a beach to its water, not to the road: as drawn for north and west, round for south and east', () => {
    const world = game().world;
    for (const [facing, turns] of [[0, 0], [3, 0], [2, 2], [1, 2]] as const) {
      const w = facing % 2 === 0 ? 3 : 2;
      expect(buildingTurns(world, { kind: 'beach', x: 10, y: 10, w, h: 5 - w, facing })).toBe(turns);
    }
    expect(buildingTurns(world, { kind: 'R', x: 10, y: 3, w: 1, h: 1, facing: 2 })).toBe(buildingFacing(world, { x: 10, y: 3, w: 1, h: 1 }));
  });
});
