import { describe, expect, it } from 'vitest';
import { createNewGame } from '../core/state.ts';
import { meshBounds, type MeshData } from '../procgen/mesh-data.ts';
import { luma } from '../procgen/palette.ts';
import { buildBackdrop } from './backdrop-layer.ts';
import { buildOutsideForest } from './backdrop-forest.ts';
import {
  backdropMargin,
  buildLand,
  buildOutsideHighway,
  buildOutsideRoads,
  distanceOutside,
  HAZE,
  hazeDistance,
  hazeReach,
  highwayExits,
  landColor,
  LAND_Y,
  RIM,
  roadExits,
  roadExitsKey,
} from './backdrop.ts';
import { recomputeRoadNetwork } from '../core/rules/roads.ts';
import { RoadType } from '../core/types.ts';
import { GRASS } from './chunks/ground.ts';

/** Seed 42 on 64×64: the highway runs along X on row 39 (see ground.test.ts). */
const state = createNewGame({ seed: 42, size: 64, createdAt: 'test' });
const { world } = state;
const HIGHWAY_ROW = 39;

function triangles(mesh: MeshData): { a: number; b: number; c: number }[] {
  const out = [];
  for (let k = 0; k < mesh.indices.length; k += 3) out.push({ a: mesh.indices[k]!, b: mesh.indices[k + 1]!, c: mesh.indices[k + 2]! });
  return out;
}

const vertex = (mesh: MeshData, i: number): [number, number, number] => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
const colorOf = (mesh: MeshData, i: number): [number, number, number] => [mesh.colors[i * 4]!, mesh.colors[i * 4 + 1]!, mesh.colors[i * 4 + 2]!];

/** y component of the MeshData triangle normal cross(c − a, b − a) (D-25). */
function normalY(mesh: MeshData, t: { a: number; b: number; c: number }): number {
  const a = vertex(mesh, t.a);
  const b = vertex(mesh, t.b);
  const c = vertex(mesh, t.c);
  return (c[2] - a[2]) * (b[0] - a[0]) - (c[0] - a[0]) * (b[2] - a[2]);
}

