import { describe, expect, it } from 'vitest';
import { createWorldChange, type WorldChange } from '../../core/events.ts';
import { applyCommand } from '../../core/rules/apply.ts';
import type { Command } from '../../core/rules/commands.ts';
import { RoadMask } from '../../core/rules/roads.ts';
import { createNewGame, type GameState } from '../../core/state.ts';
import { RoadType, ZoneType } from '../../core/types.ts';
import { chunkIdOf, markTileDirty } from '../../core/world/chunks.ts';
import { meshBounds, type MeshData, type Rgb } from '../../procgen/mesh-data.ts';
import { luma } from '../../procgen/palette.ts';
import { LANDFILL_GROUND } from '../../procgen/waste/index.ts';
import {
  buildGroundChunk,
  DENSITY_FRAMES,
  densityFrames,
  grassColor,
  groundChunksFor,
  groundTileColor,
  roadPieceAt,
  roadPieceMesh,
  ZONE_COLORS,
} from './ground.ts';
import { HIGHWAY, ROAD } from './road-pieces.ts';

/** Seed 42 on 64×64: the highway runs along X on row 39 (chunk row 2). */
const fresh = (): GameState => createNewGame({ seed: 42, size: 64, createdAt: 'test' });
const HIGHWAY_ROW = 39;

function run(state: GameState, cmd: Command): WorldChange {
  const ctx = { changes: createWorldChange(), events: [] };
  expect(applyCommand(state, cmd, ctx).ok).toBe(true);
  return ctx.changes;
}

/** Vertices of `mesh` inside tile (x, y) (with a hair of slack for float32 edges). */
function verticesIn(mesh: MeshData, x: number, y: number): { y: number; color: Rgb }[] {
  const out: { y: number; color: Rgb }[] = [];
  const p = mesh.positions;
  for (let i = 0; i < p.length / 3; i++) {
    const [px, py, pz] = [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
    if (px < x - 1e-4 || px > x + 1 + 1e-4 || pz < y - 1e-4 || pz > y + 1 + 1e-4) continue;
    out.push({ y: py, color: [mesh.colors[i * 4]!, mesh.colors[i * 4 + 1]!, mesh.colors[i * 4 + 2]!] });
  }
  return out;
}

/** Colour of the topmost upward triangle over the world point (px, pz). */
function colorAt(mesh: MeshData, px: number, pz: number): string | null {
  const { positions: p, normals: n, colors: c, indices } = mesh;
  let best: { y: number; color: string } | null = null;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, d] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    if (n[a * 3 + 1]! < 0.99) continue;
    const [ax, az, bx, bz, dx, dz] = [p[a * 3]!, p[a * 3 + 2]!, p[b * 3]!, p[b * 3 + 2]!, p[d * 3]!, p[d * 3 + 2]!];
    const det = (bz - dz) * (ax - dx) + (dx - bx) * (az - dz);
    const l1 = ((bz - dz) * (px - dx) + (dx - bx) * (pz - dz)) / det;
    const l2 = ((dz - az) * (px - dx) + (ax - dx) * (pz - dz)) / det;
    if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
    const y = p[a * 3 + 1]!;
    if (!best || y > best.y) best = { y, color: [c[a * 4]!, c[a * 4 + 1]!, c[a * 4 + 2]!].map((k) => k.toFixed(4)).join() };
  }
  return best?.color ?? null;
}

const hexOf = (c: Rgb): string => c.map((k) => Math.fround(k).toFixed(4)).join();

