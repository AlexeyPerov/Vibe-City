// Shared generator context, lot constants and RNG helpers for building archetypes.

import { nextFloat, nextInt, type RngState } from '../../core/rng.ts';
import type { MeshBuilder, Rgb } from '../mesh-data.ts';
import { COMMON, mix, pickFrom, type Scheme } from '../palette.ts';

export interface Ctx {
  readonly b: MeshBuilder;
  /** Geometry decisions. Never branch the number of draws on `abandoned`. */
  readonly rng: RngState;
  /** Per-face colour jitter, a separate stream so colours never shift geometry. */
  readonly paint: RngState;
  /**
   * Footprint in tiles along X (`w`) and Z (`h`): a growing building's lot in its own frame (`w` along the front, `h`
   * deep, up to 8×8; P5-02), a placed kind's catalog size (up to 4×4).
   */
  readonly w: number;
  readonly h: number;
  /** Growth stage: R and C 1–8, I 1–3, a farm and every placed kind 1 (P5-02). */
  readonly stage: number;
  readonly scheme: Scheme;
  readonly abandoned: boolean;
  /** Height limit for this key; generators size floors to stay below it. */
  readonly maxHeight: number;
  /**
   * Variant number divided by the archetype count. Neighbouring variants that land on the same
   * archetype get consecutive styles, so `style(ctx, n)` makes their main choice differ.
   */
  readonly style: number;
}

/** Lot inset from the footprint edge, leaving room for the sidewalk. */
export const MARGIN = 0.06;
/** Height of the lot slab top; buildings stand on it. */
export const LOT_TOP = 0.02;

export function rand(ctx: Ctx, min: number, max: number): number {
  return min + (max - min) * nextFloat(ctx.rng);
}

/** Integer in [min, max] inclusive. */
export function randInt(ctx: Ctx, min: number, max: number): number {
  return min + nextInt(ctx.rng, max - min + 1);
}

export function chance(ctx: Ctx, p: number): boolean {
  return nextFloat(ctx.rng) < p;
}

/** Main discrete choice of an archetype, in [0, n): taken from the variant, not the RNG. */
export function style(ctx: Ctx, n: number): number {
  return ctx.style % n;
}

export function pick<T>(ctx: Ctx, items: readonly T[]): T {
  return pickFrom(ctx.rng, items);
}

/** Small brightness jitter from the paint stream. */
export function jitter(ctx: Ctx, color: Rgb, amount = 0.06): Rgb {
  const k = 1 + (nextFloat(ctx.paint) * 2 - 1) * amount;
  return [Math.min(1, color[0] * k), Math.min(1, color[1] * k), Math.min(1, color[2] * k)];
}

/**
 * Colour of one window pane: the scheme glass with a little sky reflection, now and then a
 * curtain; boarded up or broken when abandoned. Always draws two numbers from the paint stream.
 */
export function glassColor(ctx: Ctx, base: Rgb = ctx.scheme.glass): Rgb {
  const a = nextFloat(ctx.paint);
  const b = nextFloat(ctx.paint);
  if (ctx.abandoned) {
    return a < 0.25 ? COMMON.broken : (COMMON.boarded[Math.floor(b * COMMON.boarded.length)] ?? COMMON.broken);
  }
  if (a < 0.12) return mix(base, COMMON.frameLight, 0.55);
  return mix(base, COMMON.white, b * 0.22);
}

/** `glassColor` bound to a context, in the shape `windowGrid` expects. */
export function glassFn(ctx: Ctx, base?: Rgb): () => Rgb {
  return () => glassColor(ctx, base);
}

/** Number of floors of height `floorH` that fit between `base` and `top`. */
export function floorsThatFit(base: number, top: number, floorH: number): number {
  return Math.max(1, Math.floor((top - base) / floorH + 1e-9));
}

/**
 * Tiers of the proto-2 zone archetypes: stages 1-3 of a 1x1 lot and the 2x2 tower or complex. Since P5-02 a 1×1 lot of
 * stage 1–3 still draws its stage's tier and the 2×2 towers stand on the lots of stage-7 R and C buildings; every other
 * lot is drawn by the lot generators (`zone-frames.ts`, `industry-frames.ts`, `farms.ts`).
 */
export type ZoneTier = 1 | 2 | 3 | 'large';

export interface Archetype {
  readonly name: string;
  readonly build: (ctx: Ctx) => void;
}

export type ArchetypeTable = Readonly<Record<ZoneTier, readonly Archetype[]>>;

/** Keeps a coordinate inside the lot with some clearance: `extent` is the lot side along its axis (X by default). */
export function inLot(ctx: Ctx, v: number, clearance = 0.03, extent = ctx.w): number {
  return Math.min(extent - MARGIN - clearance, Math.max(MARGIN + clearance, v));
}
