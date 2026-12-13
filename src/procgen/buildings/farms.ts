// Farms of proto-5 (P5-02): the agriculture developer (IA) on I low density, a lot of 4×4 up to 8×8 with no stages.
// Fields in patches over the lot — crops in rows, pastures with cattle or an orchard — and a farmyard at the road (−Z)
// with the farmhouse, a barn and silos. A simple look until the final art (P5-07); our own shapes, not SC4's.

import { boxWalls, subWall, type Rgb } from '../mesh-data.ts';
import { COMMON, hex, shade } from '../palette.ts';
import { chance, LOT_TOP, MARGIN, pick, rand, randInt, style, type Archetype, type Ctx } from './context.ts';
import { crates, fence, patch, tree } from './parts.ts';
import { house } from './residential.ts';

const GRASS = hex(0x7fa85a);
const PLOUGHED = hex(0x7a5a3a);
const CROPS: readonly Rgb[] = [hex(0xd9bf62), hex(0xa7c45a), hex(0x6fa64a), hex(0xe2d052), hex(0xc9a35a), hex(0x8fb860)];
const PASTURE = hex(0x8cbf5f);
const BARN = [hex(0xa8432f), hex(0x8e3a2b), hex(0x9a7a52), hex(0x6f7f8c)] as const;

type FarmKind = 'crops' | 'dairy' | 'orchard' | 'site';

interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** The farmyard at the road, on the left or the right, and the fields over the rest of the lot. */
function layout(ctx: Ctx): { yard: Rect; fields: Rect[] } {
  const { w, h } = ctx;
  const inner = MARGIN + 0.04;
  const fw = Math.min(2.6, w * rand(ctx, 0.4, 0.5));
  const fd = Math.min(1.8, h * rand(ctx, 0.3, 0.36));
  const left = style(ctx, 2) === 0;
  const yard = left ? { x0: inner, z0: inner, x1: inner + fw, z1: inner + fd } : { x0: w - inner - fw, z0: inner, x1: w - inner, z1: inner + fd };
  const gap = 0.07;
  const fields: Rect[] = [];
  // Beside the farmyard, at the road: one or two fields.
  const sx0 = left ? yard.x1 + gap : inner;
  const sx1 = left ? w - inner : yard.x0 - gap;
  const side = Math.max(1, Math.round((sx1 - sx0) / 2.4));
  for (let i = 0; i < side; i++) fields.push({ x0: sx0 + ((sx1 - sx0) * i) / side + (i > 0 ? gap / 2 : 0), z0: inner, x1: sx0 + ((sx1 - sx0) * (i + 1)) / side - (i < side - 1 ? gap / 2 : 0), z1: yard.z1 });
  // Behind it, a grid of fields of about two tiles each.
  const bz0 = yard.z1 + gap;
  const bz1 = h - inner;
  const cols = Math.max(1, Math.round((w - 2 * inner) / rand(ctx, 1.8, 2.6)));
  const rows = Math.max(1, Math.round((bz1 - bz0) / rand(ctx, 1.8, 2.6)));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = inner + ((w - 2 * inner) * c) / cols + (c > 0 ? gap / 2 : 0);
      const x1 = inner + ((w - 2 * inner) * (c + 1)) / cols - (c < cols - 1 ? gap / 2 : 0);
      const z0 = bz0 + ((bz1 - bz0) * r) / rows + (r > 0 ? gap / 2 : 0);
      const z1 = bz0 + ((bz1 - bz0) * (r + 1)) / rows - (r < rows - 1 ? gap / 2 : 0);
      fields.push({ x0, z0, x1, z1 });
    }
  }
  return { yard, fields: fields.filter((f) => f.x1 - f.x0 > 0.2 && f.z1 - f.z0 > 0.2) };
}

/** A field in rows: the crop over the field, darker furrows along its longer side. */
function cropField(ctx: Ctx, f: Rect, color: Rgb): void {
  patch(ctx, f.x0, f.z0, f.x1, f.z1, color, 0.002);
  const alongX = f.x1 - f.x0 >= f.z1 - f.z0;
  const span = alongX ? f.z1 - f.z0 : f.x1 - f.x0;
  const n = Math.min(12, Math.floor(span / 0.14));
  const furrow = shade(color, 0.78);
  for (let i = 1; i < n; i++) {
    const t = (span * i) / n;
    if (alongX) patch(ctx, f.x0 + 0.03, f.z0 + t - 0.015, f.x1 - 0.03, f.z0 + t + 0.015, furrow, 0.004);
    else patch(ctx, f.x0 + t - 0.015, f.z0 + 0.03, f.x0 + t + 0.015, f.z1 - 0.03, furrow, 0.004);
  }
}