const distance = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('ground', () => {
  const state = fresh();

  it('builds one upward quad per grass tile of the chunk', () => {
    const mesh = buildGroundChunk(state, { x: 16, y: 0, w: 16, h: 16 });
    expect(mesh.positions.length / 3).toBe(256 * 4);
    expect(mesh.indices.length / 3).toBe(256 * 2);
    expect(meshBounds(mesh)).toEqual({ min: [16, 0, 0], max: [32, 0, 16] });
    for (let i = 0; i < mesh.normals.length; i += 3) {
      expect(mesh.normals[i + 1]).toBe(1);
    }
  });

  it('colours tiles deterministically with a light noise around the grass colour', () => {
    const a = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    const b = buildGroundChunk(state, { x: 0, y: 0, w: 16, h: 16 });
    expect(a.colors).toEqual(b.colors);
    const seen = new Set<string>();
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const [r, g, bl] = grassColor(42, x, y);
        expect(g).toBeGreaterThan(r);
        expect(g).toBeGreaterThan(bl);
        for (const c of [r, g, bl]) expect(c).toBeGreaterThanOrEqual(0);
        seen.add([r, g, bl].map((c) => c.toFixed(3)).join());
      }
    }
    expect(seen.size).toBeGreaterThan(1000);
    expect(grassColor(42, 3, 4)).not.toEqual(grassColor(43, 3, 4));
  });

  it('replaces highway tiles by highway pieces with the median along the highway', () => {
    const rect = { x: 0, y: 32, w: 16, h: 16 };
    const mesh = buildGroundChunk(state, rect);
    const piece = roadPieceAt(state.world, 5, HIGHWAY_ROW);
    expect(piece).toEqual({ type: RoadType.Highway, piece: { piece: 'straight', rotation: 1 } });
    const highway = roadPieceMesh(RoadType.Highway, piece.piece);
    expect(mesh.positions.length / 3).toBe(240 * 4 + 16 * (highway.positions.length / 3));
    expect(meshBounds(mesh).max[1]).toBeCloseTo(HIGHWAY.medianTop, 6);
    const tile = verticesIn(mesh, 5, HIGHWAY_ROW);
    expect(Math.max(...tile.map((v) => v.y))).toBeCloseTo(HIGHWAY.medianTop, 6);
    // The tile above is plain grass.
    expect(verticesIn(mesh, 5, HIGHWAY_ROW - 2).every((v) => v.y === 0)).toBe(true);
  });

  it('caches piece geometry per road type, piece and rotation', () => {
    const straight = { piece: 'straight', rotation: 0 } as const;
    expect(roadPieceMesh(RoadType.Road, straight)).toBe(roadPieceMesh(RoadType.Road, { ...straight }));
    expect(roadPieceMesh(RoadType.Road, straight)).not.toBe(roadPieceMesh(RoadType.Highway, straight));
    expect(roadPieceMesh(RoadType.Road, straight)).not.toBe(roadPieceMesh(RoadType.Road, { piece: 'straight', rotation: 1 }));
  });

  it('draws roads from their masks: a street off the highway ends in a dead end, the highway gets a tee', () => {
    const s = fresh();
    run(s, { type: 'buildRoad', path: [{ x: 10, y: HIGHWAY_ROW - 1 }, { x: 10, y: HIGHWAY_ROW - 2 }, { x: 10, y: HIGHWAY_ROW - 3 }] });
    expect(roadPieceAt(s.world, 10, HIGHWAY_ROW - 3).piece).toEqual({ piece: 'end', rotation: 2 }); // open to the south
    expect(roadPieceAt(s.world, 10, HIGHWAY_ROW - 2).piece).toEqual({ piece: 'straight', rotation: 0 });
    // Highway along X with a side road from the north: canonical west side turned three quarters.
    expect(roadPieceAt(s.world, 10, HIGHWAY_ROW).piece.piece).toBe('tee');
    const mesh = buildGroundChunk(s, { x: 0, y: 32, w: 16, h: 16 });
    const street = verticesIn(mesh, 10, HIGHWAY_ROW - 2);
    expect(Math.max(...street.map((v) => v.y))).toBeCloseTo(ROAD.sidewalkTop, 6);
    // Sidewalks run along the closed west and east sides of the straight piece.
    const highs = street.filter((v) => Math.abs(v.y - ROAD.sidewalkTop) < 1e-6).length;
    expect(highs).toBeGreaterThan(8);
  });

  it('tints empty zoned lots and frames them; built lots stay grass', () => {
    const s = fresh();
    run(s, { type: 'zone', rect: { x: 2, y: 2, w: 3, h: 1 }, zone: 'R' });
    run(s, { type: 'zone', rect: { x: 2, y: 4, w: 1, h: 1 }, zone: 'C' });
    run(s, { type: 'zone', rect: { x: 2, y: 6, w: 1, h: 1 }, zone: 'I' });
    s.world.building[2 * 64 + 4] = 1; // stand-in for a building on the third R lot
    const mesh = buildGroundChunk(s, { x: 0, y: 0, w: 16, h: 16 });
    // 9 quads per empty zoned lot (tint margin, frame, tint centre), one per other tile.
    expect(mesh.positions.length / 3).toBe((252 + 4 * 9) * 4);
    const tint = hexOf(groundTileColor(s, 2, 2));
    expect(tint).not.toBe(hexOf(grassColor(42, 2, 2)));
    expect(colorAt(mesh, 2.5, 2.5)).toBe(tint);
    expect(colorAt(mesh, 2.02, 2.5)).toBe(tint);
    const frame = colorAt(mesh, 2.055, 2.5);
    expect(frame).not.toBe(tint);
    expect(colorAt(mesh, 2.5, 2.945)).toBe(frame);
    // Built lot: plain grass, like unzoned land.
    expect(groundTileColor(s, 4, 2)).toEqual(grassColor(42, 4, 2));
    expect(colorAt(mesh, 4.055, 2.5)).toBe(hexOf(grassColor(42, 4, 2)));
  });

  it('tells the density of an empty lot by its frame lines: one, two or three (P2-08)', () => {
    const s = fresh();
    run(s, { type: 'zone', rect: { x: 2, y: 2, w: 1, h: 1 }, zone: 'R', density: 'low' });
    run(s, { type: 'zone', rect: { x: 4, y: 2, w: 1, h: 1 }, zone: 'R', density: 'medium' });
    run(s, { type: 'zone', rect: { x: 6, y: 2, w: 1, h: 1 }, zone: 'C', density: 'high' });
    expect(densityFrames(1)).toBe(DENSITY_FRAMES[1]);
    expect(densityFrames(3)).toHaveLength(3);
    const mesh = buildGroundChunk(s, { x: 0, y: 0, w: 16, h: 16 });
    // Per lot: 4 tint and 4 frame quads per line, plus the centre.
    expect(mesh.positions.length / 3).toBe((253 + 9 + 17 + 25) * 4);
    const [inset, width] = DENSITY_FRAMES[3][2]!;
    const between = (x: number): string | null => colorAt(mesh, x + inset - 0.01, 2.5);
    const onLine = (x: number): string | null => colorAt(mesh, x + inset + width / 2, 2.5);
    // The third line exists only on the high lot; elsewhere that spot is the plain tint.
    expect(onLine(6)).not.toBe(between(6));
    expect(onLine(2)).toBe(colorAt(mesh, 2.5, 2.5));
    expect(onLine(4)).toBe(colorAt(mesh, 4.5, 2.5));
  });

  it('draws landfill as a dirt pit with a berm, narrow towards the next landfill tile', () => {
    const s = fresh();
    run(s, { type: 'zoneLandfill', rect: { x: 2, y: 8, w: 2, h: 2 } });
    const mesh = buildGroundChunk(s, { x: 0, y: 0, w: 16, h: 16 });
    const pit = colorAt(mesh, 2.5, 8.5);
    const berm = colorAt(mesh, 2.03, 8.5);
    expect(pit).not.toBe(berm);
    expect(pit).not.toBe(hexOf(grassColor(42, 2, 8)));
    // Inside the site the berm is narrower: 0.07 from a shared edge is pit already, at the outer edge berm.
    expect(colorAt(mesh, 2.93, 8.5)).toBe(pit);
    expect(colorAt(mesh, 2.5, 8.93)).toBe(pit);
    expect(colorAt(mesh, 2.5, 8.03)).not.toBe(pit);
    const brown = (c: string | null): boolean => {
      const [r, g, b] = (c ?? '').split(',').map(Number) as [number, number, number];
      return r > g && g > b;
    };
    expect(brown(pit) && brown(berm)).toBe(true);
    expect(LANDFILL_GROUND.berm).not.toEqual(LANDFILL_GROUND.pit);
  });

  it('keeps zone tints apart from each other but close to the grass in brightness', () => {
    const grass = grassColor(42, 10, 10);
    const s = fresh();
    const tints = (['R', 'C', 'I'] as const).map((zone, k) => {
      s.world.zone[10 * 64 + 10 + k] = ZoneType[zone];
      return groundTileColor(s, 10 + k, 10);
    });
    for (let a = 0; a < 3; a++) {
      expect(distance(tints[a]!, grass)).toBeGreaterThan(0.04);
      expect(Math.abs(luma(tints[a]!) - luma(grass))).toBeLessThan(0.12);
      for (let b = a + 1; b < 3; b++) expect(distance(tints[a]!, tints[b]!)).toBeGreaterThan(0.08);
    }
    expect(Object.keys(ZONE_COLORS)).toEqual(['R', 'C', 'I']);
  });
});

