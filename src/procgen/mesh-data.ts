// Engine-agnostic mesh data and a small builder for flat-shaded low-poly geometry (D-18).
//
// Conventions:
// - Y is up; a building occupies [0, w] x [0, h] in XZ, one tile = one world unit.
// - Winding matches Babylon.js (left-handed): the front-face normal of a triangle (a, b, c)
//   is cross(c - a, b - a). For a quad built from a corner `o` and edges `u`, `v`
//   ("right" and "up" as seen from the front) that is cross(v, u).
// - Every face gets its own vertices, so normals are flat (flat shading is part of the style).

/** Three numbers: a point, a direction or an RGB colour, depending on context. */
export type Vec3 = readonly [number, number, number];
/** Linear RGB components in [0, 1]. */
export type Rgb = readonly [number, number, number];

export interface MeshData {
  /** xyz per vertex. */
  positions: Float32Array;
  /** Unit flat normals, xyz per vertex. */
  normals: Float32Array;
  /** RGBA per vertex, every component in [0, 1] (alpha is always 1). */
  colors: Float32Array;
  /** Triangle list, 3 indices per triangle. */
  indices: Uint32Array;
}

/** A planar rectangle: corner `o` (bottom-left seen from the front), edge `u` (right), edge `v` (up). */
export interface Wall {
  readonly o: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
}

/**
 * Baked ambient occlusion: vertical faces get darker towards y = 0, reaching full brightness at
 * `height`. Faces that straddle `height` are split there so the gradient stays short on tall walls.
 */
export interface AoOptions {
  height: number;
  strength: number;
}

export const DEFAULT_AO: AoOptions = { height: 0.28, strength: 0.32 };

export interface BoxOptions {
  /** Colour of the top face; `null` omits it. Defaults to the side colour. */
  top?: Rgb | null;
  /** Emit the bottom face (off by default: buildings never show it). */
  bottom?: boolean;
}

export interface CylinderOptions {
  /** Radius at the top; defaults to the bottom radius (a frustum otherwise). */
  topRadius?: number;
  /** Cap colour; `null` omits the top cap. Defaults to the side colour. */
  top?: Rgb | null;
  /** Rotation of the first segment, radians. */
  startAngle?: number;
}

export interface WindowGridOptions {
  cols: number;
  rows: number;
  /** Margins in world units along the wall. */
  marginX?: number;
  marginBottom?: number;
  marginTop?: number;
  /** Window size as a fraction of its grid cell. */
  fillX?: number;
  fillY?: number;
  glass: Rgb | ((col: number, row: number) => Rgb);
  /** Frame colour; omitted means frameless glass. */
  frame?: Rgb;
  frameWidth?: number;
  /** Return false to leave a cell blank (doors, shopfronts). */
  include?: (col: number, row: number) => boolean;
}

// Affine transform: x' = L * x + t, with L stored row-major in m[0..8] and t in m[9..11].
type Affine = number[];

const IDENTITY: Affine = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const WINDOW_FRAME_OFFSET = 0.004;
const WINDOW_GLASS_OFFSET = 0.008;
const EPS = 1e-6;

function compose(a: Affine, b: Affine): Affine {
  // (a ∘ b)(x) = a(b(x))
  const r: Affine = new Array<number>(12).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
    }
    r[9 + i] = a[i * 3]! * b[9]! + a[i * 3 + 1]! * b[10]! + a[i * 3 + 2]! * b[11]! + a[9 + i]!;
  }
  return r;
}

function det3(m: Affine): number {
  return (
    m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) -
    m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) +
    m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!)
  );
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 0 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 1, 0];
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Unit outward normal of a wall (cross(v, u)). */
export function wallNormal(wall: Wall): Vec3 {
  return normalize(cross(wall.v, wall.u));
}

/** Width (|u|) and height (|v|) of a wall. */
export function wallSize(wall: Wall): [number, number] {
  return [Math.hypot(...wall.u), Math.hypot(...wall.v)];
}

/**
 * Sub-rectangle of `wall` spanning [x0, x1] along `u` and [y0, y1] along `v` (world units),
 * pushed `out` units along the outward normal.
 */
