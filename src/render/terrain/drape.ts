// Laying flat geometry onto the terrain (P5-01): road pieces, lots, landfills and helpers are drawn as if the ground
// were the plane y = 0; here every vertex is lifted by the ground height under it. A tile of the terrain is a fan of
// four planar facets (height-sampler.ts), so a triangle that crosses a crease between two facets is first cut along
// it: every piece then lies over one facet and sits on the ground exactly, and a layer lifted over another (paint over
// asphalt, a sidewalk over the road) stays over it however the tile is twisted. Level tiles (every flat map) skip all
// of this: a constant lift, normals untouched.

import type { MeshData } from '../../procgen/mesh-data.ts';
import type { TerrainSampler } from './height-sampler.ts';

/** Growable vertex and index arrays: geometry appended piece by piece, one `build()` at the end. */
export class MeshAccumulator {
  positions = new Float32Array(3 * 1024);
  normals = new Float32Array(3 * 1024);
  colors = new Float32Array(4 * 1024);
  indices = new Uint32Array(3 * 1024);
  vertexCount = 0;
  indexCount = 0;

  /** Appends a vertex and returns its index. */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, r: number, g: number, b: number, a = 1): number {
    if (this.vertexCount * 3 + 3 > this.positions.length) this.#growVertices();
    const v = this.vertexCount++;
    const p = v * 3;
    this.positions[p] = x;
    this.positions[p + 1] = y;
    this.positions[p + 2] = z;
    this.normals[p] = nx;
    this.normals[p + 1] = ny;
    this.normals[p + 2] = nz;
    const c = v * 4;
    this.colors[c] = r;
    this.colors[c + 1] = g;
    this.colors[c + 2] = b;
    this.colors[c + 3] = a;
    return v;
  }

  tri(a: number, b: number, c: number): void {
    if (this.indexCount + 3 > this.indices.length) {
      const grown = new Uint32Array(this.indices.length * 2);
      grown.set(this.indices);
      this.indices = grown;
    }
    this.indices[this.indexCount++] = a;
    this.indices[this.indexCount++] = b;
    this.indices[this.indexCount++] = c;
  }

  /** Appends a mesh as it is, shifted by (dx, dy, dz). */
  append(mesh: MeshData, dx = 0, dy = 0, dz = 0): void {
    const n = mesh.positions.length / 3;
    const base = this.vertexCount;
    while ((base + n) * 3 > this.positions.length) this.#growVertices();
    const p = mesh.positions;
    for (let k = 0; k < n * 3; k += 3) {
      this.positions[base * 3 + k] = p[k]! + dx;
      this.positions[base * 3 + k + 1] = p[k + 1]! + dy;
      this.positions[base * 3 + k + 2] = p[k + 2]! + dz;
    }
    this.normals.set(mesh.normals, base * 3);
    this.colors.set(mesh.colors, base * 4);
    this.vertexCount += n;
    for (let k = 0; k < mesh.indices.length; k += 3) this.tri(mesh.indices[k]! + base, mesh.indices[k + 1]! + base, mesh.indices[k + 2]! + base);
  }

  build(): MeshData {
    return {
      positions: this.positions.slice(0, this.vertexCount * 3),
      normals: this.normals.slice(0, this.vertexCount * 3),
      colors: this.colors.slice(0, this.vertexCount * 4),
      indices: this.indices.slice(0, this.indexCount),
    };
  }

  #growVertices(): void {
    const grow = <T extends Float32Array>(a: T, size: number): T => {
      const out = new Float32Array(size) as T;
      out.set(a);
      return out;
    };
    const cap = (this.positions.length / 3) * 2;
    this.positions = grow(this.positions, cap * 3);
    this.normals = grow(this.normals, cap * 3);
    this.colors = grow(this.colors, cap * 4);
  }
}

export interface DrapeOptions {
  /** Extra height at a world point (a road ramp up to a bridge), added to the ground; linear over the tile. */
  extra?: ((x: number, z: number) => number) | null;
  /**
   * Faces whose normal points up more than this (its y) take the terrain's normal, so slopes are shaded by the sun;
   * the rest (curbs, walls) keep theirs. Default 0.7.
   */
  upNormal?: number;
}

/** A clip vertex: world x, local y, world z, colour. */
type ClipVertex = [number, number, number, number, number, number, number];

const normal: [number, number, number] = [0, 1, 0];

/**
 * Appends `mesh` (tile-local x, z in [0, 1]², y over the ground) moved to tile (tx, tz) and laid on the terrain there.
 * Triangles that cross a crease of the tile's facets are cut along it.
 */
export function drapeTile(out: MeshAccumulator, mesh: MeshData, tx: number, tz: number, terrain: TerrainSampler, options: DrapeOptions = {}): void {
  drapeMesh(out, mesh, tx, tz, tx, tz, terrain, options);
}

/**
 * Appends `mesh`, its vertices shifted by (ox, oz), laid on tile (tx, tz) of the terrain: every vertex must lie over
 * that tile (it is cut by that tile's creases only).
 */
