// Construction sites: slab, concrete frame, scaffolding with orange netting, a crane for big jobs.

import { COMMON, shade } from '../palette.ts';
import { LOT_TOP, MARGIN, pick, rand, randInt, type Ctx } from './context.ts';
import { crates, lot, pipe } from './parts.ts';

const SLAB_TOP = LOT_TOP + 0.03;
/** A crane goes up only where the height limit leaves room for it above the frame. */
const CRANE_MIN_HEIGHT = 2.5;

/** Tower crane: mast at (x, z), jib along +X over the site, counter-jib of length `cj` along -X. */
function crane(ctx: Ctx, x: number, z: number, height: number, jib: number, cj: number, s: number): void {
  const b = ctx.b;
  const yellow = COMMON.hazard;
  b.box(x - s * 1.6, LOT_TOP, z - s * 1.6, x + s * 1.6, LOT_TOP + 0.05, z + s * 1.6, COMMON.concreteDark);
  b.box(x - s, LOT_TOP + 0.05, z - s, x + s, height, z + s, yellow);
  // Cab, jib, counter-jib with its weight, and the apex.
  b.box(x - s * 1.4, height, z - s * 1.4, x + s * 1.4, height + s * 2.4, z + s * 1.4, shade(yellow, 0.9), { top: COMMON.frameLight });
  const jy = height + s * 2.4;
  b.box(x - s, jy, z - s * 0.7, x + jib, jy + s * 1.2, z + s * 0.7, yellow);
  b.box(x - cj, jy, z - s * 0.7, x - s, jy + s * 1.2, z + s * 0.7, yellow);
  b.box(x - cj, jy - s * 2, z - s * 1.3, x - cj * 0.6, jy, z + s * 1.3, COMMON.concreteDark);
  b.box(x - s * 0.4, jy + s * 1.2, z - s * 0.4, x + s * 0.4, jy + s * 4, z + s * 0.4, yellow);
  // Hook line and load.
  const hx = x + jib * rand(ctx, 0.45, 0.85);
  const hy = Math.max(SLAB_TOP + 0.2, jy - rand(ctx, 0.4, 0.8));
  b.box(hx - 0.003, hy, z - 0.003, hx + 0.003, jy, z + 0.003, COMMON.frameDark);
  b.box(hx - 0.04, hy - 0.04, z - 0.03, hx + 0.04, hy, z + 0.03, pick(ctx, COMMON.crates));
}

/** What a site is building, when the footprint and stage alone do not say it (the lots of growing buildings, P5-02). */
export interface SiteSpec {
  /** Floors of the frame, `[min, max]` (clamped to the height limit). */
  floors: readonly [number, number];
}

/**
 * Site for any building kind and footprint (1×1 up to 8×8, also oblong ones): size and stage pick
 * the frame (columns per tile, floors) and whether a crane is up. A square 1×1 or 2×2 site is the
 * same as before proto-3; a growing building's lot passes the floors of its stage (`spec`).
 */
