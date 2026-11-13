// Park (1×1) and plaza (2×2) of proto-2 (art/parks-waste.png): lawn, paths, benches, flower beds and
// the map's own trees, bushes and street lamps; the plaza is paved with a fountain or a sculpture.
// They have no front of their own: the renderer still turns them to the road like any building.

import type { DecorId } from '../decor/templates.ts';
import type { Rgb, Vec3 } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { bench, decor, decorReach, flowerBed, hedge, mirrored, planter } from './civic-parts.ts';
import { lot, patch } from './parts.ts';

const EDGE = 0.056;
const PAVING_LIGHT = hex(0xd9d3c6);
const PAVING_DARK = hex(0xc4bdae);
const STONE = hex(0xcfc8b8);

/** A decor template kept inside the footprint (its crown radius away from the edges). */
function decorIn(ctx: Ctx, id: DecorId, x: number, z: number, scale: number, turns = 0): void {
  const r = decorReach(id, scale);
  const lo = EDGE + r;
  const hi = ctx.size - EDGE - r;
  decor(ctx, id, Math.min(hi, Math.max(lo, x)), Math.min(hi, Math.max(lo, z)), scale, turns);
}

/** A path of straight strips through `points` (on the lot), joints filled with squares. */
function pathStrip(ctx: Ctx, points: readonly (readonly [number, number])[], width: number, color: Rgb): void {
  const y = LOT_TOP + 0.003;
  const h = width / 2;
  for (let i = 0; i + 1 < points.length; i++) {
    const [x0, z0] = points[i]!;
    const [x1, z1] = points[i + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0);
    const nx = (-(z1 - z0) / len) * h;
    const nz = ((x1 - x0) / len) * h;
    const a: Vec3 = [x0 + nx, y, z0 + nz];
    const b: Vec3 = [x1 + nx, y, z1 + nz];
    const c: Vec3 = [x1 - nx, y, z1 - nz];
    const d: Vec3 = [x0 - nx, y, z0 - nz];
    // (x, z) counter-clockwise faces up (like `rect` with u = +X, v = +Z): the offset is to the left.
    ctx.b.quad(d, c, b, a, color);
    if (i > 0) ctx.b.rect({ o: [x0 - h, y - 0.0005, z0 - h], u: [width, 0, 0], v: [0, 0, width] }, color);
  }
}

const PARK_TREES: readonly DecorId[] = ['tree-deciduous', 'tree-shrub', 'tree-spruce', 'tree-poplar'];

function park(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const s = style(ctx, 4);
  mirrored(ctx, s % 2 === 1, () => {
    // A winding path from the front edge to the right side.
    pathStrip(ctx, [[0.34, MARGIN + 0.02], [0.42, 0.42], [0.62, 0.56], [1 - MARGIN - 0.012, 0.6]], 0.12, COMMON.path);
    flowerBed(ctx, 0.6, 0.12, 0.86, 0.3);
    bench(ctx, 0.7, 0.4, 0);
    decorIn(ctx, 'street-lamp', 0.53, 0.38, 1, 1);
    const big = PARK_TREES[s % PARK_TREES.length]!;
    decorIn(ctx, big, 0.26, 0.72, rand(ctx, 0.7, 0.8));
    decorIn(ctx, s >= 2 ? 'tree-shrub' : 'tree-deciduous', 0.78, 0.84, rand(ctx, 0.52, 0.6));
    decorIn(ctx, 'bush-flowering', 0.16, 0.22, 0.8);
    decorIn(ctx, 'bush-round', 0.18, 0.42, 0.7);
    hedge(ctx, 0.48, 0.82, 0.62, 0.9);
  });
}

/** Square paving: alternating light and dark slabs over [x0, x1] × [z0, z1]. */
function paving(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, n: number): void {
  const sx = (x1 - x0) / n;
  const sz = (z1 - z0) / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i + j) % 2 === 0) continue;
      patch(ctx, x0 + i * sx, z0 + j * sz, x0 + (i + 1) * sx, z0 + (j + 1) * sz, PAVING_DARK, 0.002);
    }
  }
}

