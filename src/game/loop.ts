// Fixed-step timing: converts real elapsed time into simulation ticks. No DOM and no
// requestAnimationFrame here — the renderer (or a test, or a CLI) calls `advance(dtMs)`.

import { BALANCE } from '../core/config/balance.ts';

export type Speed = 0 | 1 | 2 | 3;

/** Upper bound of ticks per frame; when the frame budget is exceeded, game time slows down. */
export const MAX_TICKS_PER_FRAME = 8;

export function isSpeed(value: unknown): value is Speed {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export class FixedStepLoop {
  #speed: Speed;
  #accumulatorMs = 0;

  constructor(speed: Speed = 1) {
    this.#speed = speed;
  }

  get speed(): Speed {
    return this.#speed;
  }

  set speed(value: Speed) {
    if (!isSpeed(value)) throw new RangeError(`Speed must be 0..3, got ${String(value)}`);
    if (value !== this.#speed) this.#accumulatorMs = 0;
    this.#speed = value;
  }

  /** Accumulates `dtMs` of real time and returns how many ticks are due now. */
  advance(dtMs: number): number {
    const tps = BALANCE.time.ticksPerSecond[this.#speed];
    if (tps === 0 || !Number.isFinite(dtMs) || dtMs <= 0) return 0;
    const msPerTick = 1000 / tps;
    this.#accumulatorMs += dtMs;
    // Tolerance: 60 frames of 1000/60 ms sum to 999.99… ms and must still count as one second.
    const due = Math.floor((this.#accumulatorMs + 1e-6) / msPerTick);
    if (due > MAX_TICKS_PER_FRAME) {
      // Drop the backlog instead of spiralling: time slows down, frames do not.
      this.#accumulatorMs = 0;
      return MAX_TICKS_PER_FRAME;
    }
    this.#accumulatorMs -= due * msPerTick;
    return due;
  }
}
