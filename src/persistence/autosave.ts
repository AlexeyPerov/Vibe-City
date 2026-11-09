// Autosave policy (ARCHITECTURE §9): the `autosave` slot is written every 12 game months and when the
// tab is hidden (switched away, closed, reloaded), never more than once per 30 s of real time and only
// when the game changed since it was last saved or loaded. The scheduler knows nothing about the
// session or the DOM: the caller reports months and visibility and supplies `write`.

export const AUTOSAVE_EVERY_MONTHS = 12;
export const AUTOSAVE_MIN_INTERVAL_MS = 30_000;

export type AutosaveReason = 'months' | 'hidden';

export interface AutosaveOptions {
  /** Writes the current game to the autosave slot. */
  write: (reason: AutosaveReason) => Promise<void>;
  /** Whether the game differs from what was last saved or loaded. */
  isDirty: () => boolean;
  /** Real time in ms (monotonic). */
  now: () => number;
  /** A failed write (the game goes on; the next trigger tries again). */
  onError?: (error: unknown) => void;
  everyMonths?: number;
  minIntervalMs?: number;
}

export class AutosaveScheduler {
  readonly #options: AutosaveOptions;
  #months = 0;
  #lastWrite = Number.NEGATIVE_INFINITY;
  #writing: Promise<void> | null = null;
  #enabled = true;

  constructor(options: AutosaveOptions) {
    this.#options = options;
  }

  /** Months since the last autosave (or load, or new game). */
  get monthsSinceSave(): number {
    return this.#months;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  set enabled(value: boolean) {
    this.#enabled = value;
  }

  /** A game month ended. Every `everyMonths` months — once the 30 s pause allows it. */
  monthPassed(): Promise<boolean> {
    this.#months += 1;
    return this.#months >= (this.#options.everyMonths ?? AUTOSAVE_EVERY_MONTHS) ? this.#try('months') : Promise.resolve(false);
  }

  /** The page was hidden: save now if allowed. */
  hidden(): Promise<boolean> {
    return this.#try('hidden');
  }

  /** A new game or a load: its months start from zero. */
  reset(): void {
    this.#months = 0;
  }

  /** Resolves when a write in progress is done (tests, shutdown). */
  async settled(): Promise<void> {
    await this.#writing;
  }

  async #try(reason: AutosaveReason): Promise<boolean> {
    const { now, isDirty, write, onError } = this.#options;
    if (!this.#enabled || this.#writing) return false;
    if (now() - this.#lastWrite < (this.#options.minIntervalMs ?? AUTOSAVE_MIN_INTERVAL_MS)) return false;
    if (!isDirty()) {
      this.#months = 0;
      return false;
    }
    this.#lastWrite = now();
    this.#months = 0;
    const writing = write(reason);
    this.#writing = writing;
    try {
      await writing;
      return true;
    } catch (error) {
      onError?.(error);
      return false;
    } finally {
      this.#writing = null;
    }
  }
}

/**
 * A synchronous copy of the autosave made when the page is hidden. Closing or reloading the tab tears
 * the page down right after `visibilitychange`: IndexedDB aborts the transactions of an unloading
 * document and big `fetch` bodies are cancelled, while a `localStorage` write is already done. The
 * next start compares it with the stored autosave and takes the newer one; a stored autosave clears it.
 */
export interface AutosaveStash {
  write(text: string): void;
  read(): string | null;
  clear(): void;
}

export const AUTOSAVE_STASH_KEY = 'city-builder:autosave-stash';

/** The stash in `localStorage` (the browser's by default), or `null` where there is none or it is blocked. */
export function localStorageStash(given?: Storage): AutosaveStash | null {
  let storage: Storage | undefined = given;
  try {
    storage ??= globalThis.localStorage;
  } catch {
    return null; // access itself throws when site data is blocked
  }
  if (!storage) return null;
  const store = storage;
  return {
    write: (text) => store.setItem(AUTOSAVE_STASH_KEY, text),
    read: () => store.getItem(AUTOSAVE_STASH_KEY),
    clear: () => store.removeItem(AUTOSAVE_STASH_KEY),
  };
}