export function drapeMesh(
  out: MeshAccumulator,
  mesh: MeshData,
  ox: number,
  oz: number,
  tx: number,
  tz: number,
  terrain: TerrainSampler,
  options: DrapeOptions = {},
): void {
  const extra = options.extra ?? null;
  if (!extra && terrain.isLevel(tx, tz)) {
    out.append(mesh, ox, terrain.centre(tx, tz), oz);
    return;
  }
  const up = options.upNormal ?? 0.7;
  const planar = terrain.planar[tz * terrain.width + tx] === 1;
  const p = mesh.positions;
  const n = mesh.normals;
  const c = mesh.colors;
  const idx = mesh.indices;
  const vertexOf = (k: number): ClipVertex => [p[k * 3]! + ox, p[k * 3 + 1]!, p[k * 3 + 2]! + oz, c[k * 4]!, c[k * 4 + 1]!, c[k * 4 + 2]!, c[k * 4 + 3]!];
  const emit = (poly: readonly ClipVertex[], nx: number, ny: number, nz: number): void => {
    const ground = ny > up;
    const base = out.vertexCount;
    for (const [x, y, z, r, g, b, a] of poly) {
      const h = terrain.groundY(x, z) + (extra ? extra(x, z) : 0);
      if (ground) {
        terrain.normalAt(x, z, normal);
        out.vertex(x, y + h, z, normal[0], normal[1], normal[2], r, g, b, a);
      } else {
        out.vertex(x, y + h, z, nx, ny, nz, r, g, b, a);
      }
    }
    for (let k = 1; k + 1 < poly.length; k++) out.tri(base, base + k, base + k + 1);
  };
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t]!;
    const i1 = idx[t + 1]!;
    const i2 = idx[t + 2]!;
    // Flat-shaded input: the face normal is that of its first vertex.
    const nx = n[i0 * 3]!;
    const ny = n[i0 * 3 + 1]!;
    const nz = n[i0 * 3 + 2]!;
    const tri: ClipVertex[] = [vertexOf(i0), vertexOf(i1), vertexOf(i2)];
    if (planar) {
      emit(tri, nx, ny, nz);
      continue;
    }
    // Which side of the two diagonals (u = v, u + v = 1) each corner lies on.
    let dPos = false;
    let dNeg = false;
    let ePos = false;
    let eNeg = false;
    for (const v of tri) {
      const u = v[0] - tx;
      const w = v[2] - tz;
      const d = u - w;
      const e = u + w - 1;
      if (d > 1e-9) dPos = true;
      else if (d < -1e-9) dNeg = true;
      if (e > 1e-9) ePos = true;
      else if (e < -1e-9) eNeg = true;
    }
    if (!(dPos && dNeg) && !(ePos && eNeg)) {
      emit(tri, nx, ny, nz);
      continue;
    }
    for (const [sd, se] of [[1, -1], [1, 1], [-1, 1], [-1, -1]] as const) {
      let poly = clip(tri, (v) => sd * (v[0] - tx - (v[2] - tz)));
      if (poly.length < 3) continue;
      poly = clip(poly, (v) => se * (v[0] - tx + (v[2] - tz) - 1));
      if (poly.length >= 3) emit(poly, nx, ny, nz);
    }
  }
}

/** Sutherland–Hodgman: the part of a convex polygon where `side(v) ≥ 0`. */
function clip(poly: readonly ClipVertex[], side: (v: ClipVertex) => number): ClipVertex[] {
  const out: ClipVertex[] = [];
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k]!;
    const b = poly[(k + 1) % poly.length]!;
    const sa = side(a);
    const sb = side(b);
    if (sa >= 0) out.push(a);
    if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) {
      const t = sa / (sa - sb);
      out.push(a.map((x, i) => x + (b[i]! - x) * t) as ClipVertex);
    }
  }
  // Drop pieces of zero area left on a crease.
  return out.length >= 3 && area2(out) > 1e-12 ? out : out.length >= 3 && isVertical(out) ? out : [];
}

/** Twice the area of the polygon's footprint in XZ. */
function area2(poly: readonly ClipVertex[]): number {
  let a = 0;
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k]!;
    const q = poly[(k + 1) % poly.length]!;
    a += p[0] * q[2] - q[0] * p[2];
  }
  return Math.abs(a);
}

/** A wall piece: no footprint, but a height. */
function isVertical(poly: readonly ClipVertex[]): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of poly) {
    lo = Math.min(lo, v[1]);
    hi = Math.max(hi, v[1]);
  }
  return hi - lo > 1e-9;
}

/** Appends `mesh` shifted by (dx, dz), every vertex lifted by `heightAt(x, z)`; normals untouched (decks, poles). */
export function liftMesh(out: MeshAccumulator, mesh: MeshData, dx: number, dz: number, heightAt: (x: number, z: number) => number): void {
  const n = mesh.positions.length / 3;
  const base = out.vertexCount;
  const p = mesh.positions;
  const nr = mesh.normals;
  const c = mesh.colors;
  for (let k = 0; k < n; k++) {
    const x = p[k * 3]! + dx;
    const z = p[k * 3 + 2]! + dz;
    out.vertex(x, p[k * 3 + 1]! + heightAt(x, z), z, nr[k * 3]!, nr[k * 3 + 1]!, nr[k * 3 + 2]!, c[k * 4]!, c[k * 4 + 1]!, c[k * 4 + 2]!, c[k * 4 + 3]!);
  }
  for (let k = 0; k < mesh.indices.length; k += 3) out.tri(mesh.indices[k]! + base, mesh.indices[k + 1]! + base, mesh.indices[k + 2]! + base);
}