export function subWall(wall: Wall, x0: number, y0: number, x1: number, y1: number, out = 0): Wall {
  const [w, h] = wallSize(wall);
  const n = wallNormal(wall);
  const ux: Vec3 = [wall.u[0] / w, wall.u[1] / w, wall.u[2] / w];
  const vy: Vec3 = [wall.v[0] / h, wall.v[1] / h, wall.v[2] / h];
  const o: Vec3 = [
    wall.o[0] + ux[0] * x0 + vy[0] * y0 + n[0] * out,
    wall.o[1] + ux[1] * x0 + vy[1] * y0 + n[1] * out,
    wall.o[2] + ux[2] * x0 + vy[2] * y0 + n[2] * out,
  ];
  return {
    o,
    u: [ux[0] * (x1 - x0), ux[1] * (x1 - x0), ux[2] * (x1 - x0)],
    v: [vy[0] * (y1 - y0), vy[1] * (y1 - y0), vy[2] * (y1 - y0)],
  };
}

/** The four side walls of an axis-aligned box: front (-Z), right (+X), back (+Z), left (-X). */
export function boxWalls(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): [Wall, Wall, Wall, Wall] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  return [
    { o: [x0, y0, z0], u: [dx, 0, 0], v: [0, dy, 0] },
    { o: [x1, y0, z0], u: [0, 0, dz], v: [0, dy, 0] },
    { o: [x1, y0, z1], u: [-dx, 0, 0], v: [0, dy, 0] },
    { o: [x0, y0, z1], u: [0, 0, -dz], v: [0, dy, 0] },
  ];
}

export function triangleCount(mesh: MeshData): number {
  return mesh.indices.length / 3;
}

