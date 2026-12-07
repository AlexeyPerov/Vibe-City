// Fire and smoke (P2-08, art/vfx.png): a local fire burns a few seconds over its building — flames
// on the upper floors, a smoke column — and ends as the simulation decided: put out (the flames die,
// light smoke thins) or burnt out (the building is already abandoned and charred, dark smoke lingers).
// A working waste-to-energy plant lets thin smoke out of its stack, and so do the working thermal power
// plants (P3-12), each its own plume: coal a dark heavy one, oil a grey one, gas a thin pale one of mostly
// steam. Purely visual and bounded: at most `MAX_FIRES` fires and `MAX_SMOKE_EMITTERS` stacks are drawn, as
// camera-facing discs of one batch.
// The outcome is the simulation's (`localFire` event); nothing here touches the state.
//
// Proto-4 (P4-06): the incidents of the networks, each short and capped (`MAX_BLASTS`), from the events of the close —
// a plant that exploded at the end of its life (`plantExploded`: a flash of fire and a dark plume that lingers over the
// ruin), a power line that sparked (`lineSparked`: a blue-white crackle at the top of its pylon) and a pipe that burst
// (`pipeBurst`: a fountain of water out of the ground).

import type { Scene } from '@babylonjs/core/scene';
import type { LocalFireReport } from '../core/contracts.ts';
import type { SimEvent, WorldChange } from '../core/events.ts';
import { hash32 } from '../core/rng.ts';
import type { TileRect } from '../core/types.ts';
import type { GameSession, Unsubscribe } from '../game/session.ts';
import { DiscBatch } from './discs.ts';
import type { SmokeEmitter } from './facility-markers.ts';
import type { SmokeKind } from './facility-status.ts';

/** How long a fire is shown, ms (real time: a month passes in seconds at speed 3). */
export const FIRE_MS = 6000;
/** Fires shown at once; the oldest gives way. At most one fire a month happens (GAME_DESIGN §3.4). */
export const MAX_FIRES = 2;
export const FLAMES = 10;
export const FIRE_SMOKE = 8;
/** Puffs of the largest plume (coal); the others have fewer (`PLUMES`). */
export const STACK_PUFFS = 7;
/** Stacks smoking at once (the first ones by building id). */
export const MAX_SMOKE_EMITTERS = 24;
/** Network incidents shown at once (explosions, sparks and bursts together); the oldest gives way. */
export const MAX_BLASTS = 8;
/** Discs of the largest incident (an explosion: flash and plume). */
export const BLAST_DISCS = 16;
/** How long each incident is shown, ms. */
export const BLAST_MS: Readonly<Record<BlastKind, number>> = { explosion: 7000, spark: 1400, burst: 3500 };
const CAPACITY = MAX_FIRES * (FLAMES + FIRE_SMOKE) + MAX_SMOKE_EMITTERS * STACK_PUFFS + MAX_BLASTS * BLAST_DISCS;
const FLAME_PERIOD = 520;
const SMOKE_PERIOD = 1700;
const STACK_PERIOD = 2600;

/**
 * The plume of each smoking kind: puffs, grey at the stack (rising to `grey + 0.18` as it thins), opacity, the
 * size it grows to and how high it rises in one period. The waste-to-energy plant keeps its proto-2 plume.
 */
export interface Plume {
  puffs: number;
  grey: number;
  alpha: number;
  size: number;
  rise: number;
  period: number;
}
export const PLUMES: Readonly<Record<SmokeKind, Plume>> = {
  waste_to_energy: { puffs: 5, grey: 0.72, alpha: 0.55, size: 1, rise: 0.9, period: STACK_PERIOD },
  coal_plant: { puffs: 7, grey: 0.42, alpha: 0.62, size: 1.7, rise: 1.5, period: 3200 },
  oil_plant: { puffs: 6, grey: 0.56, alpha: 0.55, size: 1.35, rise: 1.15, period: 2900 },
  gas_plant: { puffs: 4, grey: 0.9, alpha: 0.42, size: 0.9, rise: 0.8, period: 2300 },
};


export interface Fire {
  rect: TileRect;
  /** Building height (flames sit on its upper part). */
  height: number;
  outcome: LocalFireReport['outcome'];
  start: number;
  seed: number;
  /** Height of the ground under it (P5-01: the building's base on terrain); 0 when omitted. */
  base?: number;
}

export type BlastKind = 'explosion' | 'spark' | 'burst';
/** Which incident keeps its place when too many are shown: the explosion first, a spark last. */
const BLAST_RANK: Readonly<Record<BlastKind, number>> = { spark: 0, burst: 1, explosion: 2 };

/** A network incident being shown: where, when, and the footprint of an exploded plant. */
export interface Blast {
  kind: BlastKind;
  rect: TileRect;
  start: number;
  seed: number;
  /** Height of the ground under it (P5-01); 0 when omitted. */
  base?: number;
}

