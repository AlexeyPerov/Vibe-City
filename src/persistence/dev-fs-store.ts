// Saves as files through the dev server's `/__saves` middleware (tools/vite-plugin-saves.ts).

import { SaveError } from './errors.ts';
import { saveFileText, type SaveFile } from './format.ts';
import { checkSlotName, saveMetaOf, type SaveMeta } from './slots.ts';
import type { SaveStore } from './store.ts';

/**
 * Requests marked `keepalive` survive the page going away (autosave on closing the tab), but browsers
 * cap their bodies at 64 KiB in total; bigger saves go as normal requests.
 */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

export interface DevFsStoreOptions {
  base?: string;
  fetch?: typeof fetch;
}

export class DevFsStore implements SaveStore {
  readonly kind = 'files';
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor(options: DevFsStoreOptions = {}) {
    this.#base = options.base ?? '/__saves';
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async list(): Promise<SaveMeta[]> {
    const data = await this.#json(await this.#request('/', {}), 'the save list');
    if (!Array.isArray(data)) throw new SaveError('storage', 'The save list is not a list');
    return data.map((item: unknown) => {
      const meta = item as Partial<SaveMeta>;
      return typeof meta.name === 'string' ? (item as SaveMeta) : saveMetaOf('?', undefined);
    });
  }

  async load(name: string): Promise<unknown> {
    checkSlotName(name);
    const response = await this.#request(`/${name}`, {});
    if (response.status === 404) throw new SaveError('not_found', `No save "${name}"`);
    await this.#ok(response);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new SaveError('corrupted', `Save "${name}" is not valid JSON`);
    }
  }

  async save(name: string, file: SaveFile): Promise<void> {
    checkSlotName(name);
    const body = saveFileText(file);
    const keepalive = body.length <= KEEPALIVE_MAX_BYTES && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;
    await this.#ok(
      await this.#request(`/${name}`, { method: 'PUT', body, keepalive, headers: { 'Content-Type': 'application/json' } }),
    );
  }

  async remove(name: string): Promise<void> {
    checkSlotName(name);
    const response = await this.#request(`/${name}`, { method: 'DELETE' });
    if (response.status === 404) throw new SaveError('not_found', `No save "${name}"`);
    await this.#ok(response);
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(`${this.#base}${path}`, init);
    } catch (error) {
      throw new SaveError('storage', 'The dev server does not answer', { cause: error });
    }
  }

  async #ok(response: Response): Promise<void> {
    if (response.ok) return;
    const data = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
    if (data?.error === 'invalid_name') throw new SaveError('invalid_name', data.message ?? 'Bad save name');
    throw new SaveError('storage', data?.message ?? `HTTP ${response.status}`);
  }

  async #json(response: Response, what: string): Promise<unknown> {
    await this.#ok(response);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new SaveError('storage', `Could not read ${what}`);
    }
  }
}
