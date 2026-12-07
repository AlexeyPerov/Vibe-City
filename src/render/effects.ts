// Growth feedback (T12): short dust puffs where a building appears or is torn down, a light sparkle
// where one is upgraded. Camera-facing discs drawn as thin instances of one host mesh with a
// per-instance colour; they drift, grow and fade out in ~0.5 s. Purely visual: the effects read the
// change feed and growth events and never touch the simulation.
//
// Sources: `WorldChange.buildingsAdded` (any new building: growth, merges, utilities, debug spawns),
// `buildingsRemoved` (bulldozed or cleared — where the building layer last drew it; a lot that got a
// new building in the same batch, like a merge, only shows the new one), `buildingUpgraded` events.

import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { hash32 } from '../core/rng.ts';
import { MAX_FOOTPRINT_SIDE, type TileRect } from '../core/types.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import type { Rgb } from '../procgen/mesh-data.ts';
import { DiscBatch } from './discs.ts';

export type EffectKind = 'build' | 'demolish' | 'upgrade';

export interface EffectStyle {
  /** Life time, ms. */
  durationMs: number;
  /** Puffs per tile of footprint side (a 2×2 gets twice as many). */
  puffs: number;
  color: Rgb;
  /** Opacity at the start. */
  alpha: number;
  /** Disc radius at the start and its growth over the life, in tiles (× footprint side). */
  size: number;
  grow: number;
  /** Height of the puff centres at the start and how far they rise, in world units. */
  base: number;
  rise: number;
  /** How far puffs drift out from the footprint centre over the life (× footprint side). */
  spread: number;
}

export const EFFECT_STYLES: Readonly<Record<EffectKind, EffectStyle>> = {
  build: { durationMs: 550, puffs: 6, color: [0.88, 0.83, 0.72], alpha: 0.75, size: 0.16, grow: 0.22, base: 0.08, rise: 0.35, spread: 0.3 },
  demolish: { durationMs: 600, puffs: 7, color: [0.62, 0.57, 0.5], alpha: 0.8, size: 0.18, grow: 0.26, base: 0.1, rise: 0.45, spread: 0.38 },
  upgrade: { durationMs: 500, puffs: 5, color: [1, 0.95, 0.72], alpha: 0.9, size: 0.09, grow: 0.05, base: 0.25, rise: 0.9, spread: 0.12 },
};

/** Effects alive at once; the oldest goes first (3× speed in a big city). */
export const MAX_EFFECTS = 48;
/** Puffs of the largest effect: puffs scale with the footprint's longer side (up to 4×4 since proto-3). */
const MAX_PUFFS = MAX_FOOTPRINT_SIDE * Math.max(...Object.values(EFFECT_STYLES).map((s) => s.puffs));
const SALT = 0xd057;

export interface Effect {
  kind: EffectKind;
  rect: TileRect;
  /** Start time, ms (same clock as `update`). */
  start: number;
  seed: number;
  /** Height of the ground the effect rises from (P5-01: the building's base on terrain); 0 when omitted. */
  base?: number;
}

export interface Puff {
  x: number;
  y: number;
  z: number;
  /** Disc radius, world units. */
  radius: number;
  alpha: number;
}

function unit(seed: number, j: number, k: number): number {
  return hash32(SALT, seed, j, k) / 0x1_0000_0000;
}

/** Puffs of an effect: `effect.rect` side × style puffs. */
export function puffCount(effect: Effect): number {
  return EFFECT_STYLES[effect.kind].puffs * Math.max(effect.rect.w, effect.rect.h);
}

/**
 * Puff `j` of an effect at life fraction `t` (0..1): drifts out from the footprint centre and up,
 * grows, fades with (1 − t)². Pure: the same effect and `t` always give the same puff.
 */
export function puffAt(effect: Effect, j: number, t: number): Puff {
  const s = EFFECT_STYLES[effect.kind];
  const side = Math.max(effect.rect.w, effect.rect.h);
  const n = puffCount(effect);
  const angle = ((j + unit(effect.seed, j, 0) * 0.8) / n) * Math.PI * 2;
  const r0 = side * (0.15 + 0.25 * unit(effect.seed, j, 1));
  const ease = 1 - (1 - t) * (1 - t);
  const r = r0 + s.spread * side * ease;
  const jitter = 0.8 + 0.4 * unit(effect.seed, j, 2);
  return {
    x: effect.rect.x + effect.rect.w / 2 + Math.cos(angle) * r,
    y: s.base + s.rise * t * (0.7 + 0.6 * unit(effect.seed, j, 3)),
    z: effect.rect.y + effect.rect.h / 2 + Math.sin(angle) * r,
    radius: (s.size + s.grow * ease) * side * jitter,
    alpha: s.alpha * (1 - t) * (1 - t),
  };
}

