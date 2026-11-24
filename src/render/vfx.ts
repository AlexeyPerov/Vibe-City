// Fire and smoke (P2-08, art/vfx.png): a local fire burns a few seconds over its building — flames
// on the upper floors, a smoke column — and ends as the simulation decided: put out (the flames die,
// light smoke thins) or burnt out (the building is already abandoned and charred, dark smoke lingers).
// A working waste-to-energy plant lets thin smoke out of its stack, and so do the working thermal power
// plants (P3-12), each its own plume: coal a dark heavy one, oil a grey one, gas a thin pale one of mostly
// steam. Purely visual and bounded: at most `MAX_FIRES` fires and `MAX_SMOKE_EMITTERS` stacks are drawn, as
// camera-facing discs of one batch.
// The outcome is the simulation's (`localFire` event); nothing here touches the state.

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
const CAPACITY = MAX_FIRES * (FLAMES + FIRE_SMOKE) + MAX_SMOKE_EMITTERS * STACK_PUFFS;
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
  now?: () => number;
}

export class CityVfx {
  readonly #discs: DiscBatch;
  readonly #session: VfxSource;
  readonly #emitters: () => readonly SmokeEmitter[];
  readonly #heightOf: (id: number) => number;
  readonly #now: () => number;
  readonly #unsubscribe: Unsubscribe[];
  readonly #fires: Fire[] = [];
  #seq = 0;
  #started = 0;

  constructor(scene: Scene, session: VfxSource, options: CityVfxOptions = {}) {
    this.#session = session;
    this.#emitters = options.emitters ?? (() => []);
    this.#heightOf = options.heightOf ?? (() => 0.6);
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

  /** Shows a fire over a building's footprint from `now`. */
  ignite(rect: TileRect, height: number, outcome: Fire['outcome'], now = this.#now()): void {
    if (this.#fires.length >= MAX_FIRES) this.#fires.shift();
    this.#fires.push({ rect: { ...rect }, height, outcome, start: now, seed: this.#seq++ });
    this.#started++;
  }

  /** Drops finished fires and writes the discs of fires and stacks. */
  update(now: number): void {
    let live = 0;
    for (const f of this.#fires) if (now - f.start < FIRE_MS) this.#fires[live++] = f;
    this.#fires.length = live;
    let n = 0;
    const put = (d: Disc): void => {
      if (n < CAPACITY) this.#discs.write(n++, d.x, d.y, d.z, d.radius, d.r, d.g, d.b, d.a);
    };
    for (const f of this.#fires) for (const d of fireDiscs(f, now)) put(d);
    const emitters = this.#emitters();
    for (let k = 0; k < emitters.length && k < MAX_SMOKE_EMITTERS; k++) for (const d of stackDiscs(emitters[k]!, now)) put(d);
    this.#discs.commit(n);
  }

  dispose(): void {
    for (const off of this.#unsubscribe) off();
    this.#discs.dispose();
  }

  #onChange(change: WorldChange): void {
    if (change.full) this.#fires.length = 0;
  }

  #onEvents(events: SimEvent[]): void {
    for (const e of events) {
      if (e.kind !== 'localFire') continue;
      const b = this.#session.state.buildingIndex.get(e.fire.buildingId);
      if (!b) continue;
      this.ignite({ x: b.x, y: b.y, w: b.w, h: b.h }, this.#heightOf(b.id), e.fire.outcome);
    }
  }
}
