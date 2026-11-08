// Deterministic PRNG for the simulation and procedural generators (D-15).
// sfc32 with a plain serializable state; the only source of randomness in src/core and src/procgen.

/** sfc32 state: four uint32 words. Mutated in place by `next*`; JSON-serializable as is. */
export type RngState = [number, number, number, number];

const WARMUP_ROUNDS = 12;

/** Mixes a single uint32 (murmur3 finalizer). */
function mix32(x: number): number {
  let z = x >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

/**
 * Order-sensitive 32-bit hash of integers. Use it to turn structured keys
 * (e.g. building kind/level/variant) into a seed. Values are taken as uint32.
 */
export function hash32(...values: number[]): number {
  let h = 0x811c9dc5;
  for (const value of values) {
    h = mix32(h ^ mix32(value + 0x9e3779b9));
  }
  return h;
}

/** Fresh generator state for `seed` (taken as uint32). */
export function seedRng(seed: number): RngState {
  const s = seed >>> 0;
  const state: RngState = [mix32(s ^ 0x243f6a88), mix32(s ^ 0xb7e15162), mix32(s ^ 0x9e3779b9), s];
  for (let i = 0; i < WARMUP_ROUNDS; i++) nextU32(state);
  return state;
}

/** Independent copy of `rng`; advancing one does not affect the other. */
export function cloneRng(rng: RngState): RngState {
  return [rng[0], rng[1], rng[2], rng[3]];
}

/** Next uint32 in `[0, 2^32)`; advances `rng`. */
export function nextU32(rng: RngState): number {
  let [a, b, c, d] = rng;
  const t = (((a + b) | 0) + d) | 0;
  d = (d + 1) | 0;
  a = b ^ (b >>> 9);
  b = (c + (c << 3)) | 0;
  c = (c << 21) | (c >>> 11);
  c = (c + t) | 0;
  rng[0] = a >>> 0;
  rng[1] = b >>> 0;
  rng[2] = c >>> 0;
  rng[3] = d >>> 0;
  return t >>> 0;
}

/** Next float in `[0, 1)`; advances `rng`. */
export function nextFloat(rng: RngState): number {
  return nextU32(rng) / 0x1_0000_0000;
}

/** Next integer in `[0, n)`; `n` must be a positive integer. Advances `rng`. */
export function nextInt(rng: RngState, n: number): number {
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`nextInt: n must be a positive integer, got ${n}`);
  }
  return Math.floor(nextFloat(rng) * n);
}

/**
 * Generator derived from `seed` and `salts` without touching any existing state.
 * Procedural generators use it, e.g. `fork(worldSeed, buildingId, variant)`, so they
 * never advance the simulation RNG.
 */
export function fork(seed: number, ...salts: number[]): RngState {
  return seedRng(hash32(seed, ...salts));
}