/** A cow: body, head and legs in one go (abandoned farms keep none). */
function cow(ctx: Ctx, x: number, z: number): void {
  const spots = chance(ctx, 0.5);
  if (ctx.abandoned) return;
  const body = spots ? COMMON.white : hex(0x7a5a3c);
  ctx.b.box(x - 0.035, LOT_TOP + 0.02, z - 0.018, x + 0.035, LOT_TOP + 0.05, z + 0.018, body);
  ctx.b.box(x + 0.035, LOT_TOP + 0.03, z - 0.01, x + 0.055, LOT_TOP + 0.055, z + 0.01, shade(body, 0.85));
  ctx.b.box(x - 0.03, LOT_TOP, z - 0.012, x + 0.03, LOT_TOP + 0.02, z + 0.012, COMMON.frameDark, { top: null });
}

/** A pasture: grass with cattle. */
function pasture(ctx: Ctx, f: Rect): void {
  patch(ctx, f.x0, f.z0, f.x1, f.z1, PASTURE, 0.002);
  const n = Math.min(6, Math.max(1, Math.round((f.x1 - f.x0) * (f.z1 - f.z0))));
  for (let i = 0; i < n; i++) cow(ctx, rand(ctx, f.x0 + 0.08, f.x1 - 0.08), rand(ctx, f.z0 + 0.06, f.z1 - 0.06));
}

/** An orchard: grass with fruit trees in rows. */
function orchard(ctx: Ctx, f: Rect): void {
  patch(ctx, f.x0, f.z0, f.x1, f.z1, shade(PASTURE, 0.92), 0.002);
  const cols = Math.min(6, Math.max(1, Math.floor((f.x1 - f.x0) / 0.32)));
  const rows = Math.min(5, Math.max(1, Math.floor((f.z1 - f.z0) / 0.32)));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tree(ctx, f.x0 + ((c + 0.5) * (f.x1 - f.x0)) / cols, f.z0 + ((r + 0.5) * (f.z1 - f.z0)) / rows, rand(ctx, 0.16, 0.22));
    }
  }
}

/** The barn: a tall box with a gable roof along the depth and a big door at the front; returns its roof top. */
function barn(ctx: Ctx, x0: number, z0: number, x1: number, z1: number): number {
  const color = pick(ctx, BARN);
  const eaves = LOT_TOP + rand(ctx, 0.28, 0.36);
  ctx.b.box(x0, LOT_TOP, z0, x1, eaves, z1, color, { top: null });
  const roofH = Math.min(0.26, (x1 - x0) * 0.4);
  ctx.b.prism(x0 - 0.02, z0 - 0.02, x1 + 0.02, z1 + 0.02, eaves, roofH, pick(ctx, [hex(0x55585e), hex(0x6b4a36), COMMON.metalDark]), 'z', color);
  const front = boxWalls(x0, LOT_TOP, z0, x1, eaves, z1)[0];
  const w = x1 - x0;
  ctx.b.rect(subWall(front, w * 0.28, 0, w * 0.72, (eaves - LOT_TOP) * 0.8, 0.004), COMMON.white);
  ctx.b.rect(subWall(front, w * 0.3, 0, w * 0.7, (eaves - LOT_TOP) * 0.76, 0.008), ctx.abandoned ? COMMON.boarded[0] : shade(color, 0.7));
  return eaves + roofH;
}

/** Silos beside the barn, along X from `x`. */
function silos(ctx: Ctx, x: number, z: number, n: number): void {
  const color = pick(ctx, [COMMON.metal, COMMON.white, hex(0x6f8796)]);
  const r = rand(ctx, 0.07, 0.09);
  for (let i = 0; i < n; i++) {
    const cx = x + r + i * (2 * r + 0.02);
    const top = LOT_TOP + rand(ctx, 0.7, 0.95);
    ctx.b.cylinder(cx, z, r, LOT_TOP, top, 8, color, { top: null });
    ctx.b.cone(cx, z, r * 1.04, top, top + r * 0.7, 8, shade(color, 0.85));
  }
}

/** A tractor: body, cab and wheels. */
function tractor(ctx: Ctx, x: number, z: number): void {
  const body = pick(ctx, [COMMON.red, hex(0x4f8a3c), COMMON.hazard]);
  if (ctx.abandoned) return;
  ctx.b.box(x - 0.05, LOT_TOP + 0.015, z - 0.022, x + 0.03, LOT_TOP + 0.045, z + 0.022, body);
  ctx.b.box(x - 0.05, LOT_TOP + 0.045, z - 0.02, x - 0.01, LOT_TOP + 0.08, z + 0.02, shade(body, 0.85), { top: COMMON.frameDark });
  ctx.b.box(x - 0.055, LOT_TOP, z - 0.03, x - 0.02, LOT_TOP + 0.04, z + 0.03, COMMON.frameDark, { top: null });
}

