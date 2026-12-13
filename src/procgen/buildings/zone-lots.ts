// Proto-2 zone archetypes on the larger lots of proto-5 (P5-02): a 1×1 house or shop on the front tile of a 1×2 or 1×3
// lot with a yard behind it, and a 2×2 tower of stage 7 standing on a plaza that fills a 3×3 or 3×4 lot. The archetype
// draws in its own 1×1 or 2×2 frame, moved into place on the lot; the rest of the lot is drawn here, never under it.

import { COMMON, PALETTES } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, type Archetype, type Ctx } from './context.ts';
import { bush, crates, fence, patch, tree } from './parts.ts';
import { carPark } from './zone-frames.ts';

/** A lot slab over [x0, x1] × [z0, z1] (the archetype's own slab covers the rest of the lot edge to edge). */
function slab(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, surface: 'lawn' | 'paved'): void {
  if (x1 - x0 < 0.005 || z1 - z0 < 0.005) return;
  ctx.b.box(x0, 0, z0, x1, LOT_TOP, z1, COMMON.curb, { top: surface === 'lawn' ? COMMON.lawn : COMMON.paving });
}

/** Draws `archetype` in a `size` × `size` frame whose corner sits at (ox, oz) of the lot. */
function drawAt(ctx: Ctx, archetype: Archetype, ox: number, oz: number, size: number, maxHeight: number): void {
  ctx.b.group(() => {
    ctx.b.translate(ox, 0, oz);
    archetype.build({ ...ctx, w: size, h: size, maxHeight });
  });
}

/** A back garden: a shed or a vegetable patch, trees, a fence down the sides. */
function garden(ctx: Ctx, z0: number, z1: number): void {
  const x0 = MARGIN + 0.04;
  const x1 = ctx.w - MARGIN - 0.04;
  if (chance(ctx, 0.5)) {
    const sx = rand(ctx, x0 + 0.05, x1 - 0.25);
    const sz = rand(ctx, z0 + 0.1, Math.max(z0 + 0.1, z1 - 0.3));
    ctx.b.box(sx, LOT_TOP, sz, sx + 0.18, LOT_TOP + 0.1, sz + 0.14, pick(ctx, COMMON.fence), { top: null });
    ctx.b.prism(sx - 0.01, sz - 0.01, sx + 0.19, sz + 0.15, LOT_TOP + 0.1, 0.06, ctx.scheme.roof, 'x');
  } else {
    const vz = rand(ctx, z0 + 0.08, Math.max(z0 + 0.08, z1 - 0.4));
    patch(ctx, x0 + 0.05, vz, x1 - 0.05, vz + 0.3, COMMON.trunk);
    for (let i = 1; i < 5; i++) patch(ctx, x0 + 0.08, vz + i * 0.06 - 0.01, x1 - 0.08, vz + i * 0.06 + 0.01, COMMON.lawnDark, 0.004);
  }
  const n = Math.max(1, Math.round((z1 - z0) * 1.5));
  for (let i = 0; i < n; i++) tree(ctx, rand(ctx, x0 + 0.1, x1 - 0.1), rand(ctx, z0 + 0.1, z1 - 0.08), rand(ctx, 0.24, 0.32));
  bush(ctx, x0 + 0.06, z0 + 0.06, 0.045);
  fence(ctx, MARGIN + 0.01, z0, ctx.w - MARGIN - 0.01, ctx.h - MARGIN - 0.01, 0.045, pick(ctx, COMMON.fence), null);
}

/** A shop's yard: deliveries and bins, or a small car park. */
function shopYard(ctx: Ctx, z0: number, z1: number): void {
  const x0 = MARGIN + 0.04;
  const x1 = ctx.w - MARGIN - 0.04;
  if (chance(ctx, 0.5)) {
    carPark(ctx, x0, z0 + 0.04, x1, Math.min(z1, z0 + 0.6), 3);
    if (z1 - z0 > 0.8) tree(ctx, (x0 + x1) / 2, z1 - 0.15, rand(ctx, 0.24, 0.3));
  } else {
    patch(ctx, x0, z0 + 0.04, x1, z1 - 0.04, COMMON.asphalt);
    crates(ctx, x0 + 0.2, z0 + 0.25, randInt(ctx, 2, 4));
    ctx.b.box(x1 - 0.18, LOT_TOP, z0 + 0.1, x1 - 0.06, LOT_TOP + 0.07, z0 + 0.2, pick(ctx, PALETTES.C.accents));
  }
}

