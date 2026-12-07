// The eight parks of proto-3 and the beach of proto-5 (P5-01) (specs/proto-3/art/schools-health-parks.png; the park and the plaza are
// those of proto-2, art/parks-waste.png): an open lawn with a lone tree, a small park, a playground and
// a small paved square (1×1); a park green with a pond and the plaza (2×2); a large park with a loop
// path, a lake and a gazebo, and a large plaza with a big fountain between rows of trees (3×3). Lawn,
// paths, benches, flower beds and the map's own trees, bushes and street lamps. They have no front of
// their own: the renderer still turns them to the road like any building.

import type { DecorId } from '../decor/templates.ts';
import type { Rgb, Vec3 } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, rand, style, type Archetype, type Ctx } from './context.ts';
import { bench, decor, decorReach, flowerBed, hedge, mirrored, planter, playSet, SAND, SOIL } from './civic-parts.ts';
import { fence, lot, patch, tree } from './parts.ts';

const EDGE = 0.056;
const PAVING_LIGHT = hex(0xd9d3c6);
const PAVING_DARK = hex(0xc4bdae);
const STONE = hex(0xcfc8b8);

/** A decor template kept inside the footprint (its crown radius away from the edges). */
function decorIn(ctx: Ctx, id: DecorId, x: number, z: number, scale: number, turns = 0): void {
  const r = decorReach(id, scale);
  const lo = EDGE + r;
  decor(ctx, id, Math.min(ctx.w - EDGE - r, Math.max(lo, x)), Math.min(ctx.h - EDGE - r, Math.max(lo, z)), scale, turns);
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

/** Fountain: octagonal basin with water, a column and a small bowl on top; `k` scales it about its foot. */
function fountain(ctx: Ctx, x: number, z: number, k = 1): void {
  if (k !== 1) {
    ctx.b.group(() => {
      ctx.b.translate(x, 0, z).scale(k, 1, k);
      fountainAt(ctx, 0, 0, k);
    });
    return;
  }
  fountainAt(ctx, x, z, 1);
}

/** The fountain at (x, z), its heights scaled by `k` (the plan scale is the caller's transform). */
function fountainAt(ctx: Ctx, x: number, z: number, k: number): void {
  const y = LOT_TOP;
  const v = (h: number): number => y + h * k;
  ctx.b.cylinder(x, z, 0.3, y, v(0.06), 8, STONE, { top: null, startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.26, v(0.05), v(0.052), 8, COMMON.water, { startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.3, v(0.06), v(0.07), 8, shade(STONE, 1.05), { topRadius: 0.27, top: null, startAngle: Math.PI / 8 });
  ctx.b.cylinder(x, z, 0.04, v(0.05), v(0.22), 6, STONE);
  ctx.b.cylinder(x, z, 0.06, v(0.22), v(0.26), 8, STONE, { topRadius: 0.12, top: COMMON.water });
  ctx.b.cone(x, z, 0.035, v(0.26), v(0.34), 6, hex(0xb9dcf2));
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
  const s = ctx.w;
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


/** Open lawn: mown stripes, a lone shade tree, bushes and stepping stones; a bench under the tree on some variants. */
function lawn(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const s = style(ctx, 4);
  mirrored(ctx, s % 2 === 1, () => {
    const stripe = (1 - 2 * MARGIN) / 4;
    for (let i = 0; i < 4; i += 2) patch(ctx, MARGIN + i * stripe, MARGIN, MARGIN + (i + 1) * stripe, 1 - MARGIN, shade(COMMON.lawn, 0.93));
    decorIn(ctx, s >= 2 ? 'tree-deciduous' : 'tree-poplar', 0.64, 0.62, s >= 2 ? rand(ctx, 1.0, 1.12) : rand(ctx, 0.86, 0.96));
    decorIn(ctx, 'bush-round', 0.2, 0.8, 0.8);
    decorIn(ctx, 'bush-flowering', 0.28, 0.22, 0.7, 1);
    for (let i = 0; i < 4; i++) {
      const x = 0.26 + i * 0.11;
      const z = MARGIN + 0.08 + i * 0.1;
      ctx.b.cylinder(x, z, 0.035, LOT_TOP, LOT_TOP + 0.006, 6, STONE, { startAngle: i * 0.4 });
    }
    if (s % 3 === 0) bench(ctx, 0.62, 0.36, 0);
  });
}

/** Playground: a play set on sand, a sandbox, a seesaw and a low fence with a gate. */
function playground(ctx: Ctx): void {
  lot(ctx, 'lawn');
  mirrored(ctx, style(ctx, 2) === 1, () => {
    playSet(ctx, 0.12, 0.12, 0.88, 0.58);
    // Sandbox with a wooden frame.
    ctx.b.box(0.14, LOT_TOP, 0.64, 0.4, LOT_TOP + 0.03, 0.86, COMMON.wood, { top: null });
    ctx.b.rect({ o: [0.155, LOT_TOP + 0.022, 0.655], u: [0.23, 0, 0], v: [0, 0, 0.19] }, SAND);
    ctx.b.cone(0.3, 0.76, 0.04, LOT_TOP + 0.022, LOT_TOP + 0.05, 5, shade(SAND, 0.92));
    // Seesaw: a tilted plank on a red pivot.
    const sx = 0.58;
    const sz = 0.76;
    ctx.b.box(sx - 0.012, LOT_TOP, sz - 0.02, sx + 0.012, LOT_TOP + 0.04, sz + 0.02, hex(0xc4553b));
    const tilt = rand(ctx, -0.03, 0.03);
    ctx.b.hexahedron(
      [
        [sx - 0.13, LOT_TOP + 0.03 + tilt, sz - 0.018], [sx + 0.13, LOT_TOP + 0.05 - tilt, sz - 0.018], [sx + 0.13, LOT_TOP + 0.05 - tilt, sz + 0.018], [sx - 0.13, LOT_TOP + 0.03 + tilt, sz + 0.018],
        [sx - 0.13, LOT_TOP + 0.04 + tilt, sz - 0.018], [sx + 0.13, LOT_TOP + 0.06 - tilt, sz - 0.018], [sx + 0.13, LOT_TOP + 0.06 - tilt, sz + 0.018], [sx - 0.13, LOT_TOP + 0.04 + tilt, sz + 0.018],
      ],
      hex(0x3f7fbf),
    );
    decorIn(ctx, 'tree-shrub', 0.8, 0.8, rand(ctx, 0.55, 0.65));
    fence(ctx, MARGIN + 0.02, MARGIN + 0.02, 1 - MARGIN - 0.02, 1 - MARGIN - 0.02, 0.045, COMMON.fence[0], [0.4, 0.6], 0.01);
  });
}

/** Small square: paving, a tree in a round planter or a small fountain, two benches, a lamp and planters. */
function square(ctx: Ctx): void {
  lot(ctx, 'paved');
  paving(ctx, MARGIN, MARGIN, 1 - MARGIN, 1 - MARGIN, 4);
  const c = 0.5;
  if (style(ctx, 2) === 0) {
    ctx.b.cylinder(c, c, 0.17, LOT_TOP, LOT_TOP + 0.05, 8, STONE, { top: SOIL, startAngle: Math.PI / 8 });
    decor(ctx, 'tree-deciduous', c, c, rand(ctx, 0.82, 0.9), style(ctx, 4) >> 1);
  } else {
    fountain(ctx, c, c, 0.7);
  }
  bench(ctx, c, 0.2, 2);
  bench(ctx, c, 0.8, 0);
  decorIn(ctx, 'street-lamp', 0.18, 0.2, 1, 0);
  decorIn(ctx, 'street-lamp', 0.82, 0.8, 1, 2);
  planter(ctx, 0.82, 0.18, 0.06);
  planter(ctx, 0.18, 0.82, 0.06);
}

/** Oval pond with a stone rim, `rx` by `rz`, an octagon squashed to an oval. */
function pond(ctx: Ctx, x: number, z: number, rx: number, rz: number): void {
  ctx.b.group(() => {
    ctx.b.translate(x, 0, z).scale(rx, 1, rz);
    ctx.b.cylinder(0, 0, 1, LOT_TOP, LOT_TOP + 0.03, 10, STONE, { top: null, startAngle: 0.2 });
    ctx.b.cylinder(0, 0, 0.9, LOT_TOP + 0.016, LOT_TOP + 0.018, 10, COMMON.water, { startAngle: 0.2 });
  });
}

/** Park green: paths from the front, a pond, trees, benches, a flower bed and two lamps. */
function green(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const s = style(ctx, 4);
  mirrored(ctx, s % 2 === 1, () => {
    pathStrip(ctx, [[0.98, MARGIN + 0.02], [0.98, 0.66], [0.62, 1.12], [0.5, 2 - MARGIN - 0.012]], 0.12, COMMON.path);
    pathStrip(ctx, [[0.98, 0.66], [1.44, 0.92], [2 - MARGIN - 0.012, 0.98]], 0.1, COMMON.path);
    pond(ctx, 1.34, 1.48, 0.36, 0.28);
    flowerBed(ctx, 1.22, 0.24, 1.58, 0.46);
    bench(ctx, 0.76, 0.62, 3);
    bench(ctx, 1.34, 1.12, 0);
    decorIn(ctx, 'street-lamp', 1.1, 0.5, 1, 1);
    decorIn(ctx, 'street-lamp', 0.72, 1.3, 1, 3);
    const big = PARK_TREES[s % PARK_TREES.length]!;
    decorIn(ctx, big, 0.36, 0.4, rand(ctx, 0.9, 1.0));
    decorIn(ctx, 'tree-spruce', 0.3, 1.46, rand(ctx, 0.9, 1.05));
    decorIn(ctx, 'tree-poplar', 1.74, 0.42, rand(ctx, 0.85, 1.0));
    decorIn(ctx, 'tree-deciduous', 0.98, 1.74, rand(ctx, 0.95, 1.1));
    decorIn(ctx, 'tree-shrub', 1.8, 1.84, rand(ctx, 0.8, 0.9));
    tree(ctx, 1.84, 1.3, rand(ctx, 0.46, 0.54));
    decorIn(ctx, 'bush-flowering', 0.62, 0.3, 0.8);
    decorIn(ctx, 'bush-round', 1.66, 1.12, 0.8);
    decorIn(ctx, 'bush-round', 0.2, 0.9, 0.7);
    hedge(ctx, 0.1, 0.1, 0.7, 0.16);
    hedge(ctx, 1.26, 0.1, 1.9, 0.16);
  });
}

/** Gazebo: a hexagonal deck, six posts and a hexagonal roof. */
function gazebo(ctx: Ctx, x: number, z: number, r: number): void {
  const wood = COMMON.white;
  ctx.b.cylinder(x, z, r, LOT_TOP, LOT_TOP + 0.025, 6, COMMON.woodDark, { top: COMMON.wood });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const px = x + Math.cos(a) * r * 0.85;
    const pz = z + Math.sin(a) * r * 0.85;
    ctx.b.box(px - 0.008, LOT_TOP + 0.025, pz - 0.008, px + 0.008, LOT_TOP + 0.2, pz + 0.008, wood);
  }
  ctx.b.cylinder(x, z, r * 1.12, LOT_TOP + 0.2, LOT_TOP + 0.22, 6, shade(wood, 0.92), { top: null });
  ctx.b.cone(x, z, r * 1.15, LOT_TOP + 0.22, LOT_TOP + 0.34, 6, hex(0x8e5a3f));
}

/** Large park: a loop path from the front, a lake with a gazebo by it, many trees, benches and lamps. */
function largePark(ctx: Ctx): void {
  lot(ctx, 'lawn');
  const s = style(ctx, 4);
  mirrored(ctx, s % 2 === 1, () => {
    pathStrip(
      ctx,
      [[1.5, MARGIN + 0.02], [1.5, 0.52], [0.8, 0.74], [0.56, 1.46], [0.78, 2.22], [1.5, 2.46], [2.22, 2.24], [2.46, 1.5], [2.26, 0.8], [1.5, 0.52]],
      0.13,
      COMMON.path,
    );
    pond(ctx, 1.56, 1.52, 0.52, 0.4);
    gazebo(ctx, 2.0, 1.04, 0.15);
    pathStrip(ctx, [[2.2, 0.82], [2.04, 1.0]], 0.08, COMMON.path);
    flowerBed(ctx, 1.0, 0.18, 1.36, 0.4);
    flowerBed(ctx, 1.64, 0.18, 2.0, 0.4);
    for (const [x, z, t] of [[0.72, 1.46, 3], [1.5, 2.6, 0], [2.6, 1.6, 1], [1.12, 0.66, 2]] as const) bench(ctx, x, z, t);
    for (const [x, z, t] of [[1.32, 0.48, 1], [0.66, 2.0, 3], [2.34, 2.0, 1]] as const) decorIn(ctx, 'street-lamp', x, z, 1, t);
    // Trees round the edge and by the lake, the map's species in turn.
    const spots: readonly (readonly [number, number])[] = [
      [0.36, 0.4], [0.3, 1.06], [0.32, 1.86], [0.42, 2.62], [1.12, 2.76], [1.96, 2.74], [2.66, 2.6], [2.7, 2.0], [2.74, 1.2], [2.62, 0.42], [1.02, 1.26], [1.1, 1.98],
    ];
    spots.forEach(([x, z], i) => {
      const id = PARK_TREES[(i + s) % PARK_TREES.length]!;
      decorIn(ctx, id, x, z, id === 'tree-shrub' ? rand(ctx, 1.0, 1.2) : rand(ctx, 0.95, 1.15), i);
    });
    for (const [x, z] of [[0.62, 0.3], [2.3, 2.7], [0.74, 2.7], [2.84, 0.86]] as const) tree(ctx, x, z, rand(ctx, 0.42, 0.52));
    decorIn(ctx, 'bush-flowering', 1.92, 1.92, 0.9);
    decorIn(ctx, 'bush-round', 1.2, 1.12, 0.8);
    decorIn(ctx, 'bush-round', 0.5, 0.62, 0.8);
    hedge(ctx, 0.12, 0.1, 1.38, 0.16);
    hedge(ctx, 1.62, 0.1, 2.88, 0.16);
  });
}

/** Large plaza: checked paving, a big fountain or a sculpture in a pool, rows of trees in planters, lamps and benches. */
function largePlaza(ctx: Ctx): void {
  lot(ctx, 'paved');
  const s = ctx.w;
  paving(ctx, MARGIN, MARGIN, s - MARGIN, s - MARGIN, 12);
  const c = s / 2;
  if (style(ctx, 2) === 0) fountain(ctx, c, c, 1.6);
  else {
    pond(ctx, c, c, 0.5, 0.5);
    ctx.b.group(() => {
      ctx.b.translate(c, 0, c).scale(1.5, 1.5, 1.5).translate(-c, -LOT_TOP * 0.34, -c);
      sculpture(ctx, c, c, ctx.scheme.accent);
    });
  }
  // Rows of trees in square planters along both sides.
  for (const x of [0.34, s - 0.34]) {
    for (let i = 0; i < 5; i++) {
      const z = 0.5 + i * 0.5;
      ctx.b.box(x - 0.1, LOT_TOP, z - 0.1, x + 0.1, LOT_TOP + 0.04, z + 0.1, STONE, { top: SOIL });
      decor(ctx, style(ctx, 4) >= 2 ? 'tree-poplar' : 'tree-deciduous', x, z, style(ctx, 4) >= 2 ? rand(ctx, 0.9, 1.0) : rand(ctx, 0.75, 0.85), i);
    }
  }
  // Benches round the centre, lamps between the rows, a hedge along the back.
  for (const [dx, dz, t] of [[0, -0.82, 2], [0, 0.82, 0], [-0.82, 0, 3], [0.82, 0, 1], [-0.6, -0.6, 2], [0.6, -0.6, 2]] as const) bench(ctx, c + dx, c + dz, t);
  for (const [x, z] of [[0.9, 0.3], [s - 0.9, 0.3], [0.9, s - 0.42], [s - 0.9, s - 0.42], [0.72, c], [s - 0.72, c]] as const) decor(ctx, 'street-lamp', x, z, 1.15, 0);
  hedge(ctx, 0.62, s - 0.18, s - 0.62, s - 0.12, 0.05);
  planter(ctx, 0.62, 0.18, 0.06);
  planter(ctx, s - 0.62, 0.18, 0.06);
}

/**
 * Landscaping site of a park under construction, any size: gravel, stacks of paving slabs, a sand
 * heap, staked saplings and a low orange barrier along the front. No frame or crane — nothing is
 * built up. The 1×1 and 2×2 sites are those of proto-2.
 */
export function landscapingSite(ctx: Ctx): void {
  lot(ctx, 'gravel');
  const { w, h } = ctx;
  const small = Math.min(w, h) === 1;
  const k = small ? 0.6 : 1;
  // Slab stacks on pallets.
  const stacks = small ? 1 : w + 1;
  for (let i = 0; i < stacks; i++) {
    const x = 0.3 * k + i * 0.45;
    const z = h - 0.32 * k;
    ctx.b.box(x - 0.08 * k, LOT_TOP, z - 0.06 * k, x + 0.08 * k, LOT_TOP + 0.02, z + 0.06 * k, COMMON.woodDark);
    ctx.b.box(x - 0.07 * k, LOT_TOP + 0.02, z - 0.05 * k, x + 0.07 * k, LOT_TOP + 0.02 + rand(ctx, 0.04, 0.08), z + 0.05 * k, PAVING_LIGHT);
  }
  ctx.b.pyramid(w - 0.45 * k, h - 0.5 * k, w - 0.12 * k, h - 0.18 * k, LOT_TOP, 0.1 * k, hex(0xd9c08a));
  // Saplings with stakes.
  const saplings = small ? 2 : 2 * w;
  for (let i = 0; i < saplings; i++) {
    const x = (0.3 + 0.38 * i) * k + 0.05;
    const z = 0.55 * k + (i % 2) * 0.25 * k + (small ? 0 : Math.floor(i / (2 * 2)) * 0.5 * (h - 2));
    ctx.b.box(x - 0.006, LOT_TOP, z - 0.006, x + 0.006, LOT_TOP + 0.16, z + 0.006, COMMON.woodDark);
    ctx.b.cone(x + 0.02, z, 0.04, LOT_TOP + 0.06, LOT_TOP + 0.18, 5, COMMON.leaves[i % COMMON.leaves.length]!);
  }
  // Barrier along the front.
  const y = LOT_TOP + 0.05;
  ctx.b.box(MARGIN + 0.04, y - 0.012, MARGIN + 0.04, w - MARGIN - 0.04, y, MARGIN + 0.05, COMMON.orange);
  const posts = small ? 3 : 3 * w;
  for (let i = 0; i <= posts; i++) {
    const x = MARGIN + 0.04 + ((w - 2 * MARGIN - 0.08) * i) / posts;
    ctx.b.box(x - 0.005, LOT_TOP, MARGIN + 0.04, x + 0.005, y, MARGIN + 0.05, COMMON.white);
  }
}

/**
 * The beach (proto-5, AP-58): sand down to the water side with umbrellas and loungers, a strip of dune grass with a
 * changing hut and a lifeguard tower behind. A 3×2 faces the water at its front (−Z); a turned 2×3 at −X — the
 * renderer turns it by `Building.facing`, not to the road.
 */
function beach(ctx: Ctx): void {
  const along = ctx.w >= ctx.h;
  // (u along the shore, v from the water inland) → local (x, z).
  const long = along ? ctx.w : ctx.h;
  const deep = along ? ctx.h : ctx.w;
  const at = (u: number, v: number): [number, number] => (along ? [u, v] : [v, u]);
  const rect = (u0: number, v0: number, u1: number, v1: number, color: Rgb, lift: number): void => {
    const [x0, z0] = at(u0, v0);
    const [x1, z1] = at(u1, v1);
    patch(ctx, Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1), color, lift);
  };
  ctx.b.box(MARGIN, 0, MARGIN, ctx.w - MARGIN, LOT_TOP, ctx.h - MARGIN, shade(SAND, 0.9), { top: SAND });
  const dune = deep * 0.62;
  rect(MARGIN, dune, long - MARGIN, deep - MARGIN, COMMON.lawn, 0.002);
  rect(MARGIN, MARGIN, long - MARGIN, MARGIN + 0.12, shade(SAND, 0.86), 0.002);
  const s = style(ctx, 3);
  const colors: readonly Rgb[] = [hex(0xe0523f), hex(0x3f8fd8), hex(0xf2c23a), hex(0x4fb37a)];
  const count = Math.round(long * 1.6);
  for (let k = 0; k < count; k++) {
    const u = MARGIN + 0.25 + ((long - 2 * MARGIN - 0.5) * (k + 0.5)) / count;
    const v = deep * (k % 2 === 0 ? 0.32 : 0.46) + rand(ctx, -0.04, 0.04);
    const [x, z] = at(u, v);
    const color = colors[(k + s) % colors.length]!;
    ctx.b.box(x - 0.006, LOT_TOP, z - 0.006, x + 0.006, LOT_TOP + 0.13, z + 0.006, COMMON.white);
    ctx.b.cone(x, z, 0.09, LOT_TOP + 0.1, LOT_TOP + 0.15, 8, color);
    const [lx, lz] = at(u + 0.1, v + 0.03);
    const [hx, hz] = along ? [0.035, 0.06] : [0.06, 0.035];
    ctx.b.box(lx - hx, LOT_TOP, lz - hz, lx + hx, LOT_TOP + 0.015, lz + hz, COMMON.white);
  }
  // Changing hut and lifeguard tower on the dune strip.
  const [hx, hz] = at(long * (s === 1 ? 0.25 : 0.72), deep * 0.8);
  ctx.b.box(hx - 0.1, LOT_TOP, hz - 0.07, hx + 0.1, LOT_TOP + 0.16, hz + 0.07, hex(0xf3efe4), { top: hex(0x3f8fd8) });
  const [tx, tz] = at(long * (s === 1 ? 0.72 : 0.3), deep * 0.68);
  for (const [dx, dz] of [[-0.04, -0.04], [0.04, -0.04], [-0.04, 0.04], [0.04, 0.04]] as const) {
    ctx.b.box(tx + dx - 0.006, LOT_TOP, tz + dz - 0.006, tx + dx + 0.006, LOT_TOP + 0.18, tz + dz + 0.006, COMMON.woodDark);
  }
  ctx.b.box(tx - 0.06, LOT_TOP + 0.18, tz - 0.06, tx + 0.06, LOT_TOP + 0.21, tz + 0.06, hex(0xe0523f), { top: COMMON.white });
}

export const CIVIC_PARKS: {
  lawn: Archetype;
  park: Archetype;
  playground: Archetype;
  square: Archetype;
  green: Archetype;
  plaza: Archetype;
  large_park: Archetype;
  large_plaza: Archetype;
  beach: Archetype;
} = {
  lawn: { name: 'lawn', build: lawn },
  park: { name: 'small park', build: park },
  playground: { name: 'playground', build: playground },
  square: { name: 'square', build: square },
  green: { name: 'park green', build: green },
  plaza: { name: 'plaza', build: plaza },
  large_park: { name: 'large park', build: largePark },
  large_plaza: { name: 'large plaza', build: largePlaza },
  beach: { name: 'beach', build: beach },
};
