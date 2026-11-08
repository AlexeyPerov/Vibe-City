import { describe, expect, it } from 'vitest';
import { FixedStepLoop, MAX_TICKS_PER_FRAME } from './loop.ts';

describe('FixedStepLoop', () => {
  it('runs 4 / 10 / 30 ticks per second at speeds 1 / 2 / 3', () => {
    for (const [speed, perSecond] of [
      [1, 4],
      [2, 10],
      [3, 30],
    ] as const) {
      const loop = new FixedStepLoop(speed);
      let ticks = 0;
      for (let frame = 0; frame < 60; frame++) ticks += loop.advance(1000 / 60);
      expect(ticks).toBe(perSecond);
    }
  });

  it('carries the remainder between frames', () => {
    const loop = new FixedStepLoop(1); // 250 ms per tick
    expect(loop.advance(200)).toBe(0);
    expect(loop.advance(100)).toBe(1);
    expect(loop.advance(200)).toBe(1);
  });

  it('does nothing while paused and forgets accumulated time on speed change', () => {
    const loop = new FixedStepLoop(0);
    expect(loop.advance(10_000)).toBe(0);
    loop.speed = 1;
    expect(loop.advance(200)).toBe(0);
    loop.speed = 2;
    expect(loop.advance(60)).toBe(0); // 200 ms from speed 1 were dropped
  });

  it('caps ticks per frame and drops the backlog', () => {
    const loop = new FixedStepLoop(3);
    expect(loop.advance(5_000)).toBe(MAX_TICKS_PER_FRAME);
    expect(loop.advance(1)).toBe(0);
  });

  it('ignores non-positive or non-finite time and rejects invalid speeds', () => {
    const loop = new FixedStepLoop(3);
    expect(loop.advance(-100)).toBe(0);
    expect(loop.advance(Number.NaN)).toBe(0);
    expect(() => (loop.speed = 4 as never)).toThrow(RangeError);
  });
});