/**
 * A 1×1 archetype on the front tile of a 1×N lot (houses and shops of stages 1–3 on 1×2 and 1×3) with the rest of the
 * lot as its yard.
 */
export function onFrontTile(ctx: Ctx, archetype: Archetype, kind: 'R' | 'C'): void {
  drawAt(ctx, archetype, 0, 0, 1, ctx.maxHeight);
  const z0 = 1 - MARGIN;
  const z1 = ctx.h - MARGIN;
  slab(ctx, MARGIN, z0, ctx.w - MARGIN, z1, kind === 'R' ? 'lawn' : 'paved');
  if (kind === 'R') garden(ctx, z0, z1);
  else shopYard(ctx, z0, z1);
}

/** Where a 2×2 tower stands on a stage-7 lot: across the middle, near the front. */
export function plazaCore(w: number, h: number): { ox: number; oz: number } {
  return { ox: (w - 2) / 2, oz: Math.min(0.5, (h - 2) / 2) };
}

/**
 * A 2×2 tower (proto-2's largest buildings) on a stage-7 lot of R or C: the rest of the lot is a garden (R) or a paved
 * plaza (C) with trees and a car park behind.
 */
export function onPlaza(ctx: Ctx, archetype: Archetype, kind: 'R' | 'C', maxHeight: number): void {
  const { ox, oz } = plazaCore(ctx.w, ctx.h);
  drawAt(ctx, archetype, ox, oz, 2, maxHeight);
  const surface = kind === 'R' ? 'lawn' : 'paved';
  const cx0 = ox + MARGIN;
  const cx1 = ox + 2 - MARGIN;
  const cz0 = oz + MARGIN;
  const cz1 = oz + 2 - MARGIN;
  const x1 = ctx.w - MARGIN;
  const z1 = ctx.h - MARGIN;
  // Four slabs around the core: front, back (full width), left and right.
  slab(ctx, MARGIN, MARGIN, x1, cz0, surface);
  slab(ctx, MARGIN, cz1, x1, z1, surface);
  slab(ctx, MARGIN, cz0, cx0, cz1, surface);
  slab(ctx, cx1, cz0, x1, cz1, surface);
  // Trees down the sides, a car park or a garden behind.
  for (const [a, b] of [[MARGIN, cx0], [cx1, x1]] as const) {
    if (b - a < 0.3) continue;
    const n = Math.max(1, Math.round((cz1 - cz0) / 0.5));
    for (let i = 0; i < n; i++) tree(ctx, (a + b) / 2, cz0 + ((i + 0.5) * (cz1 - cz0)) / n, rand(ctx, 0.26, 0.34));
  }
  const back = z1 - cz1;
  if (back > 0.45) {
    if (kind === 'C' || chance(ctx, 0.5)) carPark(ctx, MARGIN + 0.08, cz1 + 0.08, x1 - 0.08, Math.min(z1 - 0.04, cz1 + 0.4), 6);
    const tz = cz1 + 0.6;
    if (z1 - tz > 0.2) for (let i = 0; i < Math.max(1, Math.round(ctx.w)); i++) tree(ctx, MARGIN + ((i + 0.5) * (x1 - MARGIN)) / Math.max(1, Math.round(ctx.w)), (tz + z1) / 2, rand(ctx, 0.24, 0.32));
  }
  if (cz0 - MARGIN > 0.3) patch(ctx, cx0, MARGIN + 0.05, cx1, cz0 - 0.05, kind === 'R' ? COMMON.path : COMMON.paving, 0.003);
}