/** Axis-aligned bounds of all vertices; zero box for an empty mesh. */
export function meshBounds(mesh: MeshData): { min: Vec3; max: Vec3 } {
  const p = mesh.positions;
  if (p.length === 0) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

/** Concatenates meshes without transforming them. */
export function mergeMeshData(meshes: readonly MeshData[]): MeshData {
  const b = new MeshBuilder({ ao: null });
  for (const m of meshes) b.merge(m);
  return b.build();
}

/** Accumulates flat-shaded geometry under a transform stack and produces `MeshData`. */
export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];
  private readonly stack: Affine[] = [];
  private readonly ao: AoOptions | null;
  private current: Affine = IDENTITY;

  constructor(options: { ao?: AoOptions | null } = {}) {
    this.ao = options.ao === undefined ? DEFAULT_AO : options.ao;
  }

  get triangles(): number {
    return this.indices.length / 3;
  }

  // --- transform stack ----------------------------------------------------------------------

  push(): this {
    this.stack.push(this.current);
    return this;
  }

  pop(): this {
    const top = this.stack.pop();
    if (!top) throw new Error('MeshBuilder.pop: transform stack is empty');
    this.current = top;
    return this;
  }

  /** Runs `fn` with the current transform saved and restored around it. */
  group(fn: () => void): this {
    this.push();
    try {
      fn();
    } finally {
      this.pop();
    }
    return this;
  }

  translate(x: number, y: number, z: number): this {
    this.current = compose(this.current, [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z]);
    return this;
  }

  /** Rotation about Y by 90°·k, same sense as Babylon's `rotation.y = k·π/2` (+Z turns to +X). */
  rotateY(quarterTurns: number): this {
    const k = ((Math.round(quarterTurns) % 4) + 4) % 4;
    const c = [1, 0, -1, 0][k]!;
    const s = [0, 1, 0, -1][k]!;
    this.current = compose(this.current, [c, 0, s, 0, 1, 0, -s, 0, c, 0, 0, 0]);
    return this;
  }

  scale(sx: number, sy = sx, sz = sx): this {
    this.current = compose(this.current, [sx, 0, 0, 0, sy, 0, 0, 0, sz, 0, 0, 0]);
    return this;
  }

  // --- raw faces ----------------------------------------------------------------------------

  /** Convex planar polygon; points go counter-clockwise seen from the front (see file header). */
  polygon(points: readonly Vec3[], color: Rgb): this {
    if (points.length < 3) return this;
    const pts = points.map((p) => this.apply(p));
    if (det3(this.current) < 0) pts.reverse();
    this.emit(pts, color);
    return this;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, color: Rgb): this {
    return this.polygon([a, b, c], color);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb): this {
    return this.polygon([a, b, c, d], color);
  }

  rect(wall: Wall, color: Rgb): this {
    const { o, u, v } = wall;
    const ou: Vec3 = [o[0] + u[0], o[1] + u[1], o[2] + u[2]];
    return this.quad(o, ou, [ou[0] + v[0], ou[1] + v[1], ou[2] + v[2]], [o[0] + v[0], o[1] + v[1], o[2] + v[2]], color);
  }

  // --- solids -------------------------------------------------------------------------------

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: Rgb, options: BoxOptions = {}): this {
    for (const wall of boxWalls(x0, y0, z0, x1, y1, z1)) this.rect(wall, color);
    const top = options.top === undefined ? color : options.top;
    if (top) this.rect({ o: [x0, y1, z0], u: [x1 - x0, 0, 0], v: [0, 0, z1 - z0] }, top);
    if (options.bottom) this.rect({ o: [x0, y0, z1], u: [x1 - x0, 0, 0], v: [0, 0, z0 - z1] }, color);
    return this;
  }

  /**
   * Six-sided solid from 8 corners: bottom ring then top ring, each going
   * (x0,z0) → (x1,z0) → (x1,z1) → (x0,z1) in the shape's own frame. Faces must be planar.
   */
  hexahedron(corners: readonly Vec3[], color: Rgb, top: Rgb | null = color): this {
    const [b0, b1, b2, b3, t0, t1, t2, t3] = corners as [Vec3, Vec3, Vec3, Vec3, Vec3, Vec3, Vec3, Vec3];
    this.quad(b0, b1, t1, t0, color);
    this.quad(b1, b2, t2, t1, color);
    this.quad(b2, b3, t3, t2, color);
    this.quad(b3, b0, t0, t3, color);
    if (top) this.quad(t0, t1, t2, t3, top);
    return this;
  }

  /** Gable roof (triangular prism) over [x0, x1] x [z0, z1], ridge along `axis`. */
  prism(
    x0: number, z0: number, x1: number, z1: number, y0: number, height: number,
    color: Rgb, axis: 'x' | 'z' = 'x', gable: Rgb = color,
  ): this {
    if (axis === 'z') return this.rotated(x0, z0, x1, z1, (hx, hz) => this.prism(-hx, -hz, hx, hz, y0, height, color, 'x', gable));
    const zm = (z0 + z1) / 2;
    const yt = y0 + height;
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, yt, zm], [x0, yt, zm], color);
    this.quad([x1, y0, z1], [x0, y0, z1], [x0, yt, zm], [x1, yt, zm], color);
    this.tri([x0, y0, z1], [x0, y0, z0], [x0, yt, zm], gable);
    this.tri([x1, y0, z0], [x1, y0, z1], [x1, yt, zm], gable);
    return this;
  }

  /** Hip roof; the ridge runs along the longer side, a square base gives a pyramid. */
  hipRoof(x0: number, z0: number, x1: number, z1: number, y0: number, height: number, color: Rgb): this {
    const dx = x1 - x0;
    const dz = z1 - z0;
    if (Math.abs(dx - dz) < EPS) return this.pyramid(x0, z0, x1, z1, y0, height, color);
    if (dz > dx) return this.rotated(x0, z0, x1, z1, (hx, hz) => this.hipRoof(-hx, -hz, hx, hz, y0, height, color));
    const zm = (z0 + z1) / 2;
    const yt = y0 + height;
    const r0 = x0 + dz / 2;
    const r1 = x1 - dz / 2;
    this.quad([x0, y0, z0], [x1, y0, z0], [r1, yt, zm], [r0, yt, zm], color);
    this.quad([x1, y0, z1], [x0, y0, z1], [r0, yt, zm], [r1, yt, zm], color);
    this.tri([x0, y0, z1], [x0, y0, z0], [r0, yt, zm], color);
    this.tri([x1, y0, z0], [x1, y0, z1], [r1, yt, zm], color);
    return this;
  }

  pyramid(x0: number, z0: number, x1: number, z1: number, y0: number, height: number, color: Rgb): this {
    const apex: Vec3 = [(x0 + x1) / 2, y0 + height, (z0 + z1) / 2];
    this.tri([x0, y0, z0], [x1, y0, z0], apex, color);
    this.tri([x1, y0, z0], [x1, y0, z1], apex, color);
    this.tri([x1, y0, z1], [x0, y0, z1], apex, color);
    this.tri([x0, y0, z1], [x0, y0, z0], apex, color);
    return this;
  }

  /** Low-poly cylinder or frustum standing on y0. */
  cylinder(
    cx: number, cz: number, radius: number, y0: number, y1: number,
    segments: number, color: Rgb, options: CylinderOptions = {},
  ): this {
    const r1 = options.topRadius ?? radius;
    const ring = this.ring(segments, options.startAngle ?? 0);
    for (let i = 0; i < segments; i++) {
      const [c0, s0] = ring[i]!;
      const [c1, s1] = ring[(i + 1) % segments]!;
      this.quad(
        [cx + c0 * radius, y0, cz + s0 * radius],
        [cx + c1 * radius, y0, cz + s1 * radius],
        [cx + c1 * r1, y1, cz + s1 * r1],
        [cx + c0 * r1, y1, cz + s0 * r1],
        color,
      );
    }
    const top = options.top === undefined ? color : options.top;
    if (top && r1 > EPS) this.polygon(ring.map(([c, s]) => [cx + c * r1, y1, cz + s * r1] as Vec3), top);
    return this;
  }

  cone(cx: number, cz: number, radius: number, y0: number, y1: number, segments: number, color: Rgb, startAngle = 0): this {
    const ring = this.ring(segments, startAngle);
    const apex: Vec3 = [cx, y1, cz];
    for (let i = 0; i < segments; i++) {
      const [c0, s0] = ring[i]!;
      const [c1, s1] = ring[(i + 1) % segments]!;
      this.tri([cx + c0 * radius, y0, cz + s0 * radius], [cx + c1 * radius, y0, cz + s1 * radius], apex, color);
    }
    return this;
  }

  /** Grid of windows on a wall: optional frame quad plus glass quad, slightly proud of the wall. */
  windowGrid(wall: Wall, options: WindowGridOptions): this {
    const [w, h] = wallSize(wall);
    const mx = options.marginX ?? 0;
    const mb = options.marginBottom ?? 0;
    const mt = options.marginTop ?? 0;
    const cellW = (w - 2 * mx) / options.cols;
    const cellH = (h - mb - mt) / options.rows;
    if (cellW <= 0 || cellH <= 0) return this;
    const winW = cellW * (options.fillX ?? 0.5);
    const winH = cellH * (options.fillY ?? 0.55);
    const fw = options.frame ? (options.frameWidth ?? 0.008) : 0;
    for (let row = 0; row < options.rows; row++) {
      for (let col = 0; col < options.cols; col++) {
        if (options.include && !options.include(col, row)) continue;
        const x = mx + cellW * col + (cellW - winW) / 2;
        const y = mb + cellH * row + (cellH - winH) / 2;
        if (options.frame) this.rect(subWall(wall, x - fw, y - fw, x + winW + fw, y + winH + fw, WINDOW_FRAME_OFFSET), options.frame);
        const glass = typeof options.glass === 'function' ? options.glass(col, row) : options.glass;
        this.rect(subWall(wall, x, y, x + winW, y + winH, WINDOW_GLASS_OFFSET), glass);
      }
    }
    return this;
  }

  /** Appends `mesh` under the current transform (colours are copied as is, no AO). */
  merge(mesh: MeshData): this {
    const base = this.positions.length / 3;
    const m = this.current;
    const det = det3(m);
    // Normals transform with the cofactor matrix (inverse-transpose up to a positive factor).
    const cof = [
      m[4]! * m[8]! - m[5]! * m[7]!, m[5]! * m[6]! - m[3]! * m[8]!, m[3]! * m[7]! - m[4]! * m[6]!,
      m[2]! * m[7]! - m[1]! * m[8]!, m[0]! * m[8]! - m[2]! * m[6]!, m[1]! * m[6]! - m[0]! * m[7]!,
      m[1]! * m[5]! - m[2]! * m[4]!, m[2]! * m[3]! - m[0]! * m[5]!, m[0]! * m[4]! - m[1]! * m[3]!,
    ].map((c) => c * Math.sign(det || 1));
    const { positions: p, normals: n, colors: c, indices } = mesh;
    for (let i = 0; i < p.length; i += 3) {
      const q = this.apply([p[i]!, p[i + 1]!, p[i + 2]!]);
      this.positions.push(q[0], q[1], q[2]);
      const nx = n[i]!;
      const ny = n[i + 1]!;
      const nz = n[i + 2]!;
      const t = normalize([
        cof[0]! * nx + cof[1]! * ny + cof[2]! * nz,
        cof[3]! * nx + cof[4]! * ny + cof[5]! * nz,
        cof[6]! * nx + cof[7]! * ny + cof[8]! * nz,
      ]);
      this.normals.push(t[0], t[1], t[2]);
    }
    for (let i = 0; i < c.length; i++) this.colors.push(c[i]!);
    for (let i = 0; i < indices.length; i += 3) {
      const a = base + indices[i]!;
      const b = base + indices[i + 1]!;
      const d = base + indices[i + 2]!;
      if (det < 0) this.indices.push(a, d, b);
      else this.indices.push(a, b, d);
    }
    return this;
  }

  build(): MeshData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      colors: new Float32Array(this.colors),
      indices: new Uint32Array(this.indices),
    };
  }

  // --- internals ----------------------------------------------------------------------------

  private apply(p: Vec3): Vec3 {
    const m = this.current;
    return [
      m[0]! * p[0] + m[1]! * p[1] + m[2]! * p[2] + m[9]!,
      m[3]! * p[0] + m[4]! * p[1] + m[5]! * p[2] + m[10]!,
      m[6]! * p[0] + m[7]! * p[1] + m[8]! * p[2] + m[11]!,
    ];
  }

  /** Builds the x-axis version of a shape centred on the rect, turned a quarter to run along z. */
  private rotated(x0: number, z0: number, x1: number, z1: number, fn: (hx: number, hz: number) => void): this {
    return this.group(() => {
      this.translate((x0 + x1) / 2, 0, (z0 + z1) / 2).rotateY(1);
      fn((z1 - z0) / 2, (x1 - x0) / 2);
    });
  }

  private ring(segments: number, start: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i < segments; i++) {
      const a = start + (i / segments) * Math.PI * 2;
      out.push([Math.cos(a), Math.sin(a)]);
    }
    return out;
  }

  /** Emits a polygon given in final coordinates, splitting tall vertical quads for AO. */
  private emit(pts: Vec3[], color: Rgb): void {
    // Newell's method gives the right-handed normal; ours is its opposite (see file header).
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const normal = normalize([-nx, -ny, -nz]);
    const ao = this.ao && Math.abs(normal[1]) < 0.5 ? this.ao : null;
    if (ao && pts.length === 4) {
      const [p0, p1, p2, p3] = pts as [Vec3, Vec3, Vec3, Vec3];
      const ya = p0[1];
      const yb = p3[1];
      const flat = Math.abs(p1[1] - ya) < EPS && Math.abs(p2[1] - yb) < EPS;
      const lo = Math.min(ya, yb);
      const hi = Math.max(ya, yb);
      if (flat && lo < ao.height - EPS && hi > ao.height + EPS) {
        const t = (ao.height - ya) / (yb - ya);
        const m0 = lerp3(p0, p3, t);
        const m1 = lerp3(p1, p2, t);
        this.emitFan([p0, p1, m1, m0], normal, color, ao);
        this.emitFan([m0, m1, p2, p3], normal, color, ao);
        return;
      }
    }
    this.emitFan(pts, normal, color, ao);
  }

  private emitFan(pts: readonly Vec3[], normal: Vec3, color: Rgb, ao: AoOptions | null): void {
    const base = this.positions.length / 3;
    for (const p of pts) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      const k = ao ? 1 - ao.strength * Math.max(0, 1 - Math.max(0, p[1]) / ao.height) : 1;
      this.colors.push(clamp01(color[0] * k), clamp01(color[1] * k), clamp01(color[2] * k), 1);
    }
    for (let i = 1; i < pts.length - 1; i++) this.indices.push(base, base + i, base + i + 1);
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
