// hashState: a stable fingerprint of everything that defines the simulation's future.
// Two states with equal hashes evolve identically; used by determinism tests and save checks.

import type { GameState } from './state.ts';

/** Paths left out of the hash: set outside the core, or derived and not saved. */
const EXCLUDED_PATHS = new Set(['meta.createdAt', 'buildingIndex']);

const TAG = { undefined: 1, null: 2, false: 3, true: 4, number: 5, string: 6, array: 7, object: 8, typed: 9 };

/** Two independent 32-bit lanes (FNV-1a style multiply with different primes) → 64-bit hex. */
class Hasher {
  #a = 0x811c9dc5;
  #b = 0x9747b28c;
  readonly #f64 = new Float64Array(1);
  readonly #u32 = new Uint32Array(this.#f64.buffer);

  word(value: number): void {
    this.#a = Math.imul(this.#a ^ (value >>> 0), 0x01000193);
    this.#b = Math.imul(this.#b ^ (value >>> 0), 0x5bd1e995);
    this.#b ^= this.#b >>> 15;
  }

  number(value: number): void {
    this.#f64[0] = value === 0 ? 0 : value; // -0 → 0
    this.word(this.#u32[0] ?? 0);
    this.word(this.#u32[1] ?? 0);
  }

  string(value: string): void {
    this.word(value.length);
    for (let i = 0; i < value.length; i++) this.word(value.charCodeAt(i));
  }

  digest(): string {
    const a = Math.imul(this.#a ^ (this.#a >>> 16), 0x85ebca6b) >>> 0;
    const b = Math.imul(this.#b ^ (this.#b >>> 13), 0xc2b2ae35) >>> 0;
    return b.toString(16).padStart(8, '0') + a.toString(16).padStart(8, '0');
  }
}

function feed(h: Hasher, value: unknown, path: string): void {
  if (value === undefined) return h.word(TAG.undefined);
  if (value === null) return h.word(TAG.null);
  if (typeof value === 'boolean') return h.word(value ? TAG.true : TAG.false);
  if (typeof value === 'number') {
    h.word(TAG.number);
    return h.number(value);
  }
  if (typeof value === 'string') {
    h.word(TAG.string);
    return h.string(value);
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const arr = value as unknown as ArrayLike<number>;
    h.word(TAG.typed);
    h.string(value.constructor.name);
    h.word(arr.length);
    for (let i = 0; i < arr.length; i++) h.word(arr[i] ?? 0);
    return;
  }
  if (Array.isArray(value)) {
    h.word(TAG.array);
    h.word(value.length);
    value.forEach((item, i) => feed(h, item, `${path}[${i}]`));
    return;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    h.word(TAG.object);
    // Sorted keys: property insertion order must not matter.
    for (const key of Object.keys(value).sort()) {
      const childPath = path === '' ? key : `${path}.${key}`;
      if (EXCLUDED_PATHS.has(childPath)) continue;
      h.string(key);
      feed(h, (value as Record<string, unknown>)[key], childPath);
    }
    return;
  }
  throw new TypeError(`hashState: unsupported value at "${path}" (${Object.prototype.toString.call(value)})`);
}

/** 16 hex chars. Covers tick, RNG, all layers, buildings, economy, stats, flags, name and seed. */
export function hashState(state: GameState): string {
  const h = new Hasher();
  feed(h, state, '');
  return h.digest();
}
