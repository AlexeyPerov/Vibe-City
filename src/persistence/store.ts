// Where saves live (ARCHITECTURE §9, D-03): JSON files in `./saves/` under `npm run dev`, IndexedDB in
// the static build. Stores move whole save files; `format.ts` turns them into game states.

import { DevFsStore } from './dev-fs-store.ts';
import { SaveError } from './errors.ts';
import type { SaveFile } from './format.ts';
import { IndexedDbStore } from './indexeddb-store.ts';
import { checkSlotName, type SaveMeta } from './slots.ts';

/** `files` — the dev server's `saves/` folder; `browser` — IndexedDB of this browser. */
export type SaveStoreKind = 'files' | 'browser';

export interface SaveStore {
  readonly kind: SaveStoreKind;
  /** Every slot, unsorted (`sortSaves` orders them). */
  list(): Promise<SaveMeta[]>;
  /** The stored data as is (`deserialize` checks it); `not_found` for an empty slot. */
  load(name: string): Promise<unknown>;
  save(name: string, file: SaveFile): Promise<void>;
  /** `not_found` for an empty slot. */
  remove(name: string): Promise<void>;
}

export function getSaveStore(): SaveStore {
  return import.meta.env.DEV ? new DevFsStore() : new IndexedDbStore();
}

/** Fixtures (`fixtures/saves/<name>.json`): the dev middleware, or the build's copy next to the game. */
export function fixtureUrl(name: string): string {
  return import.meta.env.DEV ? `/__saves/fixtures/${name}` : `${import.meta.env.BASE_URL}fixtures/${name}.json`;
}

export async function loadFixture(name: string, fetchFn: typeof fetch = fetch): Promise<unknown> {
  checkSlotName(name);
  let response: Response;
  try {
    response = await fetchFn(fixtureUrl(name));
  } catch (error) {
    throw new SaveError('storage', `Could not fetch fixture "${name}"`, { cause: error });
  }
  if (response.status === 404) throw new SaveError('not_found', `No fixture "${name}"`);
  if (!response.ok) throw new SaveError('storage', `Fixture "${name}": HTTP ${response.status}`);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new SaveError('corrupted', `Fixture "${name}" is not valid JSON`);
  }
}
