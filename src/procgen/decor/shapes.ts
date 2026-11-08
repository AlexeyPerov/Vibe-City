// Organic low-poly shapes for decor templates: lumpy faceted blobs (icosahedra), cone tiers and
// leaning stems. Faces get a slight per-face shade, so a single green reads as foliage.
//
// Every face is emitted through `face()`, which orders the corners so the normal points away from
// a reference point: no winding bookkeeping in the shape code (MeshBuilder winding, D-25).

import { nextFloat, type RngState } from '../../core/rng.ts';
import type { MeshBuilder, Rgb, Vec3 } from '../mesh-data.ts';
import { shade } from '../palette.ts';

const UP_RING = 1 / Math.sqrt(5);
const RING_R = 2 / Math.sqrt(5);

/** Unit icosahedron standing on a vertex: apex, upper ring, lower ring (offset by 36°), bottom. */
const ICO_VERTS: readonly Vec3[] = [
  [0, 1, 0],
  ...Array.from({ length: 5 }, (_, k): Vec3 => [RING_R * Math.cos((k * 2 * Math.PI) / 5), UP_RING, RING_R * Math.sin((k * 2 * Math.PI) / 5)]),
  ...Array.from({ length: 5 }, (_, k): Vec3 => [RING_R * Math.cos(((k + 0.5) * 2 * Math.PI) / 5), -UP_RING, RING_R * Math.sin(((k + 0.5) * 2 * Math.PI) / 5)]),
  [0, -1, 0],
];

const ICO_FACES: readonly (readonly [number, number, number])[] = Array.from({ length: 5 }, (_, k) => {
  const u0 = 1 + k;
  const u1 = 1 + ((k + 1) % 5);
  const l0 = 6 + k;
  const l1 = 6 + ((k + 1) % 5);
  return [
    [0, u0, u1],
    [u0, l0, u1],
    [u1, l0, l1],
    [11, l1, l0],
  ] as const;
}).flat();

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Random number in [min, max) from a template RNG. */
export function between(rng: RngState, min: number, max: number): number {
  return min + (max - min) * nextFloat(rng);
}

/** `color` with a small random brightness change. */
export function jitterShade(rng: RngState, color: Rgb, amount: number): Rgb {
  return shade(color, 1 + (nextFloat(rng) * 2 - 1) * amount);
}

/**
 * Triangle whose front side faces away from `inside` (a point behind the face). The builder's
 * winding is cross(c - a, b - a) = front normal, so the corners are swapped when needed.
 */
export function face(b: MeshBuilder, p: Vec3, q: Vec3, r: Vec3, inside: Vec3, color: Rgb): void {
  const n = cross(sub(r, p), sub(q, p));
  const centre: Vec3 = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3];
  if (dot(n, sub(centre, inside)) >= 0) b.tri(p, q, r, color);
  else b.tri(p, r, q, color);
}

export interface BlobOptions {
  /** Horizontal radius. */
  r: number;
  /** Vertical radius (defaults to `r`). */
  ry?: number;
  /** Rotation about Y, radians: blobs of one template should not line up their facets. */
  yaw?: number;
  /** Radial noise per vertex as a share of the radius (0 gives a clean icosahedron). */
  lumpy?: number;
  /** Lower faces are darker by up to this share (cheap self-shadowing of a crown). */
  underside?: number;
  /** Per-face brightness jitter. */
  speckle?: number;
}

/** Faceted ellipsoid (20 triangles) centred at `at`. Draws from `rng` in a fixed order. */
export function blob(b: MeshBuilder, rng: RngState, at: Vec3, color: Rgb, o: BlobOptions): void {
  const ry = o.ry ?? o.r;
  const yaw = o.yaw ?? 0;
  const lumpy = o.lumpy ?? 0.1;
  const under = o.underside ?? 0.12;
  const speckle = o.speckle ?? 0.05;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const verts = ICO_VERTS.map(([x, y, z]): Vec3 => {
    const k = 1 + (nextFloat(rng) * 2 - 1) * lumpy;
    const rx = x * k;
    const rz = z * k;
    return [at[0] + (rx * c + rz * s) * o.r, at[1] + y * k * ry, at[2] + (-rx * s + rz * c) * o.r];
  });
  for (const [i, j, k] of ICO_FACES) {
    const ly = (ICO_VERTS[i]![1] + ICO_VERTS[j]![1] + ICO_VERTS[k]![1]) / 3;
    const tone = shade(color, 1 - under * (1 - (ly + 1) / 2));
    face(b, verts[i]!, verts[j]!, verts[k]!, at, jitterShade(rng, tone, speckle));
  }
}

export interface TierOptions {
  /** Rotation of the first rim vertex, radians. */
  yaw?: number;
  /** Rim vertices sag below `y0` by up to this much, so the tier edge looks ragged. */
  droop?: number;
  /** Colour of the flat underside (it shows between tiers); defaults to a darker `color`. */
  under?: Rgb;
  speckle?: number;
}

/** Cone tier of a conifer: ragged rim at `y0`, apex at `y1`, closed underneath (2·n triangles). */
export function coneTier(
  b: MeshBuilder, rng: RngState, cx: number, cz: number, r: number, y0: number, y1: number,
  segments: number, color: Rgb, o: TierOptions = {},
): void {
  const yaw = o.yaw ?? 0;
  const droop = o.droop ?? 0;
  const speckle = o.speckle ?? 0.05;
  const rim = Array.from({ length: segments }, (_, i): Vec3 => {
    const a = yaw + (i / segments) * Math.PI * 2;
    const k = 1 + (nextFloat(rng) * 2 - 1) * 0.08;
    return [cx + Math.cos(a) * r * k, y0 - nextFloat(rng) * droop, cz + Math.sin(a) * r * k];
  });
  const apex: Vec3 = [cx, y1, cz];
  const inside: Vec3 = [cx, y0 + (y1 - y0) * 0.25, cz];
  const hub: Vec3 = [cx, y0 + (y1 - y0) * 0.12, cz];
  const under = o.under ?? shade(color, 0.72);
  for (let i = 0; i < segments; i++) {
    const p = rim[i]!;
    const q = rim[(i + 1) % segments]!;
    face(b, p, q, apex, inside, jitterShade(rng, color, speckle));
    // Underside: a shallow cone up to the hub, so the rim can sag without breaking the faces.
    face(b, p, q, hub, [cx, y1 + 1, cz], under);
  }
}

/** Thin leaning stem with a square section from the ground point `foot` to `top` (no caps). */
export function stem(b: MeshBuilder, foot: Vec3, top: Vec3, half: number, color: Rgb): void {
  const corners = (p: Vec3, h: number): Vec3[] => [
    [p[0] - h, p[1], p[2] - h],
    [p[0] + h, p[1], p[2] - h],
    [p[0] + h, p[1], p[2] + h],
    [p[0] - h, p[1], p[2] + h],
  ];
  b.hexahedron([...corners(foot, half), ...corners(top, half)], color, null);
}
