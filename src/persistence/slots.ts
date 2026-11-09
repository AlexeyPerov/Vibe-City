// Save slots: names, limits and list metadata. Shared by the browser stores and the dev-server plugin
// (tools/vite-plugin-saves.ts), so it imports nothing heavy at runtime.

import { SaveError } from './errors.ts';
import type { SaveSummary } from './format.ts';

/** Slot names (D-03): they become file names in `saves/`, so nothing that could leave the folder. */
export const SLOT_NAME_RE = /^[a-z0-9_-]{1,64}$/;
export const SLOT_NAME_MAX = 64;
/** The slot autosave writes and a plain page load resumes. */
export const AUTOSAVE_SLOT = 'autosave';
/** Largest save accepted from a request body or an imported file. */
export const MAX_SAVE_BYTES = 5 * 1024 * 1024;

export function isSlotName(name: unknown): name is string {
  return typeof name === 'string' && SLOT_NAME_RE.test(name);
}

export function checkSlotName(name: string): void {
  if (!isSlotName(name)) {
    throw new SaveError('invalid_name', `Save names are 1–64 characters of a-z, 0-9, _ and -, got "${name}"`);
  }
}

/** A slot name from free text (`My City #2` → `my-city-2`); `''` when nothing usable is left. */
export function toSlotName(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLOT_NAME_MAX)
    .replace(/-+$/, '');
}

/** One row of a save list. Fields read from the file are `null` when it does not have them. */
export interface SaveMeta {
  /** Slot name. */
  name: string;
  /** City name. */
  city: string | null;
  /** ISO time of saving. */
  savedAt: string | null;
  version: number | null;
  summary: SaveSummary | null;
  /** Size of the file (dev files); `null` in browser storage. */
  bytes: number | null;
  /** The file is not a readable save (bad JSON, another format): it can only be deleted. */
  broken: boolean;
}

function field<T>(data: Record<string, unknown>, key: string, check: (v: unknown) => v is T): T | null {
  const value = data[key];
  return check(value) ? value : null;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isSummary(v: unknown): v is SaveSummary {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return ['tick', 'population', 'funds', 'mapWidth', 'mapHeight', 'buildings'].every((k) => isNumber(s[k]));
}

/** List metadata of slot `name` holding `data` (parsed JSON, or `undefined` if it did not parse). */
export function saveMetaOf(name: string, data: unknown, bytes: number | null = null): SaveMeta {
  const meta: SaveMeta = { name, city: null, savedAt: null, version: null, summary: null, bytes, broken: true };
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return meta;
  const file = data as Record<string, unknown>;
  if (file.format !== 'city-builder-save') return meta;
  const summary = field(file, 'summary', isSummary);
  return {
    ...meta,
    city: field(file, 'name', isString),
    savedAt: field(file, 'savedAt', isString),
    version: field(file, 'version', isNumber),
    summary: summary && { ...summary },
    broken: false,
  };
}

/** Autosave first, then the newest saves; equal times by name. */
export function sortSaves(list: readonly SaveMeta[]): SaveMeta[] {
  return [...list].sort((a, b) => {
    if ((a.name === AUTOSAVE_SLOT) !== (b.name === AUTOSAVE_SLOT)) return a.name === AUTOSAVE_SLOT ? -1 : 1;
    const byTime = (b.savedAt ?? '').localeCompare(a.savedAt ?? '');
    return byTime !== 0 ? byTime : a.name.localeCompare(b.name);
  });
}