/** A disc to draw: position, radius and straight RGBA. */
export interface Disc {
  x: number;
  y: number;
  z: number;
  radius: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

function unit(seed: number, j: number, k: number): number {
  return hash32(0xf17e, seed, j, k) / 0x1_0000_0000;
}

/**
 * Strength of the flames over the fire's life τ ∈ [0, 1]: up in the first tenth, full until the fire
 * is put out (55%) or has gutted the building (70%), then out by 75% / 85%.
 */
export function flameStrength(outcome: Fire['outcome'], tau: number): number {
  const [hold, end] = outcome === 'extinguished' ? [0.55, 0.75] : [0.7, 0.85];
  if (tau <= 0 || tau >= end) return 0;
  if (tau < 0.1) return tau / 0.1;
  return tau <= hold ? 1 : 1 - (tau - hold) / (end - hold);
}

/** Smoke over the fire's life: grows with the flames and thins out by the end. */
export function smokeStrength(tau: number): number {
  if (tau <= 0 || tau >= 1) return 0;
  return Math.min(1, tau / 0.15) * Math.min(1, (1 - tau) / 0.3);
}

/** Discs of a fire at `now` (none before its start or after `FIRE_MS`). Pure. */
export function fireDiscs(fire: Fire, now: number): Disc[] {
  const out: Disc[] = [];
  const age = now - fire.start;
  const tau = age / FIRE_MS;
  if (tau < 0 || tau >= 1) return out;
  const { rect, height, seed } = fire;
  const side = Math.max(rect.w, rect.h);
  // Flames and smoke grow slower than the footprint: a 2×2 burns with more tongues, not huge ones.
  const scale = Math.sqrt(side);
  const cx = rect.x + rect.w / 2;
  const cz = rect.y + rect.h / 2;
  const flame = flameStrength(fire.outcome, tau);
  if (flame > 0) {
    for (let j = 0; j < FLAMES; j++) {
      const t = (age / FLAME_PERIOD + unit(seed, j, 0)) % 1;
      const ox = (unit(seed, j, 1) - 0.5) * 0.55 * side;
      const oz = (unit(seed, j, 2) - 0.5) * 0.55 * side;
      const base = height * (0.45 + 0.5 * unit(seed, j, 3));
      // Yellow at the root, orange, then red as the tongue rises and fades.
      out.push({
        x: cx + ox,
        y: base + t * 0.35 * scale,
        z: cz + oz,
        radius: (0.06 + 0.06 * (1 - t)) * scale * (0.6 + 0.4 * flame),
        r: 1,
        g: 0.85 - 0.55 * t,
        b: 0.3 - 0.25 * t,
        a: 0.95 * flame * (1 - t * t),
      });
    }
  }
  const smoke = smokeStrength(tau);
  if (smoke > 0) {
    const dark = fire.outcome === 'damaged' ? 1 : Math.max(0, 1 - Math.max(0, tau - 0.5) * 3);
    for (let j = 0; j < FIRE_SMOKE; j++) {
      const t = (age / SMOKE_PERIOD + unit(seed, j, 4)) % 1;
      const grey = 0.22 + 0.5 * (1 - dark) + 0.15 * t;
      out.push({
        x: cx + (unit(seed, j, 5) - 0.5) * 0.3 * side + t * 0.35,
        y: height + 0.1 + t * 1.3,
        z: cz + (unit(seed, j, 6) - 0.5) * 0.3 * side - t * 0.1,
        radius: (0.1 + 0.26 * t) * scale,
        r: grey,
        g: grey,
        b: grey * 0.97,
        a: 0.7 * smoke * (1 - t) * (0.6 + 0.4 * dark),
      });
    }
  }
  return out;
}

/** Height of a pylon's top, where a spark crackles (render/chunks/networks.ts `POLE_HEIGHT`). */
const SPARK_Y = 0.72;

/** Discs of a network incident at `now` (none outside its time). Pure. */
export function blastDiscs(blast: Blast, now: number): Disc[] {
  const out: Disc[] = [];
  const age = now - blast.start;
  const life = BLAST_MS[blast.kind];
  const tau = age / life;
  if (tau < 0 || tau >= 1) return out;
  const { rect, seed } = blast;
  const cx = rect.x + rect.w / 2;
  const cz = rect.y + rect.h / 2;
  if (blast.kind === 'explosion') {
    const side = Math.max(rect.w, rect.h);
    // The flash: a fireball swelling and fading in the first fifth.
    const flash = tau < 0.2 ? 1 - tau / 0.2 : 0;
    if (flash > 0) {
      for (let j = 0; j < 6; j++) {
        const a = unit(seed, j, 20) * Math.PI * 2;
        const d = unit(seed, j, 21) * 0.35 * side;
        out.push({
          x: cx + Math.cos(a) * d,
          y: 0.4 + unit(seed, j, 22) * 0.8 + (1 - flash) * 0.8,
          z: cz + Math.sin(a) * d,
          radius: (0.35 + 0.5 * (1 - flash)) * Math.sqrt(side),
          r: 1,
          g: 0.75 - 0.35 * (1 - flash),
          b: 0.25,
          a: 0.95 * flash,
        });
      }
    }
    // The plume: dark smoke rising over the ruin, thinning out.
    const smoke = Math.min(1, tau / 0.1) * (1 - tau);
    for (let j = 0; j < BLAST_DISCS - 6; j++) {
      const t = (age / 2400 + j / (BLAST_DISCS - 6)) % 1;
      const grey = 0.2 + 0.25 * t;
      out.push({
        x: cx + (unit(seed, j, 23) - 0.5) * 0.4 * side + t * 0.6,
        y: 0.5 + t * 2.4,
        z: cz + (unit(seed, j, 24) - 0.5) * 0.4 * side - t * 0.15,
        radius: (0.2 + 0.45 * t) * Math.sqrt(side),
        r: grey,
        g: grey,
        b: grey,
        a: 0.75 * smoke * (1 - t),
      });
    }
  } else if (blast.kind === 'spark') {
    // A crackle: small blue-white flashes jumping around the pylon top, flickering.
    for (let j = 0; j < 5; j++) {
      const flicker = unit(seed, j, Math.floor(age / 90)) > 0.45 ? 1 : 0;
      if (!flicker) continue;
      out.push({
        x: cx + (unit(seed, j, 25) - 0.5) * 0.35,
        y: SPARK_Y + (unit(seed, j, 26) - 0.5) * 0.15,
        z: cz + (unit(seed, j, 27) - 0.5) * 0.35,
        radius: 0.04 + 0.05 * unit(seed, j, 28),
        r: 0.85,
        g: 0.93,
        b: 1,
        a: 0.95 * (1 - tau),
      });
    }
  } else {
    // A fountain: water thrown up out of the ground and falling back, a puddle growing under it.
    const strength = Math.min(1, tau / 0.08) * (1 - Math.max(0, tau - 0.6) / 0.4);
    for (let j = 0; j < 10; j++) {
      const t = (age / 900 + j / 10) % 1;
      const a = unit(seed, j, 29) * Math.PI * 2;
      const d = 0.08 + 0.25 * t;
      out.push({
        x: cx + Math.cos(a) * d,
        y: 0.05 + 4 * 0.55 * t * (1 - t),
        z: cz + Math.sin(a) * d,
        radius: 0.05 + 0.04 * (1 - t),
        r: 0.55,
        g: 0.78,
        b: 1,
        a: 0.85 * strength * (1 - t * 0.6),
      });
    }
    out.push({ x: cx, y: 0.03, z: cz, radius: 0.2 + 0.25 * Math.min(1, tau * 2), r: 0.3, g: 0.45, b: 0.6, a: 0.55 * strength });
  }
  return out;
}

/** Smoke from a working stack in the plume of its kind (`PLUMES`), drifting with the wind (+X). Pure. */
export function stackDiscs(emitter: SmokeEmitter, now: number): Disc[] {
  const out: Disc[] = [];
  const p = PLUMES[emitter.kind];
  // Stacks of one building (gas has two) puff out of step.
  const seed = emitter.id * 7 + Math.round(emitter.x * 13);
  for (let j = 0; j < p.puffs; j++) {
    const t = (now / p.period + j / p.puffs + unit(seed, j, 7) * 0.1) % 1;
    const grey = Math.min(1, p.grey + 0.18 * t);
    out.push({
      x: emitter.x + t * 0.55 * p.size,
      y: emitter.y + 0.05 + t * p.rise,
      z: emitter.z - t * 0.12 * p.size,
      radius: (0.07 + 0.22 * t) * p.size,
      r: grey,
      g: grey,
      b: grey,
      a: p.alpha * (1 - t) * Math.min(1, t * 6),
    });
  }
  return out;
}

export type VfxSource = Pick<GameSession, 'state' | 'onChange' | 'onEvents'>;

export interface CityVfxOptions {
  /** Working waste-to-energy plants' stack tops (the facility markers know them). */
  emitters?: () => readonly SmokeEmitter[];
  /** Height of a building's mesh for the flames. */
  heightOf?: (id: number) => number;
  /** Height of the ground under a footprint (a building's base on terrain, P5-01); 0 without one. */
  baseOf?: (rect: TileRect) => number;
  now?: () => number;
}

export class CityVfx {
  readonly #discs: DiscBatch;
  readonly #session: VfxSource;
  readonly #emitters: () => readonly SmokeEmitter[];
  readonly #heightOf: (id: number) => number;
  readonly #baseOf: (rect: TileRect) => number;
  readonly #now: () => number;
  readonly #unsubscribe: Unsubscribe[];
  readonly #fires: Fire[] = [];
  readonly #blasts: Blast[] = [];
  #seq = 0;
  #started = 0;

