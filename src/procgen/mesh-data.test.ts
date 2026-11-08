import { describe, expect, it } from 'vitest';
import {
  boxWalls,
  DEFAULT_AO,
  meshBounds,
  mergeMeshData,
  MeshBuilder,
  subWall,
  triangleCount,
  wallNormal,
  wallSize,
  type MeshData,
  type Vec3,
} from './mesh-data.ts';

const WHITE = [1, 1, 1] as const;

/** Normal of triangle `t`, recomputed from positions with our winding: cross(c - a, b - a). */
function faceNormal(m: MeshData, t: number): Vec3 {
  const p = (i: number): Vec3 => {
    const k = m.indices[t * 3 + i]! * 3;
    return [m.positions[k]!, m.positions[k + 1]!, m.positions[k + 2]!];
  };
  const [a, b, c] = [p(0), p(1), p(2)];
  const u: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = Math.hypot(...n);
  return [n[0] / len, n[1] / len, n[2] / len];
}

function normalsOf(m: MeshData): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < m.normals.length; i += 3) out.push([m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!]);
  return out;
}

/** Every stored normal is unit length and agrees with its triangle's winding. */
function expectConsistent(m: MeshData): void {
  for (let t = 0; t < triangleCount(m); t++) {
    const n = faceNormal(m, t);
    const k = m.indices[t * 3]! * 3;
    const stored: Vec3 = [m.normals[k]!, m.normals[k + 1]!, m.normals[k + 2]!];
    expect(Math.hypot(...stored)).toBeCloseTo(1, 5);
    expect(n[0] * stored[0] + n[1] * stored[1] + n[2] * stored[2]).toBeGreaterThan(0.999);
  }
}

describe('MeshBuilder primitives', () => {
  it('builds a closed box with outward flat normals', () => {
    const m = new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 2, 3, WHITE, { bottom: true }).build();
    expect(triangleCount(m)).toBe(12);
    expect(m.positions.length).toBe(24 * 3);
    expectConsistent(m);
    const dirs = new Set(normalsOf(m).map((n) => n.map((c) => Math.round(c)).join(',')));
    expect(dirs).toEqual(new Set(['0,0,-1', '1,0,0', '0,0,1', '-1,0,0', '0,1,0', '0,-1,0']));
    expect(meshBounds(m)).toEqual({ min: [0, 0, 0], max: [1, 2, 3] });
  });

  it('omits the bottom face by default and the top on request', () => {
    expect(triangleCount(new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 1, 1, WHITE).build())).toBe(10);
    expect(triangleCount(new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 1, 1, WHITE, { top: null }).build())).toBe(8);
  });

  it('builds roofs, cylinders and cones with consistent winding', () => {
    const b = new MeshBuilder({ ao: null });
    b.prism(0, 0, 2, 1, 1, 0.5, WHITE, 'x');
    b.prism(3, 0, 4, 2, 1, 0.5, WHITE, 'z');
    b.hipRoof(5, 0, 7, 1, 1, 0.5, WHITE);
    b.hipRoof(8, 0, 9, 2, 1, 0.5, WHITE);
    b.pyramid(10, 0, 11, 1, 0, 1, WHITE);
    b.cylinder(12, 0, 0.5, 0, 1, 8, WHITE, { topRadius: 0.3 });
    b.cone(14, 0, 0.5, 0, 1, 6, WHITE);
    b.hexahedron(
      [[0, 0, 5], [1, 0.5, 5], [1, 0.5, 6], [0, 0, 6], [0, 0.1, 5], [1, 0.6, 5], [1, 0.6, 6], [0, 0.1, 6]],
      WHITE,
    );
    const m = b.build();
    expectConsistent(m);
    // Roof faces point up, never down.
    for (const n of normalsOf(m)) expect(n[1]).toBeGreaterThan(-1e-6);
  });

  it('runs a z gable ridge along z', () => {
    const m = new MeshBuilder({ ao: null }).prism(0, 0, 1, 2, 0, 1, WHITE, 'z').build();
    let ridge = 0;
    for (let i = 0; i < m.positions.length; i += 3) if (m.positions[i + 1]! > 0.99) ridge++;
    expect(ridge).toBeGreaterThan(0);
    for (let i = 0; i < m.positions.length; i += 3) if (m.positions[i + 1]! > 0.99) expect(m.positions[i]).toBeCloseTo(0.5, 6);
    expect(meshBounds(m)).toEqual({ min: [0, 0, 0], max: [1, 1, 2] });
  });

  it('places a window grid on a wall, skipping excluded cells', () => {
    const wall = boxWalls(0, 0, 0, 2, 1, 1)[0];
    const m = new MeshBuilder({ ao: null })
      .windowGrid(wall, { cols: 4, rows: 2, glass: WHITE, frame: [0, 0, 0], include: (c, r) => !(c === 0 && r === 0) })
      .build();
    expect(triangleCount(m)).toBe(7 * 2 * 2);
    for (const n of normalsOf(m)) expect(n[2]).toBeCloseTo(-1, 6);
    const { min, max } = meshBounds(m);
    expect(min[2]).toBeLessThan(0);
    expect(max[2]).toBeLessThan(0);
    expect(min[0]).toBeGreaterThan(0);
    expect(max[0]).toBeLessThan(2);
  });
});