/** Fountain: octagonal basin with water, a column and a small bowl on top. */
function fountain(ctx: Ctx, x: number, z: number): void {
  const y = LOT_TOP;
  ctx.b.cylinder(x, z, 0.3, y, y + 0.06, 8, STONE, { top: null, startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.26, y + 0.05, y + 0.052, 8, COMMON.water, { startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.3, y + 0.06, y + 0.07, 8, shade(STONE, 1.05), { topRadius: 0.27, top: null, startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.04, y + 0.05, y + 0.22, 6, STONE);
  ctx.b.cylinder(x, z, 0.06, y + 0.22, y + 0.26, 8, STONE, { topRadius: 0.12, top: COMMON.water });
  ctx.b.cone(x, z, 0.035, y + 0.26, y + 0.34, 6, hex(0xb9dcf2));
}

/** Abstract sculpture on a stepped plinth: two tilted slabs leaning on each other. */
function sculpture(ctx: Ctx, x: number, z: number, color: Rgb): void {
  const y = LOT_TOP;
  ctx.b.box(x - 0.2, y, z - 0.2, x + 0.2, y + 0.05, z + 0.2, STONE);
  ctx.b.box(x - 0.13, y + 0.05, z - 0.13, x + 0.13, y + 0.1, z + 0.13, shade(STONE, 0.94));
  const slab = (dx: number, lean: number, c: Rgb): void => {
    const b0 = y + 0.1;
    const t = 0.035;
    ctx.b.hexahedron(
      [
        [x + dx - 0.05, b0, z - t], [x + dx + 0.05, b0, z - t], [x + dx + 0.05, b0, z + t], [x + dx - 0.05, b0, z + t],
        [x + dx - 0.05 + lean, b0 + 0.3, z - t], [x + dx + 0.05 + lean, b0 + 0.3, z - t], [x + dx + 0.05 + lean, b0 + 0.3, z + t], [x + dx - 0.05 + lean, b0 + 0.3, z + t],
      ],
      c,
    );
  };
  slab(-0.07, 0.07, color);
  slab(0.07, -0.07, shade(color, 0.85));
}

function plaza(ctx: Ctx): void {
  lot(ctx, 'paved');
  const s = ctx.size;
  paving(ctx, MARGIN, MARGIN, s - MARGIN, s - MARGIN, 8);
  const cx = s / 2;
  const cz = s / 2 + 0.05;
  if (style(ctx, 2) === 0) fountain(ctx, cx, cz);
  else sculpture(ctx, cx, cz, ctx.scheme.accent);
  // Lawn corners with a tree each; hedges along the sides.
  const corners: readonly [number, number][] = [
    [0.3, 0.3],
    [s - 0.3, 0.3],
    [0.3, s - 0.3],
    [s - 0.3, s - 0.3],
  ];
  corners.forEach(([x, z], i) => {
    ctx.b.box(x - 0.22, LOT_TOP, z - 0.22, x + 0.22, LOT_TOP + 0.018, z + 0.22, COMMON.curb, { top: COMMON.lawn });
    const front = i < 2;
    decorIn(ctx, front ? 'tree-shrub' : 'tree-deciduous', x, z, front ? 0.62 : rand(ctx, 0.7, 0.78), i);
  });
  hedge(ctx, 0.12, 0.85, 0.18, 1.25, 0.05);
  hedge(ctx, s - 0.18, 0.85, s - 0.12, 1.25, 0.05);
  // Benches facing the centre and four lamps on the diagonals.
  bench(ctx, cx, cz - 0.52, 2);
  bench(ctx, cx, cz + 0.52, 0);
  bench(ctx, cx - 0.55, cz, 3);
  bench(ctx, cx + 0.55, cz, 1);
  for (const [x, z] of [[0.62, 0.62], [s - 0.62, 0.62], [0.62, s - 0.55], [s - 0.62, s - 0.55]] as const) decor(ctx, 'street-lamp', x, z, 1.15, 0);
  planter(ctx, 0.62, 1.56, 0.06);
  planter(ctx, s - 0.62, 1.56, 0.06);
}

/**
 * Landscaping site of a park or plaza under construction: gravel, stacks of paving slabs, a sand heap,
 * staked saplings and a low orange barrier along the front. No frame or crane — nothing is built up.
 */
export function landscapingSite(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const s = ctx.size;
  const k = s === 2 ? 1 : 0.6;
  // Slab stacks on pallets.
  for (let i = 0; i < (s === 2 ? 3 : 1); i++) {
    const x = 0.3 * k + i * 0.45;
    const z = s - 0.32 * k;
    ctx.b.box(x - 0.08 * k, LOT_TOP, z - 0.06 * k, x + 0.08 * k, LOT_TOP + 0.02, z + 0.06 * k, COMMON.woodDark);
    ctx.b.box(x - 0.07 * k, LOT_TOP + 0.02, z - 0.05 * k, x + 0.07 * k, LOT_TOP + 0.02 + rand(ctx, 0.04, 0.08), z + 0.05 * k, PAVING_LIGHT);
  }
  ctx.b.pyramid(s - 0.45 * k, s - 0.5 * k, s - 0.12 * k, s - 0.18 * k, LOT_TOP, 0.1 * k, hex(0xd9c08a));
  // Saplings with stakes.
  for (let i = 0; i < (s === 2 ? 4 : 2); i++) {
    const x = (0.3 + 0.38 * i) * k + 0.05;
    const z = 0.55 * k + (i % 2) * 0.25 * k;
    ctx.b.box(x - 0.006, LOT_TOP, z - 0.006, x + 0.006, LOT_TOP + 0.16, z + 0.006, COMMON.woodDark);
    ctx.b.cone(x + 0.02, z, 0.04, LOT_TOP + 0.06, LOT_TOP + 0.18, 5, COMMON.leaves[i % COMMON.leaves.length]!);
  }
  // Barrier along the front.
  const y = LOT_TOP + 0.05;
  ctx.b.box(MARGIN + 0.04, y - 0.012, MARGIN + 0.04, s - MARGIN - 0.04, y, MARGIN + 0.05, COMMON.orange);
  for (let i = 0; i <= (s === 2 ? 6 : 3); i++) {
    const x = MARGIN + 0.04 + ((s - 2 * MARGIN - 0.08) * i) / (s === 2 ? 6 : 3);
    ctx.b.box(x - 0.005, LOT_TOP, MARGIN + 0.04, x + 0.005, y, MARGIN + 0.05, COMMON.white);
  }
}

export const CIVIC_PARKS: { park: Archetype; plaza: Archetype } = {
  park: { name: 'small park', build: park },
  plaza: { name: 'plaza', build: plaza },
};
