// Plain-JSON helpers of the save format: a strict deep copy that refuses anything JSON would lose
// (a new non-serializable GameState field fails here, loudly, instead of vanishing from saves), and a
// shape check of loaded data against a template state.

import { corrupted } from './errors.ts';

export type JsonObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is JsonObject {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep copy of JSON data. Throws `TypeError` with the path for `undefined`, non-finite numbers, Maps,
 * Sets, typed arrays, class instances, functions: they do not survive `JSON.stringify` as they are.
 */
export function copyJson(value: unknown, path: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`serialize: non-finite number at "${path}"`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, i) => copyJson(item, `${path}[${i}]`));
  if (isPlainObject(value)) {
    const out: JsonObject = {};
    for (const key of Object.keys(value)) out[key] = copyJson(value[key], path === '' ? key : `${path}.${key}`);
    return out;
  }
  const kind = value === undefined ? 'undefined' : Object.prototype.toString.call(value);
  throw new TypeError(`serialize: "${path}" is ${kind}, which a JSON save cannot hold`);
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return isPlainObject(value) ? 'object' : typeof value;
}

/**
 * Checks that `value` has every field of `template` with the same JSON kind, recursively. Template
 * `null` accepts `null` or an object (e.g. `lastMonth`), an empty template object or array accepts any
 * content (dictionaries like `flags`, lists like `history`), a non-empty array checks every item against
 * its first item. A non-empty template object allows no other field (proto-3, P3-00: a v3 file holds
 * exactly the v3 state — a field an older format had, like the v2 `loan`, is not read). Throws `corrupted`
 * with the path.
 */
export function checkShape(template: unknown, value: unknown, path: string): void {
  const want = kindOf(template);
  const got = kindOf(value);
  if (want === 'null') {
    if (got !== 'null' && got !== 'object') throw corrupted(`${path}: expected an object or null, got ${got}`);
    return;
  }
  if (want !== got) throw corrupted(`${path}: expected ${want}, got ${got}`);
  if (want === 'number' && !Number.isFinite(value)) throw corrupted(`${path}: not a finite number`);
  if (want === 'array') {
    const first = (template as unknown[])[0];
    if (first !== undefined) (value as unknown[]).forEach((item, i) => checkShape(first, item, `${path}[${i}]`));
    return;
  }
  if (want === 'object') {
    const t = template as JsonObject;
    const v = value as JsonObject;
    const keys = Object.keys(t);
    for (const key of keys) {
      const child = path === '' ? key : `${path}.${key}`;
      if (!Object.hasOwn(v, key)) throw corrupted(`${child}: missing`);
      checkShape(t[key], v[key], child);
    }
    if (keys.length === 0) return;
    const extra = Object.keys(v).find((key) => !Object.hasOwn(t, key));
    if (extra !== undefined) throw corrupted(`${path === '' ? extra : `${path}.${extra}`}: not a field`);
  }
}

/** Equal JSON data, whatever the order of object keys (a decoded table row and a plain JSON report). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}
