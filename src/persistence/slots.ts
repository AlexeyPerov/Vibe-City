// Save slots: names, limits and list metadata. Shared by the browser stores and the dev-server plugin
// (tools/vite-plugin-saves.ts), so it imports nothing heavy at runtime.

import { SaveError } from './errors.ts';
import { SAVE_VERSION, type SaveSummary } from './format.ts';

/** Slot names (D-03): they become file names in `saves/`, so nothing that could leave the folder. */
export const SLOT_NAME_RE = /^[a-z0-9_-]{1,64}$/;
export const SLOT_NAME_MAX = 64;
/** The slot autosave writes and a plain page load resumes. */
export const AUTOSAVE_SLOT = 'autosave';
/**
 * Slots of previous cities (P2-D57): New City, Load or Import keep a city with unsaved progress in one of
 * them before it is replaced; the newest few stay. The Save as field cannot take these names.
 */
export const PREVIOUS_SLOTS: readonly string[] = ['previous-1', 'previous-2', 'previous-3'];
/** Largest save accepted from a request body or an imported file. */
export const MAX_SAVE_BYTES = 5 * 1024 * 1024;

export function isSlotName(name: unknown): name is string {
  return typeof name === 'string' && SLOT_NAME_RE.test(name);
}

export function isPreviousSlot(name: string): boolean {
  return PREVIOUS_SLOTS.includes(name);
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
  /**
   * Which city the file holds, across all its saves (`cityIdOf`: map seed and founding time); `null` when
   * the file does not say. Quick save tells this city's save from another city's of the same name by it.
   */
  cityId: string | null;
  /** Size of the file (dev files); `null` in browser storage. */
  bytes: number | null;
  /** The file is not a readable save (bad JSON, another format): it can only be deleted. */
  broken: boolean;
  /**
   * A save of an older version (below `SAVE_VERSION`): this build does not read it (`outdated_format`,
   * DECISIONS proto-3 P3-D02), so the list offers only to delete it.
   */
  outdated: boolean;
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

/**
 * One city across its saves, renamed or not (UX review Low 2): its map seed and founding time
 * (`state.meta`, set when the city is created). `null` without a founding time (old test cities).
 */
export function cityIdOf(meta: { seed: number; createdAt: string }): string | null {
  return meta.createdAt ? `${meta.seed}@${meta.createdAt}` : null;
}

/** The city identity of a save file's state (`state.meta`), when the file has one. */
function fileCityId(file: Record<string, unknown>): string | null {
  const state = file.state;
  if (typeof state !== 'object' || state === null) return null;
  const meta = (state as Record<string, unknown>).meta;
  if (typeof meta !== 'object' || meta === null) return null;
  const { seed, createdAt } = meta as Record<string, unknown>;
  return isNumber(seed) && isString(createdAt) ? cityIdOf({ seed, createdAt }) : null;
}

/** List metadata of slot `name` holding `data` (parsed JSON, or `undefined` if it did not parse). */
export function saveMetaOf(name: string, data: unknown, bytes: number | null = null): SaveMeta {
  const meta: SaveMeta = { name, city: null, savedAt: null, version: null, summary: null, cityId: null, bytes, broken: true, outdated: false };
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return meta;
  const file = data as Record<string, unknown>;
  if (file.format !== 'city-builder-save') return meta;
  const summary = field(file, 'summary', isSummary);
  const version = field(file, 'version', isNumber);
  return {
    ...meta,
    city: field(file, 'name', isString),
    savedAt: field(file, 'savedAt', isString),
    version,
    summary: summary && { ...summary },
    cityId: fileCityId(file),
    broken: false,
    outdated: version !== null && version < SAVE_VERSION,
  };
}

/** Autosave first, then previous cities, then the other saves; newest first within each, equal times by name. */
export function sortSaves(list: readonly SaveMeta[]): SaveMeta[] {
  const group = (meta: SaveMeta): number => (meta.name === AUTOSAVE_SLOT ? 0 : isPreviousSlot(meta.name) ? 1 : 2);
  return [...list].sort((a, b) => {
    const byGroup = group(a) - group(b);
    if (byGroup !== 0) return byGroup;
    const byTime = (b.savedAt ?? '').localeCompare(a.savedAt ?? '');
    return byTime !== 0 ? byTime : a.name.localeCompare(b.name);
  });
}

/** Two rows of the same written file: a copy keeps the city, save time and date of the original. */
export function sameSave(a: SaveMeta, b: SaveMeta): boolean {
  return !a.broken && !b.broken && a.savedAt === b.savedAt && a.city === b.city && a.summary?.tick === b.summary?.tick;
}

/** Where the next kept city goes, and the previous city it overwrites there (`null`: nothing is lost). */
export interface PreviousSlotChoice {
  name: string;
  replaces: SaveMeta | null;
}

/**
 * The previous-city slot the next kept city goes to (P2-D57): `own` — the slot the city in play was loaded
 * from, while it still holds what it held then (its older copy gives way); else the first empty slot;
 * else the oldest one (an unreadable file first).
 */
export function nextPreviousSlot(
  list: readonly SaveMeta[],
  own: { name: string; savedAt: string | null } | null = null,
): PreviousSlotChoice {
  const slots = PREVIOUS_SLOTS.map((name) => ({ name, meta: list.find((m) => m.name === name) ?? null }));
  const mine = own ? slots.find((s) => s.name === own.name) : undefined;
  if (mine && (mine.meta === null || (!mine.meta.broken && mine.meta.savedAt === own?.savedAt))) return { name: mine.name, replaces: null };
  const empty = slots.find((s) => s.meta === null);
  if (empty) return { name: empty.name, replaces: null };
  const age = (meta: SaveMeta | null): string => (meta === null || meta.broken ? '' : (meta.savedAt ?? ''));
  const [oldest] = [...slots].sort((a, b) => age(a.meta).localeCompare(age(b.meta)) || a.name.localeCompare(b.name));
  return { name: oldest!.name, replaces: oldest!.meta };
}

/** Slots no player save takes: the autosave and the previous cities. */
export function isReservedSlot(name: string): boolean {
  return name === AUTOSAVE_SLOT || isPreviousSlot(name);
}

/** The slot of a city whose name leaves no letters or digits (`toSlotName` gives `''`). */
export const QUICK_SAVE_FALLBACK = 'city';

/** The city quick save writes: its name, identity (`cityIdOf`) and game day. */
export interface QuickSaveCity {
  name: string;
  cityId: string | null;
  tick: number;
}

/** `base`, then `base-2`, `base-3`…, each a slot name (the base shortened to fit the suffix). */
function numbered(base: string, k: number): string {
  if (k === 1) return base;
  const suffix = `-${k}`;
  return `${base.slice(0, SLOT_NAME_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/**
 * Where quick save (Ctrl+S / ⌘S, UX review Low 2) writes the city in play: `own` — the named slot it was
 * loaded from or last saved to in this page — whatever that slot holds (overwriting it is the point).
 * Without one, the slot named after the city (`toSlotName`, `city` when nothing is left) when it is free
 * or holds this very city (`cityId`) no further on in game time; else the first such of `name-2`,
 * `name-3`… Never the autosave or a previous-city slot, never another city's save, an unreadable file or
 * a later save of this city.
 */
export function quickSaveSlot(list: readonly SaveMeta[], city: QuickSaveCity, own: string | null = null): string {
  if (own !== null && isSlotName(own) && !isReservedSlot(own)) return own;
  const base = toSlotName(city.name) || QUICK_SAVE_FALLBACK;
  const byName = new Map(list.map((meta) => [meta.name, meta]));
  // A free name is among the first `list.length + 1` candidates that are not reserved.
  for (let k = 1; ; k++) {
    const name = numbered(base, k);
    if (isReservedSlot(name)) continue;
    const meta = byName.get(name);
    if (!meta) return name;
    const same = !meta.broken && city.cityId !== null && meta.cityId === city.cityId;
    if (same && (meta.summary?.tick ?? Number.POSITIVE_INFINITY) <= city.tick) return name;
  }
}
