import { describe, expect, it } from 'vitest';
import { RoadMask } from '../../core/rules/roads.ts';
import { meshBounds, type MeshData } from '../../procgen/mesh-data.ts';
import {
  buildHighwayPiece,
  buildRoadPiece,
  CANONICAL_MASK,
  HIGHWAY,
  highwayPieceFor,
  ROAD,
  ROAD_COLORS,
  roadPieceFor,
  rotateMask,
  type RoadPieceKind,
} from './road-pieces.ts';
import { TileWriter } from './tile-writer.ts';

const { N, E, S, W } = RoadMask;
const MASKS = Array.from({ length: 16 }, (_, m) => m);
const SIDES = [N, E, S, W] as const;

interface Hit {
  y: number;
  color: [number, number, number];
}

/** Upward triangles of `mesh` over the point (u, v), highest first. */
function hitsAt(mesh: MeshData, u: number, v: number): Hit[] {
  const { positions: p, normals: n, colors: c, indices } = mesh;
  const hits: Hit[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, d] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    if (n[a * 3 + 1]! < 0.99) continue;
    const [ax, az, bx, bz, dx, dz] = [p[a * 3]!, p[a * 3 + 2]!, p[b * 3]!, p[b * 3 + 2]!, p[d * 3]!, p[d * 3 + 2]!];
    const det = (bz - dz) * (ax - dx) + (dx - bx) * (az - dz);
    const l1 = ((bz - dz) * (u - dx) + (dx - bx) * (v - dz)) / det;
    const l2 = ((dz - az) * (u - dx) + (ax - dx) * (v - dz)) / det;
    if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
    // Float32 positions: round so heights compare equal to the constants.
    hits.push({ y: Math.round(p[a * 3 + 1]! * 1e6) / 1e6, color: [c[a * 4]!, c[a * 4 + 1]!, c[a * 4 + 2]!] });
  }
  return hits.sort((x, y) => y.y - x.y);
}

/** Height of the visible surface over (u, v). */
function heightAt(mesh: MeshData, u: number, v: number): number {
  const top = hitsAt(mesh, u, v)[0];
  if (!top) throw new Error(`nothing at (${u}, ${v})`);
  return top.y;
}

/** (u, v) at `along` ∈ [0, 1] on a side, `depth` in from its edge; `along` runs clockwise seen from above. */
function onSide(side: number, along: number, depth: number): [number, number] {
  if (side === N) return [along, depth];
  if (side === E) return [1 - depth, along];
  if (side === S) return [1 - along, 1 - depth];
  return [depth, 1 - along];
}

/** Every 0.04 of the tile, off the exact edges of the shapes and off the quad diagonals (u ≠ v). */
const GRID_U = Array.from({ length: 25 }, (_, i) => 0.0137 + i * 0.04);
const GRID_V = Array.from({ length: 25 }, (_, i) => 0.0291 + i * 0.04);

function expectNoZFighting(mesh: MeshData): void {
  for (const u of GRID_U) {
    for (const v of GRID_V) {
      const ys = hitsAt(mesh, u, v).map((h) => h.y);
      for (let i = 1; i < ys.length; i++) expect(ys[i - 1]! - ys[i]!, `layers at (${u}, ${v})`).toBeGreaterThanOrEqual(0.002);
    }
  }
}

function expectSaneVertexData(mesh: MeshData, maxY: number): void {
  const { min, max } = meshBounds(mesh);
  for (const k of [0, 2]) {
    expect(min[k]).toBeGreaterThanOrEqual(-1e-6);
    expect(max[k]).toBeLessThanOrEqual(1 + 1e-6);
  }
  expect(min[1]).toBeGreaterThanOrEqual(0);
  expect(max[1]).toBeLessThanOrEqual(maxY + 1e-6);
  for (let i = 0; i < mesh.normals.length; i += 3) {
    expect(Math.hypot(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!)).toBeCloseTo(1, 5);
  }
  for (const c of mesh.colors) {
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThanOrEqual(1);
  }
}

const EXPECTED: Record<number, RoadPieceKind> = {
  0: 'single',
  [N]: 'end', [E]: 'end', [S]: 'end', [W]: 'end',
  [N | S]: 'straight', [E | W]: 'straight',
  [N | E]: 'corner', [E | S]: 'corner', [S | W]: 'corner', [W | N]: 'corner',
  [N | E | S]: 'tee', [E | S | W]: 'tee', [S | W | N]: 'tee', [W | N | E]: 'tee',
  [N | E | S | W]: 'cross',
};

describe('roadPieceFor', () => {
  it.each(MASKS)('mask %i → the right piece, whose canonical mask turns into it', (mask) => {
    const { piece, rotation } = roadPieceFor(mask);
    expect(piece).toBe(EXPECTED[mask]);
    expect(rotateMask(CANONICAL_MASK[piece], rotation)).toBe(mask);
  });

  it('ignores bits above the four directions', () => {
    expect(roadPieceFor(0x10 | N | S)).toEqual(roadPieceFor(N | S));
  });
});