describe('buildBackdrop', () => {
  const mesh = buildLand(world, state.meta.seed);
  const margin = backdropMargin(64, 64);
  const land = triangles(mesh);

  it('surrounds the map out to the margin and leaves the map itself open', () => {
    const { min, max } = meshBounds(mesh);
    expect(min[0]).toBe(-margin);
    expect(min[2]).toBe(-margin);
    expect(max[0]).toBe(64 + margin);
    expect(max[2]).toBe(64 + margin);
    expect(land.length).toBeGreaterThan(1000);
    for (const t of land) {
      const [ax, , az] = vertex(mesh, t.a);
      const [bx, , bz] = vertex(mesh, t.b);
      const [cx, , cz] = vertex(mesh, t.c);
      const x = (ax + bx + cx) / 3;
      const z = (az + bz + cz) / 3;
      expect(x < 0 || x > 64 || z < 0 || z > 64, `triangle at ${x}, ${z}`).toBe(true);
    }
  });

  it('faces up in the MeshData winding (D-25) and lies just below the map ground', () => {
    for (const t of land) {
      expect(normalY(mesh, t)).toBeGreaterThan(0);
      expect(mesh.normals[t.a * 3 + 1]).toBe(1);
      expect(vertex(mesh, t.a)[1]).toBeCloseTo(LAND_Y, 9);
    }
    expect(LAND_Y).toBeLessThan(0);
    expect(LAND_Y).toBeGreaterThan(-0.01);
  });

  it('fades the land into the haze: muted near the edge, a darker rim, the sky colour far away', () => {
    const fade = hazeDistance(64, 64);
    const near = landColor(42, -2.5, 20, 2.5, fade);
    const rim = landColor(42, -0.01, 20, 0.01, fade);
    expect(luma(near)).toBeLessThan(luma(GRASS));
    expect(luma(rim)).toBeLessThan(luma(landColor(42, -RIM, 20, RIM, fade)));
    const far = landColor(42, -80, 20, 80, fade);
    for (let ch = 0; ch < 3; ch++) expect(far[ch]).toBeCloseTo(HAZE[ch]!, 9);
    // The outer border of the mesh is pure haze, i.e. the clear colour: no seam with the sky.
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      const [x, , z] = vertex(mesh, i);
      if (distanceOutside(64, 64, x, z) < margin - 1e-6) continue;
      const c = colorOf(mesh, i);
      for (let ch = 0; ch < 3; ch++) expect(c[ch]).toBeCloseTo(HAZE[ch]!, 6);
    }
  });

  it('runs the highway on past both ends of the map until it fades out', () => {
    expect(highwayExits(world)).toEqual([
      { x: 0, y: HIGHWAY_ROW, dx: -1, dy: 0 },
      { x: 63, y: HIGHWAY_ROW, dx: 1, dy: 0 },
    ]);
    const highway = buildOutsideHighway(world);
    const road = [];
    for (let i = 0; i < highway.positions.length / 3; i++) {
      const [x, y, z] = vertex(highway, i);
      expect(y).toBeGreaterThanOrEqual(0);
      road.push({ x, z });
    }
    expect(road.length).toBeGreaterThan(0);
    for (const p of road) {
      expect(p.z).toBeGreaterThanOrEqual(HIGHWAY_ROW - 1e-4);
      expect(p.z).toBeLessThanOrEqual(HIGHWAY_ROW + 1 + 1e-4);
      expect(p.x <= 1e-4 || p.x >= 64 - 1e-4).toBe(true);
    }
    const reach = Math.ceil(hazeReach(hazeDistance(64, 64)));
    expect(reach).toBeLessThan(margin);
    expect(Math.min(...road.map((p) => p.x))).toBeCloseTo(-reach, 4);
    expect(Math.max(...road.map((p) => p.x))).toBeCloseTo(64 + reach, 4);
    // Its far end is pure haze: it ends without a visible edge.
    for (let i = 0; i < highway.positions.length / 3; i++) {
      const [x, , z] = vertex(highway, i);
      if (distanceOutside(64, 64, x, z) < reach - 1e-4) continue;
      const c = colorOf(highway, i);
      for (let ch = 0; ch < 3; ch++) expect(c[ch]).toBeCloseTo(HAZE[ch]!, 6);
    }
  });

  it('runs a road to the map edge on outside, like the highway (P5-04); none without one', () => {
    expect(roadExits(world)).toEqual([]);
    expect(buildOutsideRoads(world).indices.length).toBe(0);
    const edged = createNewGame({ seed: 42, size: 64, createdAt: 'test' }).world;
    for (let y = 0; y < 5; y++) edged.road[y * 64 + 10] = RoadType.Road;
    recomputeRoadNetwork(edged);
    expect(roadExits(edged)).toEqual([{ x: 10, y: 0, dx: 0, dy: -1 }]);
    expect(roadExitsKey(edged)).not.toBe(roadExitsKey(world));
    const roads = buildOutsideRoads(edged);
    expect(roads.indices.length).toBeGreaterThan(0);
    for (let i = 0; i < roads.positions.length / 3; i++) {
      const [x, , z] = vertex(roads, i);
      expect(x).toBeGreaterThanOrEqual(10 - 1e-4);
      expect(x).toBeLessThanOrEqual(11 + 1e-4);
      expect(z).toBeLessThanOrEqual(1e-4);
    }
  });

  it('puts the flat parts (land, highway, baked shadows) in one mesh and the trees in another, deterministic', () => {
    const all = buildBackdrop(world, state.meta.seed);
    const forest = buildOutsideForest(world, state.meta.seed);
    const flat = [mesh, buildOutsideHighway(world), forest.shadows];
    expect(all.ground.positions.length).toBe(flat.reduce((s, m) => s + m.positions.length, 0));
    expect(all.ground.indices.length).toBe(flat.reduce((s, m) => s + m.indices.length, 0));
    expect(all.forest).toEqual(forest.trees);
    expect(all.forest).toHaveLength(4);
    expect(buildBackdrop(world, state.meta.seed)).toEqual(all);
  });
});
