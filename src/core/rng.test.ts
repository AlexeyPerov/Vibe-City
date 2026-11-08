import { describe, expect, it } from 'vitest';
import { cloneRng, fork, hash32, nextFloat, nextInt, nextU32, seedRng } from './rng.ts';

function take(n: number, next: () => number): number[] {
  return Array.from({ length: n }, next);
}

describe('rng', () => {
  it('is pinned to known outputs (saves and replays depend on the exact sequence)', () => {
    const rng = seedRng(42);
    expect(take(3, () => nextU32(rng))).toEqual([2628514901, 4042391062, 1497448173]);
  });

  it('reproduces the same sequence for the same seed', () => {
    const a = seedRng(7);
    const b = seedRng(7);
    expect(take(100, () => nextU32(a))).toEqual(take(100, () => nextU32(b)));
  });

  it('gives different sequences for different seeds, including 0', () => {
    const a = seedRng(0);
    const b = seedRng(1);
    expect(take(8, () => nextU32(a))).not.toEqual(take(8, () => nextU32(b)));
  });

  it('keeps state as uint32 words that survive a JSON round trip', () => {
    const rng = seedRng(123);
    take(50, () => nextU32(rng));
    for (const word of rng) {
      expect(Number.isInteger(word) && word >= 0 && word <= 0xffffffff).toBe(true);
    }
    const restored = JSON.parse(JSON.stringify(rng)) as typeof rng;
    expect(take(10, () => nextU32(restored))).toEqual(take(10, () => nextU32(rng)));
  });

  it('clones independently', () => {
    const rng = seedRng(5);
    const copy = cloneRng(rng);
    nextU32(rng);
    expect(copy).not.toEqual(rng);
    expect(nextU32(copy)).toBe(nextU32(cloneRng(seedRng(5))));
  });

  it('nextFloat stays in [0, 1)', () => {
    const rng = seedRng(9);
    for (const value of take(10_000, () => nextFloat(rng))) {
      expect(value >= 0 && value < 1).toBe(true);
    }
  });

  it('nextInt covers [0, n) roughly uniformly', () => {
    const rng = seedRng(2024);
    const counts = new Array<number>(10).fill(0);
    for (let i = 0; i < 20_000; i++) {
      const value = nextInt(rng, 10);
      counts[value] = (counts[value] ?? 0) + 1;
    }
    for (const count of counts) {
      expect(count).toBeGreaterThan(1_800);
      expect(count).toBeLessThan(2_200);
    }
  });

  it('nextInt rejects a non-positive or fractional bound', () => {
    const rng = seedRng(1);
    expect(() => nextInt(rng, 0)).toThrow(RangeError);
    expect(() => nextInt(rng, 2.5)).toThrow(RangeError);
  });

  it('fork is a pure function of its inputs and does not advance other generators', () => {
    const main = seedRng(42);
    const reference = seedRng(42);
    nextU32(main);
    nextU32(reference);

    const forked = fork(42, 3, 1);
    expect(nextU32(main)).toBe(nextU32(reference));
    expect(fork(42, 3, 1)).toEqual(forked);
    expect(fork(42, 1, 3)).not.toEqual(forked);
    expect(fork(43, 3, 1)).not.toEqual(forked);
  });

  it('hash32 is order-sensitive and stable', () => {
    expect(hash32(1, 2)).toBe(3245155839);
    expect(hash32(2, 1)).not.toBe(hash32(1, 2));
    expect(hash32()).not.toBe(hash32(0));
  });
});