/** The farmyard: gravel, the farmhouse at the road, the barn and silos behind, a tractor and trees. */
function farmyard(ctx: Ctx, y: Rect, site: boolean): void {
  patch(ctx, y.x0, y.z0, y.x1, y.z1, COMMON.path, 0.002);
  const W = y.x1 - y.x0;
  const D = y.z1 - y.z0;
  const hw = Math.min(0.6, W * 0.32);
  const hd = Math.min(0.4, D * 0.32);
  const flip = chance(ctx, 0.5);
  const hx0 = flip ? y.x1 - 0.08 - hw : y.x0 + 0.08;
  const bw = Math.min(0.75, W * 0.36);
  const bd = Math.min(0.6, D * 0.45);
  const bx0 = flip ? y.x0 + 0.12 : y.x1 - 0.12 - bw;
  const bz0 = y.z1 - 0.1 - bd;
  if (site) {
    // A slab, a few posts and a pile of timber where the barn is going up; the old cottage already stands.
    ctx.b.box(bx0, LOT_TOP, bz0, bx0 + bw, LOT_TOP + 0.03, bz0 + bd, COMMON.concrete);
    for (const [px, pz] of [[bx0 + 0.03, bz0 + 0.03], [bx0 + bw - 0.03, bz0 + 0.03], [bx0 + 0.03, bz0 + bd - 0.03], [bx0 + bw - 0.03, bz0 + bd - 0.03]] as const) {
      ctx.b.box(px - 0.012, LOT_TOP + 0.03, pz - 0.012, px + 0.012, LOT_TOP + 0.3, pz + 0.012, COMMON.wood);
    }
    ctx.b.box(bx0 - 0.01, LOT_TOP + 0.28, bz0 + 0.01, bx0 + bw + 0.01, LOT_TOP + 0.31, bz0 + 0.04, COMMON.woodDark);
    crates(ctx, (y.x0 + y.x1) / 2, y.z0 + D * 0.55, 3);
  } else {
    barn(ctx, bx0, bz0, bx0 + bw, bz0 + bd);
    const sx = flip ? bx0 + bw + 0.06 : bx0 - 0.06 - 2 * 0.09 * 2;
    silos(ctx, Math.max(y.x0 + 0.02, sx), bz0 + bd * 0.5, randInt(ctx, 1, 2));
    tractor(ctx, (y.x0 + y.x1) / 2, y.z0 + D * 0.55);
  }
  house(ctx, { x0: hx0, z0: y.z0 + 0.12, x1: hx0 + hw, z1: y.z0 + 0.12 + hd, floors: 2, roof: 'gable-x', roofH: 0.2, doorX: hw / 2, chimney: true, density: 5 });
  tree(ctx, flip ? hx0 - 0.1 : hx0 + hw + 0.1, y.z0 + 0.2, rand(ctx, 0.26, 0.32));
  tree(ctx, flip ? hx0 - 0.14 : hx0 + hw + 0.14, y.z0 + 0.48, rand(ctx, 0.24, 0.3));
}

function farm(ctx: Ctx, kind: FarmKind): void {
  const { w, h } = ctx;
  ctx.b.box(MARGIN, 0, MARGIN, w - MARGIN, LOT_TOP, h - MARGIN, COMMON.curb, { top: GRASS });
  const { yard, fields } = layout(ctx);
  const crop = pick(ctx, CROPS);
  fields.forEach((f, i) => {
    if (kind === 'site') cropField(ctx, f, PLOUGHED);
    else if (kind === 'dairy' && i % 3 !== 2) pasture(ctx, f);
    else if (kind === 'orchard' && i % 3 === 0) orchard(ctx, f);
    else cropField(ctx, f, i % 2 === 0 ? crop : pick(ctx, CROPS));
  });
  farmyard(ctx, yard, kind === 'site');
  const gate = (yard.x0 + yard.x1) / 2;
  fence(ctx, MARGIN + 0.01, MARGIN + 0.01, w - MARGIN - 0.01, h - MARGIN - 0.01, 0.04, COMMON.hedge, [gate - 0.1, gate + 0.1]);
}

/** Farm archetypes: fields of crops, a dairy farm with pastures, an orchard farm. */
export const FARMS: readonly Archetype[] = [
  { name: 'crop farm', build: (ctx) => farm(ctx, 'crops') },
  { name: 'dairy farm', build: (ctx) => farm(ctx, 'dairy') },
  { name: 'orchard farm', build: (ctx) => farm(ctx, 'orchard') },
];

/** A farm being set up: ploughed fields, the farmhouse, the barn's frame going up. */
export function farmSite(ctx: Ctx): void {
  farm(ctx, 'site');
}
