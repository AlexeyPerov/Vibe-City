// Tile-local drawing helpers for road pieces: flat shapes, short vertical faces and quarter turns
// about the tile centre, in coordinates (u, v) = (x, z) inside the tile [0, 1]². Thin wrapper over
// MeshBuilder (D-25 winding), so callers never think about face orientation.

import { MeshBuilder, type Rgb, type Vec3 } from '../../procgen/mesh-data.ts';

/** A point in the tile: u along +X (east), v along +Z (south). */
export type TilePoint = readonly [number, number];

export class TileWriter {
  readonly b: MeshBuilder;

  constructor(b: MeshBuilder = new MeshBuilder({ ao: null })) {
    this.b = b;
  }

  /**
   * Runs `fn` turned by `quarterTurns` about the tile centre, in the sense of `MeshBuilder.rotateY`:
   * what `fn` draws at the north edge lands at the west edge for 1, south for 2, east for 3.
   */
  turned(quarterTurns: number, fn: () => void): this {
    this.b.group(() => {
      this.b.translate(0.5, 0, 0.5).rotateY(quarterTurns).translate(-0.5, 0, -0.5);
      fn();
    });
    return this;
  }

  /** Upward rectangle [u0, u1] × [v0, v1] at height y; empty ranges draw nothing. */
  flat(u0: number, v0: number, u1: number, v1: number, y: number, color: Rgb): this {
    if (u1 - u0 <= 0 || v1 - v0 <= 0) return this;
    this.b.rect({ o: [u0, y, v0], u: [u1 - u0, 0, 0], v: [0, 0, v1 - v0] }, color);
    return this;
  }

  /** Upward convex polygon at height y; the points may go either way round. */
  poly(points: readonly TilePoint[], y: number, color: Rgb): this {
    if (points.length < 3) return this;
    // Positive shoelace area in (x, z) is the winding that faces up (the order `flat` uses).
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const [x0, z0] = points[i]!;
      const [x1, z1] = points[(i + 1) % points.length]!;
      area += x0 * z1 - x1 * z0;
    }
    const ordered = area >= 0 ? points : [...points].reverse();
    this.b.polygon(ordered.map(([u, v]): Vec3 => [u, y, v]), color);
    return this;
  }

  /** Vertical face over the segment p → q from y0 to y1, facing the side `outward` points to. */
  wall(p: TilePoint, q: TilePoint, y0: number, y1: number, color: Rgb, outward: TilePoint): this {
    const du = q[0] - p[0];
    const dv = q[1] - p[1];
    // MeshBuilder: a rect with edge u = (du, 0, dv) and v = up faces (dv, 0, −du).
    const [a, b] = dv * outward[0] - du * outward[1] >= 0 ? [p, q] : [q, p];
    this.b.rect({ o: [a[0], y0, a[1]], u: [b[0] - a[0], 0, b[1] - a[1]], v: [0, y1 - y0, 0] }, color);
    return this;
  }

  /**
   * Upward ring sector around (cu, cv) between radii r0 < r1, from angle a0 to a1 (radians), in
   * `steps` facets. Angle 0 points to −u, π/2 to −v (the convention of `arcPoint`).
   */
  ring(cu: number, cv: number, r0: number, r1: number, a0: number, a1: number, steps: number, y: number, color: Rgb): this {
    for (let i = 0; i < steps; i++) {
      const s = a0 + ((a1 - a0) * i) / steps;
      const e = a0 + ((a1 - a0) * (i + 1)) / steps;
      this.poly([arcPoint(cu, cv, r0, s), arcPoint(cu, cv, r0, e), arcPoint(cu, cv, r1, e), arcPoint(cu, cv, r1, s)], y, color);
    }
    return this;
  }
}

/** Point at `radius` from (cu, cv); angle 0 points to −u, π/2 to −v. */
export function arcPoint(cu: number, cv: number, radius: number, angle: number): TilePoint {
  return [cu - radius * Math.cos(angle), cv - radius * Math.sin(angle)];
}