  constructor(scene: Scene, session: VfxSource, options: CityVfxOptions = {}) {
    this.#session = session;
    this.#emitters = options.emitters ?? (() => []);
    this.#heightOf = options.heightOf ?? (() => 0.6);
    this.#baseOf = options.baseOf ?? (() => 0);
    this.#now = options.now ?? (() => performance.now());
    this.#discs = new DiscBatch(scene, 'city-vfx', CAPACITY);
    this.#unsubscribe = [session.onChange((c) => this.#onChange(c)), session.onEvents((e) => this.#onEvents(e))];
  }

  get host(): DiscBatch['host'] {
    return this.#discs.host;
  }

  /** Fires burning now. */
  get fires(): readonly Fire[] {
    return this.#fires;
  }

  /** Fires shown since start (e2e, debugging). */
  get started(): number {
    return this.#started;
  }

  /** Network incidents shown now (explosions, sparks, bursts). */
  get blasts(): readonly Blast[] {
    return this.#blasts;
  }

  /**
   * Shows a network incident over `rect` from `now`. Past `MAX_BLASTS` the oldest of the least important gives way —
   * a spark before a burst before an explosion — and a new one less important than all shown is not added: twenty
   * bursts of one close never hide the plant that blew up in it.
   */
  blast(kind: BlastKind, rect: TileRect, now = this.#now()): void {
    if (this.#blasts.length >= MAX_BLASTS) {
      let victim = -1;
      for (let i = 0; i < this.#blasts.length; i++) {
        const rank = BLAST_RANK[this.#blasts[i]!.kind];
        if (rank <= BLAST_RANK[kind] && (victim < 0 || rank < BLAST_RANK[this.#blasts[victim]!.kind])) victim = i;
      }
      if (victim < 0) return;
      this.#blasts.splice(victim, 1);
    }
    this.#blasts.push({ kind, rect: { ...rect }, start: now, seed: this.#seq++, base: this.#baseOf(rect) });
  }

  /** Shows a fire over a building's footprint from `now`. */
  ignite(rect: TileRect, height: number, outcome: Fire['outcome'], now = this.#now()): void {
    if (this.#fires.length >= MAX_FIRES) this.#fires.shift();
    this.#fires.push({ rect: { ...rect }, height, outcome, start: now, seed: this.#seq++, base: this.#baseOf(rect) });
    this.#started++;
  }

  /** Drops finished fires and writes the discs of fires and stacks. */
  update(now: number): void {
    let live = 0;
    for (const f of this.#fires) if (now - f.start < FIRE_MS) this.#fires[live++] = f;
    this.#fires.length = live;
    let alive = 0;
    for (const b of this.#blasts) if (now - b.start < BLAST_MS[b.kind]) this.#blasts[alive++] = b;
    this.#blasts.length = alive;
    let n = 0;
    const put = (d: Disc, base = 0): void => {
      if (n < CAPACITY) this.#discs.write(n++, d.x, d.y + base, d.z, d.radius, d.r, d.g, d.b, d.a);
    };
    for (const f of this.#fires) for (const d of fireDiscs(f, now)) put(d, f.base);
    for (const b of this.#blasts) for (const d of blastDiscs(b, now)) put(d, b.base);
    const emitters = this.#emitters();
    for (let k = 0; k < emitters.length && k < MAX_SMOKE_EMITTERS; k++) for (const d of stackDiscs(emitters[k]!, now)) put(d);
    this.#discs.commit(n);
  }

  dispose(): void {
    for (const off of this.#unsubscribe) off();
    this.#discs.dispose();
  }

  #onChange(change: WorldChange): void {
    if (change.full) {
      this.#fires.length = 0;
      this.#blasts.length = 0;
    }
  }

  #onEvents(events: SimEvent[]): void {
    const { width } = this.#session.state.world;
    const tileRect = (i: number): TileRect => ({ x: i % width, y: Math.floor(i / width), w: 1, h: 1 });
    for (const e of events) {
      if (e.kind === 'plantExploded') this.blast('explosion', e.rect);
      else if (e.kind === 'lineSparked') this.blast('spark', tileRect(e.tile));
      else if (e.kind === 'pipeBurst') this.blast('burst', tileRect(e.tile));
      if (e.kind !== 'localFire') continue;
      const b = this.#session.state.buildingIndex.get(e.fire.buildingId);
      if (!b) continue;
      this.ignite({ x: b.x, y: b.y, w: b.w, h: b.h }, this.#heightOf(b.id), e.fire.outcome);
    }
  }
}