describe('rotateMask', () => {
  it('turns like MeshBuilder.rotateY: a mark at the north edge lands on the side it predicts', () => {
    for (let k = 0; k < 4; k++) {
      const t = new TileWriter();
      t.turned(k, () => t.flat(0.45, 0, 0.55, 0.1, 0, [1, 1, 1]));
      const { min, max } = meshBounds(t.b.build());
      const centre: [number, number] = [(min[0] + max[0]) / 2, (min[2] + max[2]) / 2];
      const side = rotateMask(N, k);
      const [u, v] = onSide(side, 0.5, 0.05);
      expect(centre[0]).toBeCloseTo(u, 6);
      expect(centre[1]).toBeCloseTo(v, 6);
    }
    expect(rotateMask(N | E, 1)).toBe(W | N);
    expect(rotateMask(N | E, 4)).toBe(N | E);
    expect(rotateMask(N | E, -1)).toBe(E | S);
  });
});

describe('road pieces', () => {
  const top = ROAD.sidewalkTop;

  it.each(MASKS)('mask %i: stays in the tile, flat-shaded, without z-fighting', (mask) => {
    const mesh = buildRoadPiece(roadPieceFor(mask));
    expectSaneVertexData(mesh, top);
    expectNoZFighting(mesh);
  });

  it.each(MASKS)('mask %i: sidewalks along closed sides, the shared profile on open ones', (mask) => {
    const mesh = buildRoadPiece(roadPieceFor(mask));
    for (const side of SIDES) {
      for (const along of [0.04, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.96]) {
        const [u, v] = onSide(side, along, 0.01);
        const sidewalk = !(mask & side) || along < ROAD.sidewalk || along > 1 - ROAD.sidewalk;
        if (sidewalk) expect(heightAt(mesh, u, v), `side ${side} at ${along}`).toBe(top);
        else expect(heightAt(mesh, u, v), `side ${side} at ${along}`).toBeLessThanOrEqual(ROAD.paint);
      }
    }
    // The middle of the tile is always roadway (a lone tile is a small plaza).
    expect(heightAt(mesh, 0.5, 0.5)).toBeLessThanOrEqual(ROAD.paint);
  });

  /** Length of tile edge on `side` closed by outward vertical faces (area of those faces / their height). */
  function edgeFaceLength(mesh: MeshData, side: number): number {
    const out = { [N]: [0, -1], [E]: [1, 0], [S]: [0, 1], [W]: [-1, 0] }[side]!;
    const { positions: p, normals: n, indices } = mesh;
    let area = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const ids = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
      const a = ids[0]!;
      if (Math.abs(n[a * 3]! - out[0]!) > 1e-6 || Math.abs(n[a * 3 + 2]! - out[1]!) > 1e-6) continue;
      // On the tile edge: x = 0 / 1 for west / east, z = 0 / 1 for north / south.
      const onEdge = ids.every((i) => (out[0] !== 0 ? Math.abs(p[i * 3]! - (out[0]! > 0 ? 1 : 0)) : Math.abs(p[i * 3 + 2]! - (out[1]! > 0 ? 1 : 0))) < 1e-6);
      if (!onEdge) continue;
      const [b, c] = [ids[1]!, ids[2]!];
      const u = [p[b * 3]! - p[a * 3]!, p[b * 3 + 1]! - p[a * 3 + 1]!, p[b * 3 + 2]! - p[a * 3 + 2]!];
      const v = [p[c * 3]! - p[a * 3]!, p[c * 3 + 1]! - p[a * 3 + 1]!, p[c * 3 + 2]! - p[a * 3 + 2]!];
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    return area / top;
  }

  it.each(MASKS)('mask %i: sidewalks are closed towards the tile edge (a lower highway or grass next door)', (mask) => {
    const mesh = buildRoadPiece(roadPieceFor(mask));
    for (const side of SIDES) {
      expect(edgeFaceLength(mesh, side), `side ${side}`).toBeCloseTo(mask & side ? 2 * ROAD.sidewalk : 1, 4);
    }
  });

  it('straight: dashed centre line in step with the neighbours', () => {
    const mesh = buildRoadPiece(roadPieceFor(N | S));
    expect(heightAt(mesh, 0.5, 0.25)).toBe(ROAD.paint);
    expect(heightAt(mesh, 0.5, 0.75)).toBe(ROAD.paint);
    expect(heightAt(mesh, 0.5, 0.02)).toBe(0);
    expect(heightAt(mesh, 0.5, 0.98)).toBe(0);
  });

  it('corner: rounded curb outside the turn, square island inside it', () => {
    const mesh = buildRoadPiece(roadPieceFor(N | E));
    // Outer corner (south-west): sidewalk bulges into the roadway along a radius.
    expect(heightAt(mesh, 0.17, 0.83)).toBe(top);
    expect(heightAt(mesh, 0.2, 0.8)).toBe(0);
    // Inner corner (north-east): island of sidewalk width.
    expect(heightAt(mesh, 0.9, 0.1)).toBe(top);
    expect(heightAt(mesh, 0.8, 0.2)).toBe(0);
    // Centre line follows the turn: on the quarter circle of radius 0.5 around the inner corner.
    const a = Math.PI / 8;
    expect(heightAt(mesh, 1 - 0.5 * Math.cos(a), 0.5 * Math.sin(a))).toBe(ROAD.paint);
  });

  /** Paint ↔ asphalt switches along a line across the arm of `side`, `depth` in from the edge. */
  function stripesAcross(mesh: MeshData, side: number, depth: number): number {
    let switches = 0;
    let prev: number | null = null;
    for (let along = ROAD.sidewalk + 0.005; along < 1 - ROAD.sidewalk - 0.005; along += 0.0025) {
      const [u, v] = onSide(side, along, depth);
      const y = heightAt(mesh, u, v);
      if (prev !== null && y !== prev) switches++;
      prev = y;
    }
    return switches;
  }

  it.each(MASKS)('mask %i: zebra crossings on the arms of junctions only', (mask) => {
    const mesh = buildRoadPiece(roadPieceFor(mask));
    const junction = [N, E, S, W].filter((s) => mask & s).length >= 3;
    for (const side of SIDES) {
      if (!(mask & side)) continue;
      const stripes = stripesAcross(mesh, side, 0.08);
      if (junction) expect(stripes).toBeGreaterThanOrEqual(14);
      else expect(stripes).toBe(0);
    }
  });

  it('uses the road palette: asphalt in the middle, paving on the sidewalk', () => {
    const mesh = buildRoadPiece(roadPieceFor(E | W));
    expect(hitsAt(mesh, 0.5, 0.3)[0]!.color.map((c) => c.toFixed(3))).toEqual(ROAD_COLORS.asphalt.map((c) => c.toFixed(3)));
    expect(hitsAt(mesh, 0.5, 0.05)[0]!.color.map((c) => c.toFixed(3))).toEqual(ROAD_COLORS.paving.map((c) => c.toFixed(3)));
  });
});