describe('MeshBuilder transforms', () => {
  it('rotates by quarter turns like Babylon rotation.y (+Z turns to +X)', () => {
    const b = new MeshBuilder({ ao: null });
    b.rotateY(1).box(0, 0, 0, 1, 1, 2, WHITE);
    const { min, max } = meshBounds(b.build());
    expect(min.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, -1]);
    expect(max.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([2, 1, 0]);
  });

  it('composes translate, rotate and scale and restores them with group()', () => {
    const b = new MeshBuilder({ ao: null });
    b.group(() => {
      b.translate(10, 0, 0).rotateY(2).scale(2, 1, 1);
      b.box(0, 0, 0, 1, 1, 1, WHITE);
    });
    b.box(0, 0, 0, 1, 1, 1, WHITE);
    const m = b.build();
    expectConsistent(m);
    const { min, max } = meshBounds(m);
    expect(min.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, -1]);
    expect(max.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([10, 1, 1]);
    expect(() => b.pop()).toThrow();
  });

  it('keeps faces outward under a mirroring scale', () => {
    const m = new MeshBuilder({ ao: null }).scale(-1, 1, 1).box(0, 0, 0, 1, 1, 1, WHITE).cone(2, 2, 0.5, 0, 1, 5, WHITE).build();
    expectConsistent(m);
  });

  it('merges meshes with transformed positions and normals', () => {
    const part = new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 1, 1, WHITE).build();
    const b = new MeshBuilder({ ao: null });
    b.translate(5, 0, 0).rotateY(1).merge(part);
    b.push().scale(-2, 1, 1).merge(part).pop();
    const m = b.build();
    expect(triangleCount(m)).toBe(20);
    expectConsistent(m);
    expect(mergeMeshData([part, part]).indices.length).toBe(part.indices.length * 2);
    expect(mergeMeshData([part, part]).indices[part.indices.length]).toBe(part.positions.length / 3);
  });
});

describe('baked ambient occlusion', () => {
  it('darkens the bottom of walls and splits tall walls at the AO height', () => {
    const m = new MeshBuilder().box(0, 0, 0, 1, 2, 1, WHITE).build();
    // 4 walls x 2 quads + the top.
    expect(triangleCount(m)).toBe(18);
    for (let v = 0; v < m.positions.length / 3; v++) {
      const y = m.positions[v * 3 + 1]!;
      const ny = m.normals[v * 3 + 1]!;
      const r = m.colors[v * 4]!;
      if (Math.abs(ny) > 0.5) expect(r).toBe(1);
      else if (y === 0) expect(r).toBeCloseTo(1 - DEFAULT_AO.strength, 5);
      else expect(r).toBe(1);
      expect(m.colors[v * 4 + 3]).toBe(1);
    }
  });

  it('can be switched off', () => {
    const m = new MeshBuilder({ ao: null }).box(0, 0, 0, 1, 2, 1, [0.5, 0.5, 0.5]).build();
    expect(triangleCount(m)).toBe(10);
    expect(new Set(m.colors)).toEqual(new Set([0.5, 1]));
  });
});

describe('wall helpers', () => {
  it('describes box walls going round the box', () => {
    const walls = boxWalls(0, 0, 0, 2, 1, 3);
    expect(walls.map(wallNormal).map((n) => n.map((c) => Math.round(c) + 0))).toEqual([
      [0, 0, -1],
      [1, 0, 0],
      [0, 0, 1],
      [-1, 0, 0],
    ]);
    expect(walls.map(wallSize)).toEqual([[2, 1], [3, 1], [2, 1], [3, 1]]);
  });

  it('cuts a sub-rectangle and pushes it out', () => {
    const s = subWall(boxWalls(0, 0, 0, 2, 1, 3)[1], 1, 0.25, 2, 0.75, 0.1);
    expect(s.o).toEqual([2.1, 0.25, 1]);
    expect(s.u).toEqual([0, 0, 1]);
    expect(s.v).toEqual([0, 0.5, 0]);
  });
});