export function constructionSite(ctx: Ctx, spec?: SiteSpec): void {
  const { w, h } = ctx;
  const large = w >= 2 && h >= 2;
  lot(ctx, 'gravel');
  const inset = large ? 0.24 : 0.16;
  const x0 = inset;
  const z0 = inset;
  const x1 = w - inset + (large ? 0 : 0.02);
  const z1 = h - inset - (large ? 0.1 : 0.06);
  ctx.b.box(x0 - 0.03, LOT_TOP, z0 - 0.03, x1 + 0.03, SLAB_TOP, z1 + 0.03, COMMON.concrete);
  // Low buildings (civic, P2-08) get a frame that fits their height limit and no crane; zone
  // buildings are never clamped (their limits are far above the frame).
  const crane_ = (large || ctx.stage >= 3) && ctx.maxHeight >= CRANE_MIN_HEIGHT;
  const [fMin, fMax, fh] = spec
    ? [spec.floors[0], spec.floors[1], large ? 0.21 : 0.2]
    : large ? [6, 8, 0.21] : ctx.stage === 3 ? [4, 5, 0.2] : ctx.stage === 2 ? [2, 3, 0.2] : [1, 2, 0.18];
  const floors = Math.max(1, Math.min(randInt(ctx, fMin, fMax), Math.floor((ctx.maxHeight - 0.12 - SLAB_TOP) / fh)));
  const top = SLAB_TOP + floors * fh;
  // Concrete frame: columns on a grid (more of them on a bigger site), floor slabs, the top floor only half poured.
  const nx = large ? Math.max(4, w + 2) : w + 2;
  const nz = large ? Math.max(3, h + 1) : h + 1;
  const col = large ? 0.025 : 0.018;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const x = x0 + ((x1 - x0) * i) / (nx - 1);
      const z = z0 + ((z1 - z0) * j) / (nz - 1);
      const hh = j === nz - 1 && i % 2 === 1 ? top - fh * 0.5 : top;
      ctx.b.box(x - col / 2, SLAB_TOP, z - col / 2, x + col / 2, hh, z + col / 2, COMMON.concrete);
    }
  }
  for (let f = 1; f <= floors; f++) {
    const y = SLAB_TOP + f * fh;
    const zEnd = f === floors ? z0 + (z1 - z0) * 0.5 : z1;
    ctx.b.box(x0 - 0.01, y - 0.018, z0 - 0.01, x1 + 0.01, y, zEnd + 0.01, shade(COMMON.concrete, 0.95));
  }
  // Rebar sticking out of the half-poured top.
  for (let i = 0; i < nx; i++) {
    const x = x0 + ((x1 - x0) * i) / (nx - 1);
    ctx.b.box(x - 0.003, top, z0 - 0.003, x + 0.003, top + 0.05, z0 + 0.003, COMMON.red);
  }
  // Scaffolding on the front: poles, wooden decks and orange netting.
  const sz = z0 - 0.045;
  const poles = Math.max(3, Math.round((x1 - x0) / 0.14) + 1);
  for (let i = 0; i < poles; i++) {
    const x = x0 + ((x1 - x0) * i) / (poles - 1);
    ctx.b.box(x - 0.005, SLAB_TOP, sz - 0.005, x + 0.005, top + 0.04, sz + 0.005, COMMON.metal, { top: null });
  }
  for (let f = 1; f <= floors; f++) {
    const y = SLAB_TOP + f * fh - 0.02;
    ctx.b.box(x0, y, sz - 0.012, x1, y + 0.008, z0 - 0.012, COMMON.wood);
    if (f % 2 === 0 || floors === 1) {
      const nx0 = x0 + (x1 - x0) * rand(ctx, 0, 0.3);
      const nx1 = x0 + (x1 - x0) * rand(ctx, 0.6, 1);
      ctx.b.rect({ o: [nx0, y - fh * 0.75, sz - 0.008], u: [nx1 - nx0, 0, 0], v: [0, fh * 0.7, 0] }, COMMON.orange);
    }
  }
  // Materials along the back edge (the crane, if any, stands at the back-left).
  const mz = h - MARGIN - 0.07;
  crates(ctx, w - MARGIN - 0.1, mz, randInt(ctx, 2, 3));
  for (let i = 0; i < 3; i++) pipe(ctx, [w * 0.48, mz - 0.03 + i * 0.025], [w * 0.48 + 0.2, mz - 0.03 + i * 0.025], LOT_TOP + 0.012, 0.01, COMMON.metalDark);
  if (large) {
    ctx.b.pyramid(w - 0.75, h - 0.28, w - 0.5, h - 0.08, LOT_TOP, 0.08, COMMON.wood);
    ctx.b.box(w - 0.34, LOT_TOP, MARGIN + 0.02, w - 0.1, LOT_TOP + 0.09, MARGIN + 0.12, COMMON.white, { top: COMMON.orange });
  }
  if (crane_) {
    const cs = large ? 0.03 : 0.018;
    const cj = large ? 0.3 : 0.15;
    const mx = MARGIN + 0.01 + cj;
    const height = Math.min(top + (large ? rand(ctx, 1.6, 2.4) : rand(ctx, 0.7, 1.0)), ctx.maxHeight - (large ? 0.3 : 0.15));
    crane(ctx, mx, h - MARGIN - 0.01 - cs * 1.6 - 0.04, height, x1 - mx - 0.02, cj, cs);
  }
}
