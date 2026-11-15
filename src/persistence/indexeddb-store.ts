// Saves in the browser (static build, D-03): raw IndexedDB, database `city-builder`, object store
// `saves` with records `{ name, file }` keyed by the slot name. No dependencies (D-22).

import { SaveError } from './errors.ts';
import type { SaveFile } from './format.ts';
import { checkSlotName, saveMetaOf, type SaveMeta } from './slots.ts';
import type { SaveStore } from './store.ts';

export const DB_NAME = 'city-builder';
export const DB_VERSION = 1;
export const STORE_NAME = 'saves';

interface SaveRecord {
  name: string;
  file: SaveFile;
}

export interface IndexedDbStoreOptions {
  /** Tests use their own database. */
  dbName?: string;
  factory?: IDBFactory;
}

/** A failed request as a `storage` error; a full storage says so and what to do (P2-D62). */
export function storageError(what: string, cause: unknown): SaveError {
  if ((cause as { name?: unknown } | null)?.name === 'QuotaExceededError') {
    return new SaveError('storage', 'Browser storage is full: delete old saves or export the city to a file', { cause });
  }
  const reason = cause instanceof Error || cause instanceof DOMException ? `: ${cause.message}` : '';
  return new SaveError('storage', `Browser storage failed to ${what}${reason}`, { cause });
}

export class IndexedDbStore implements SaveStore {
  readonly kind = 'browser';
  readonly #dbName: string;
  readonly #factory: IDBFactory | null;
  #db: Promise<IDBDatabase> | null = null;

  constructor(options: IndexedDbStoreOptions = {}) {
    this.#dbName = options.dbName ?? DB_NAME;
    this.#factory = options.factory ?? (typeof indexedDB === 'undefined' ? null : indexedDB);
  }

  async list(): Promise<SaveMeta[]> {
    const records = await this.#run('readonly', 'list saves', (store) => store.getAll() as IDBRequest<SaveRecord[]>);
    return records.map((r) => saveMetaOf(r.name, r.file));
  }

  async load(name: string): Promise<unknown> {
    checkSlotName(name);
    const record = await this.#run('readonly', 'load', (store) => store.get(name) as IDBRequest<SaveRecord | undefined>);
    if (!record) throw new SaveError('not_found', `No save "${name}"`);
    return record.file;
  }

  async save(name: string, file: SaveFile): Promise<void> {
    checkSlotName(name);
    const record: SaveRecord = { name, file };
    await this.#run('readwrite', 'save', (store) => store.put(record));
  }

  async remove(name: string): Promise<void> {
    checkSlotName(name);
    const found = await this.#run('readwrite', 'delete', (store) => {
      const count = store.count(name);
      count.onsuccess = () => {
        if (count.result > 0) store.delete(name);
      };
      return count;
    });
    if (found === 0) throw new SaveError('not_found', `No save "${name}"`);
  }

  /** Closes the connection (tests deleting their database). */
  async close(): Promise<void> {
    const db = this.#db;
    this.#db = null;
    if (db) (await db.catch(() => null))?.close();
  }

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!this.#factory) {
        reject(new SaveError('storage', 'Browser storage (IndexedDB) is not available'));
        return;
      }
      let request: IDBOpenDBRequest;
      try {
        request = this.#factory.open(this.#dbName, DB_VERSION);
      } catch (error) {
        reject(storageError('open', error));
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'name' });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another tab upgrading the schema: let it, this tab reopens on its next call.
        db.onversionchange = () => {
          db.close();
          this.#db = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(storageError('open', request.error));
      request.onblocked = () => reject(new SaveError('storage', 'Browser storage is blocked by another tab'));
    });
    const opening = this.#db;
    opening.catch(() => {
      if (this.#db === opening) this.#db = null; // retry next time
    });
    return opening;
  }

  /** One request in its own transaction; resolves with its result once the transaction commits. */
  async #run<T>(mode: IDBTransactionMode, what: string, makeRequest: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.#open();
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      let request: IDBRequest<T>;
      try {
        tx = db.transaction(STORE_NAME, mode);
        request = makeRequest(tx.objectStore(STORE_NAME));
      } catch (error) {
        reject(storageError(what, error));
        return;
      }
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(storageError(what, tx.error ?? request.error));
      tx.onabort = () => reject(storageError(what, tx.error ?? new Error('aborted')));
    });
  }
}
