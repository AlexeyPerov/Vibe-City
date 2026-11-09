// Typed arrays in JSON: `{ type: 'Uint16Array', base64 }` — the array's bytes (little-endian, as on
// every platform the game runs on) in strict base64. Used for world layers and building columns.

import { corrupted } from './errors.ts';

export const TYPED_ARRAYS = {
  Uint8Array,
  Int8Array,
  Uint16Array,
  Int16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
} as const;

export type TypedArrayName = keyof typeof TYPED_ARRAYS;
export type AnyTypedArray = InstanceType<(typeof TYPED_ARRAYS)[TypedArrayName]>;
type TypedArrayConstructor = (typeof TYPED_ARRAYS)[TypedArrayName];

export interface TypedBlob {
  type: TypedArrayName;
  base64: string;
}

const NAMES = Object.keys(TYPED_ARRAYS) as TypedArrayName[];
/** Characters per `String.fromCharCode` call (stays far below argument-count limits). */
const CHUNK = 0x2000;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

let littleEndian: boolean | null = null;

function assertLittleEndian(): void {
  littleEndian ??= new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if (!littleEndian) throw new Error('Saves need a little-endian platform');
}

export function isTypedArrayName(value: unknown): value is TypedArrayName {
  return typeof value === 'string' && (NAMES as string[]).includes(value);
}

/** Name of the constructor, matched by identity (minifiers do not rename built-ins, but be exact). */
export function typedArrayName(ctor: TypedArrayConstructor): TypedArrayName {
  const name = NAMES.find((n) => TYPED_ARRAYS[n] === ctor);
  if (!name) throw new TypeError('Unsupported typed array constructor');
  return name;
}

export function typedNameOf(array: ArrayBufferView): TypedArrayName | null {
  return NAMES.find((n) => array instanceof TYPED_ARRAYS[n]) ?? null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Strict base64 (padding required, no whitespace); anything else is a corrupted save. */
export function base64ToBytes(text: string, path: string): Uint8Array<ArrayBuffer> {
  if (text.length % 4 !== 0 || !BASE64_RE.test(text)) throw corrupted(`${path}: not valid base64`);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encodeTyped(array: AnyTypedArray): TypedBlob {
  const type = typedNameOf(array);
  if (!type) throw new TypeError('encodeTyped: not a supported typed array');
  assertLittleEndian();
  return { type, base64: bytesToBase64(new Uint8Array(array.buffer, array.byteOffset, array.byteLength)) };
}

export function isBlob(value: unknown): value is { type: unknown; base64: unknown } {
  return typeof value === 'object' && value !== null && 'type' in value && 'base64' in value;
}

/**
 * Decodes a blob written by `encodeTyped`. `expect` pins the array type and length (world layers);
 * a mismatch, bad base64 or a byte count that is not a whole number of elements is `corrupted`.
 */
export function decodeTyped(
  blob: unknown,
  path: string,
  expect: { type?: TypedArrayName; length?: number } = {},
): AnyTypedArray {
  if (!isBlob(blob) || !isTypedArrayName(blob.type) || typeof blob.base64 !== 'string') {
    throw corrupted(`${path}: expected { type, base64 }`);
  }
  if (expect.type !== undefined && blob.type !== expect.type) {
    throw corrupted(`${path}: expected ${expect.type}, got ${blob.type}`);
  }
  assertLittleEndian();
  const bytes = base64ToBytes(blob.base64, path);
  const Ctor = TYPED_ARRAYS[blob.type];
  if (bytes.length % Ctor.BYTES_PER_ELEMENT !== 0) throw corrupted(`${path}: ${bytes.length} bytes is not a whole ${blob.type}`);
  const array = new Ctor(bytes.buffer, 0, bytes.length / Ctor.BYTES_PER_ELEMENT);
  if (expect.length !== undefined && array.length !== expect.length) {
    throw corrupted(`${path}: expected ${expect.length} values, got ${array.length}`);
  }
  return array;
}