describe('groundChunksFor', () => {
  const sorted = (chunks: Iterable<number>): number[] => [...chunks].sort((a, b) => a - b);

  it('rebuilds the neighbour chunk whose road mask changed across the border', () => {
    const s = fresh();
    run(s, { type: 'buildRoad', path: [{ x: 16, y: 5 }, { x: 17, y: 5 }] });
    const change = run(s, { type: 'buildRoad', path: [{ x: 15, y: 5 }] });
    expect(s.world.roadMask[5 * 64 + 16]).toBe(RoadMask.E | RoadMask.W);
    expect(sorted(groundChunksFor(change, s.world))).toEqual([0, 1]);
  });

  it('rebuilds only the chunk of a road away from chunk borders', () => {
    const s = fresh();
    const change = run(s, { type: 'buildRoad', path: [{ x: 40, y: 8 }, { x: 41, y: 8 }] });
    expect(sorted(groundChunksFor(change, s.world))).toEqual([2]);
  });

  it('rebuilds zoned and dezoned chunks; demolishing a road updates its neighbours', () => {
    const s = fresh();
    expect(sorted(groundChunksFor(run(s, { type: 'zone', rect: { x: 14, y: 14, w: 4, h: 4 }, zone: 'I' }), s.world))).toEqual([0, 1, 4, 5]);
    run(s, { type: 'buildRoad', path: [{ x: 30, y: 20 }, { x: 31, y: 20 }, { x: 32, y: 20 }] });
    const change = run(s, { type: 'bulldoze', rect: { x: 32, y: 20, w: 1, h: 1 } });
    expect(sorted(groundChunksFor(change, s.world))).toEqual([5, 6]);
  });

  it('rebuilds the next chunk when landfill on a chunk edge changes its neighbour’s berm', () => {
    const s = fresh();
    run(s, { type: 'zoneLandfill', rect: { x: 16, y: 5, w: 2, h: 2 } });
    expect(sorted(groundChunksFor(run(s, { type: 'zoneLandfill', rect: { x: 14, y: 5, w: 2, h: 2 } }), s.world))).toEqual([0, 1]);
    // An ordinary zone on the edge does not reach over.
    expect(sorted(groundChunksFor(run(s, { type: 'zone', rect: { x: 15, y: 9, w: 1, h: 1 }, zone: 'R' }), s.world))).toEqual([0]);
  });

  it('reacts to buildings appearing or vanishing on zoned lots, not to stage changes', () => {
    const s = fresh();
    run(s, { type: 'zone', rect: { x: 40, y: 40, w: 2, h: 1 }, zone: 'R' });
    const i = 40 * 64 + 40;
    const chunk = chunkIdOf(s.world, 40, 40);
    const change = (mutate: () => void, lists: Partial<Pick<WorldChange, 'buildingsAdded' | 'buildingsChanged' | 'buildingsRemoved'>>): WorldChange => {
      mutate();
      const c = { ...createWorldChange(), ...lists };
      markTileDirty(c.dirty, s.world, 'buildings', i);
      return c;
    };
    expect(sorted(groundChunksFor(change(() => (s.world.building[i] = 7), { buildingsAdded: [7] }), s.world))).toEqual([chunk]);
    expect(sorted(groundChunksFor(change(() => undefined, { buildingsChanged: [7] }), s.world))).toEqual([]);
    expect(sorted(groundChunksFor(change(() => (s.world.building[i] = 0), { buildingsRemoved: [7] }), s.world))).toEqual([chunk]);
    // Buildings off zoned land (utilities clear the zone themselves, through `ground`).
    s.world.zone[i] = ZoneType.None;
    expect(sorted(groundChunksFor(change(() => (s.world.building[i] = 8), { buildingsAdded: [8] }), s.world))).toEqual([]);
  });
});