export type EffectSource = Pick<GameSession, 'state' | 'onChange' | 'onEvents'>;

export interface GrowthEffectsOptions {
  /** Footprint of a removed building (the building layer remembers where it drew it). */
  footprintOf?: (id: number) => TileRect | undefined;
  /** Clock of `spawn` from the feeds; `update(now)` must use the same one. */
  now?: () => number;
  /** Height of the ground under a footprint (the building's base on terrain, P5-01); 0 without one. */
  baseOf?: (rect: TileRect) => number;
}

export class GrowthEffects {
  readonly #discs: DiscBatch;
  readonly #effects: Effect[] = [];
  readonly #session: EffectSource;
  readonly #footprintOf: (id: number) => TileRect | undefined;
  readonly #baseOf: (rect: TileRect) => number;
  readonly #now: () => number;
  readonly #unsubscribe: Unsubscribe[];
  #seq = 0;
  #spawned = 0;

  constructor(scene: Scene, session: EffectSource, options: GrowthEffectsOptions = {}) {
    this.#session = session;
    this.#footprintOf = options.footprintOf ?? (() => undefined);
    this.#baseOf = options.baseOf ?? (() => 0);
    this.#now = options.now ?? (() => performance.now());
    this.#discs = new DiscBatch(scene, 'growth-fx', MAX_EFFECTS * MAX_PUFFS);
    this.#unsubscribe = [session.onChange((c) => this.#onChange(c)), session.onEvents((e) => this.#onEvents(e))];
  }

  /** The thin-instance host of the puffs. */
  get host(): Mesh {
    return this.#discs.host;
  }

  /** Effects alive now. */
  get active(): number {
    return this.#effects.length;
  }

  /** Effects started since creation (e2e, debugging). */
  get spawned(): number {
    return this.#spawned;
  }

  /** Starts an effect over a footprint at `now` (default: the clock). */
  spawn(kind: EffectKind, rect: TileRect, now = this.#now()): void {
    if (this.#effects.length >= MAX_EFFECTS) this.#effects.shift();
    const foot = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
    this.#effects.push({ kind, rect: foot, start: now, seed: this.#seq++, base: this.#baseOf(foot) });
    this.#spawned++;
  }

  /** Drops finished effects and writes the live puffs into the instance buffers. */
  update(now: number): void {
    let live = 0;
    for (const e of this.#effects) if (now - e.start < EFFECT_STYLES[e.kind].durationMs) this.#effects[live++] = e;
    this.#effects.length = live;
    let n = 0;
    for (const e of this.#effects) {
      const style = EFFECT_STYLES[e.kind];
      const t = Math.min(1, Math.max(0, (now - e.start) / style.durationMs));
      const count = puffCount(e);
      for (let j = 0; j < count; j++) {
        this.#writePuff(n, puffAt(e, j, t), style.color, e.base ?? 0);
        n++;
      }
    }
    this.#discs.commit(n);
  }

  clear(): void {
    this.#effects.length = 0;
    this.host.setEnabled(false);
  }

  dispose(): void {
    for (const off of this.#unsubscribe) off();
    this.#discs.dispose();
  }

  #writePuff(slot: number, p: Puff, color: Rgb, base: number): void {
    this.#discs.write(slot, p.x, p.y + base, p.z, p.radius, color[0], color[1], color[2], p.alpha);
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.clear();
      return;
    }
    const { state } = this.#session;
    const { world } = state;
    const now = this.#now();
    for (const id of change.buildingsAdded) {
      const b = state.buildingIndex.get(id);
      if (b) this.spawn('build', b, now);
    }
    for (const id of change.buildingsRemoved) {
      if (state.buildingIndex.has(id)) continue;
      const rect = this.#footprintOf(id);
      if (!rect || world.building[rect.y * world.width + rect.x] !== 0) continue;
      this.spawn('demolish', rect, now);
    }
  }

  #onEvents(events: SimEvent[]): void {
    const now = this.#now();
    for (const e of events) if (e.kind === 'buildingUpgraded') this.spawn('upgrade', e.building, now);
  }
}
