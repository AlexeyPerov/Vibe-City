// The memory of the "First steps" checklist in this browser (DECISIONS P2-D49): finished (every step done,
// or the panel closed) or not. A client setting in localStorage like the graphics (T18), never in a save.
// No imports: the e2e config gives its tests a returning player's browser with these values.

/** localStorage key: `FIRST_STEPS_DONE` once done or closed, absent otherwise. */
export const FIRST_STEPS_STORAGE_KEY = 'city-builder:first-steps';
export const FIRST_STEPS_DONE = 'done';

/** Where the memory lives: `localStorage` (or a stand-in in tests). */
export type FirstStepsStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The browser's localStorage, or `null` where there is none or it is blocked (private modes). */
export function browserFirstStepsStorage(): FirstStepsStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether this browser finished the checklist; an unreadable storage reads as not (the panel shows). */
export function loadFirstStepsFinished(storage: FirstStepsStorage | null): boolean {
  try {
    return storage?.getItem(FIRST_STEPS_STORAGE_KEY) === FIRST_STEPS_DONE;
  } catch {
    return false;
  }
}

/** Best effort: a full or blocked storage only forgets it (the panel may show again on the next visit). */
export function saveFirstStepsFinished(storage: FirstStepsStorage | null, finished: boolean): void {
  try {
    if (finished) storage?.setItem(FIRST_STEPS_STORAGE_KEY, FIRST_STEPS_DONE);
    else storage?.removeItem(FIRST_STEPS_STORAGE_KEY);
  } catch {
    // ignored
  }
}