describe('highway pieces', () => {
  it.each(MASKS)('mask %i: lanes along the highway axis, side roads open the median', (mask) => {
    for (const alongX of [false, true]) {
      const through = alongX ? E | W : N | S;
      const sides = mask & ~through;
      const piece = highwayPieceFor(mask, alongX);
      expect(piece.piece).toBe(sides === 0 ? 'straight' : sides === (15 & ~through) ? 'cross' : 'tee');
      expect(rotateMask(CANONICAL_MASK[piece.piece], piece.rotation) & ~through).toBe(sides);

      const mesh = buildHighwayPiece(piece);
      expectSaneVertexData(mesh, HIGHWAY.medianTop);
      expectNoZFighting(mesh);
      // Median along the axis near the tile ends, open in the middle where a side road joins.
      const atEnd = (d: number): [number, number] => (alongX ? [d, 0.5] : [0.5, d]);
      expect(heightAt(mesh, ...atEnd(0.05))).toBe(HIGHWAY.medianTop);
      expect(heightAt(mesh, ...atEnd(0.5))).toBe(sides === 0 ? HIGHWAY.medianTop : 0);
      // Shoulders: solid along closed sides, cut over the side road's roadway.
      for (const side of SIDES) {
        if (side & through) continue;
        const [u, v] = onSide(side, 0.5, 0.03);
        const shoulder = hitsAt(mesh, u, v)[0]!;
        if (mask & side) expect(shoulder.y).toBe(0);
        else expect(shoulder.color.map((c) => c.toFixed(3))).toEqual(ROAD_COLORS.shoulder.map((c) => c.toFixed(3)));
        const [eu, ev] = onSide(side, 0.07, 0.03);
        expect(heightAt(mesh, eu, ev)).toBe(ROAD.paint);
      }
    }
  });

  it('straight: four lanes — two dashed dividers between solid edges', () => {
    const mesh = buildHighwayPiece(highwayPieceFor(N | S, false));
    const paint: number[] = [];
    for (let u = 0.005; u < 1; u += 0.0025) if (heightAt(mesh, u, 0.25) === ROAD.paint) paint.push(u);
    // On each side of the median: shoulder with its edge line, lane divider, line by the median.
    const runs = paint.filter((u, i) => i === 0 || u - paint[i - 1]! > 0.003);
    expect(runs.length).toBe(6);
    expect(heightAt(mesh, 0.2635, 0.5)).toBe(0); // gap between dashes
  });
});
