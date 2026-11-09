// SaveManager (T14): save, load, export and import of the session's game, autosave, and the choice
// of the first game at start-up (`?load=`, the autosave, or a new city). DOM-free: main.ts reports
// visibility, the HUD reaches it through the UI bridge, `__city.save/load` through the debug API.

import type { GameState } from '../core/state.ts';
import { AutosaveScheduler, type AutosaveReason, type AutosaveStash } from '../persistence/autosave.ts';
import { isSaveError, SaveError } from '../persistence/errors.ts';
import { exportFileName } from '../persistence/file-io.ts';
import { deserialize, saveFileText, serialize, type SaveFile } from '../persistence/format.ts';
import { AUTOSAVE_SLOT, checkSlotName, isSlotName, saveMetaOf, sortSaves, type SaveMeta } from '../persistence/slots.ts';
import type { SaveStore, SaveStoreKind } from '../persistence/store.ts';
import type { GameSession } from './session.ts';

/** `?load=fixture:<name>` and `__city.load('fixture:<name>')` read `fixtures/saves/<name>.json`. */
export const FIXTURE_PREFIX = 'fixture:';

export interface SaveSource {
  store: SaveStore;
  /** Reads a fixture (store.ts `loadFixture`); absent — fixtures are not available. */
  fixture?: (name: string) => Promise<unknown>;
  /** Synchronous copy of the autosave taken when the page was hidden (autosave.ts, `localStorageStash`). */
  stash?: AutosaveStash | null;
}

/** Reads and checks a saved game: a slot of the store or `fixture:<name>`. */
export async function readSavedGame(source: SaveSource, name: string): Promise<GameState> {
  if (name.startsWith(FIXTURE_PREFIX)) {
    const fixture = name.slice(FIXTURE_PREFIX.length);
    checkSlotName(fixture);
    if (!source.fixture) throw new SaveError('not_found', 'Fixtures are not available here');
    return deserialize(await source.fixture(fixture));
  }
  checkSlotName(name);
  return deserialize(await source.store.load(name));
}

export interface StartGame {
  state: GameState;
  /** Slot (or `fixture:<name>`) the game came from; `null` for a new city. */
  loadedFrom: string | null;
  /** The save that was tried (`?load=` or the autosave); `null` when a new city was asked for. */
  requested: string | null;
  /** Why the requested save could not be loaded (a new city started instead). */
  error: SaveError | null;
  /** The autosave came from the stash: its last write did not land before the page went away. */
  fromStash?: boolean;
}

/**
 * The stashed autosave, when it is newer than the stored one (the tab closed or reloaded before the
 * store's write landed). A stale or broken stash is dropped.
 */
function takeStash(stash: AutosaveStash | null, stored: SaveMeta | undefined): GameState | null {
  if (!stash) return null;
  try {
    const text = stash.read();
    if (text === null) return null;
    const data: unknown = JSON.parse(text);
    const savedAt = saveMetaOf(AUTOSAVE_SLOT, data).savedAt ?? '';
    if (!stored || savedAt > (stored.savedAt ?? '')) return deserialize(data);
  } catch {
    // Broken or blocked: the stored autosave (if any) is the answer.
  }
  try {
    stash.clear();
  } catch {
    // Storage blocked: nothing to clear.
  }
  return null;
}

/**
 * The first game of a page: `?load=<name>` or `?load=fixture:<name>`; else a new city when `?seed=` or
 * `?size=` ask for one; else the autosave, if there is one (a reload continues the game).
 */
export async function chooseStartGame(
  params: URLSearchParams,
  source: SaveSource,
  newGame: () => GameState,
): Promise<StartGame> {
  const requested = params.get('load');
  const name = requested ?? (params.has('seed') || params.has('size') ? null : AUTOSAVE_SLOT);
  if (name === null) return { state: newGame(), loadedFrom: null, requested: null, error: null };
  try {
    // Look before loading: a missing slot then costs no 404 (a console error) on every first start.
    if (!name.startsWith(FIXTURE_PREFIX) && isSlotName(name)) {
      const listed = await source.store.list().catch(() => null);
      const stored = listed?.find((meta) => meta.name === name);
      if (requested === null) {
        const stashed = takeStash(source.stash ?? null, stored);
        if (stashed) return { state: stashed, loadedFrom: name, requested: name, error: null, fromStash: true };
      }
      if (listed && !stored) throw new SaveError('not_found', `No save "${name}"`);
    }
    return { state: await readSavedGame(source, name), loadedFrom: name, requested: name, error: null };
  } catch (caught) {
    const error = isSaveError(caught) ? caught : new SaveError('storage', String(caught), { cause: caught });
    // No autosave yet is the normal first start, not an error.
    const silent = requested === null && error.code === 'not_found';
    return { state: newGame(), loadedFrom: null, requested: name, error: silent ? null : error };
  }
}

export interface SaveManagerOptions extends SaveSource {
  /** ISO time for `savedAt` (the core has no clock). */
  now: () => string;
  /** Real time in ms for the autosave pause; default `Date.now`. */
  clock?: () => number;
  /** A failed autosave (the game goes on). */
  onAutosaveError?: (error: unknown) => void;
  /** Turn autosave off (`?autosave=0`, tests); default on. */
  autosave?: boolean;
  /** How the page started: a failed `?load=` is shown by the Save / Load dialog. */
  startup?: Pick<StartGame, 'requested' | 'error' | 'fromStash'>;
}

/**
 * The session when the autosave slot last caught up with it: at the last autosave, or when a game was
 * loaded or created (nothing played yet, nothing to lose). Unchanged since — nothing to autosave.
 * Saving to a named slot does not count: the autosave slot still holds something else.
 */
interface SavePoint {
  state: GameState;
  tick: number;
  commands: number;
}

export class SaveManager {
  readonly #session: GameSession;
  readonly #options: SaveManagerOptions;
  readonly autosave: AutosaveScheduler;
  #point: SavePoint;
  #startupError: { name: string; error: SaveError } | null;

  constructor(session: GameSession, options: SaveManagerOptions) {
    this.#session = session;
    this.#options = options;
    this.#point = this.#current();
    const { startup } = options;
    this.#startupError = startup?.error && startup.requested !== null ? { name: startup.requested, error: startup.error } : null;
    this.autosave = new AutosaveScheduler({
      write: (reason) => this.#writeAutosave(reason),
      isDirty: () => this.isDirty,
      now: options.clock ?? (() => Date.now()),
      ...(options.onAutosaveError ? { onError: options.onAutosaveError } : {}),
    });
    this.autosave.enabled = options.autosave ?? true;
    session.onEvents((events) => {
      for (const e of events) if (e.kind === 'monthStarted') void this.autosave.monthPassed();
    });
    session.onChange((change) => {
      if (!change.full) return;
      // New city or load: autosave starts over and waits until the new game is actually played.
      this.#point = this.#current();
      this.autosave.reset();
    });
    // Started from the stash: put it into the store, where the save list and other tabs see it.
    if (startup?.fromStash) void this.#storeAutosave(this.#file()).catch((error: unknown) => options.onAutosaveError?.(error));
  }

  get mode(): SaveStoreKind {
    return this.#options.store.kind;
  }

  /** The save the page failed to start from, until the dialog has shown it. */
  get startupError(): { name: string; error: SaveError } | null {
    return this.#startupError;
  }

  dismissStartupError(): void {
    this.#startupError = null;
  }

  /** The game was played (ticks or commands) since the last autosave, load or new city. */
  get isDirty(): boolean {
    const now = this.#current();
    return now.state !== this.#point.state || now.tick !== this.#point.tick || now.commands !== this.#point.commands;
  }

  /** Saves, autosave first, then newest first. */
  async list(): Promise<SaveMeta[]> {
    return sortSaves(await this.#options.store.list());
  }

  /** Saves the current game to slot `name` (overwrites). */
  async save(name: string): Promise<SaveMeta> {
    checkSlotName(name);
    const file = this.#file();
    await this.#options.store.save(name, file);
    return saveMetaOf(name, file);
  }

  /** Loads slot `name` (or `fixture:<name>`) into the session. The current game is replaced. */
  async load(name: string): Promise<void> {
    this.replace(await readSavedGame(this.#options, name));
  }

  async remove(name: string): Promise<void> {
    checkSlotName(name);
    await this.#options.store.remove(name);
  }

  /** The current game as a file for download, and its file name. */
  exportFile(): { file: SaveFile; fileName: string } {
    const { state } = this.#session;
    return { file: this.#file(), fileName: exportFileName(state.meta.name, state.tick) };
  }

  /** Checks, migrates and loads save data from an imported file. Returns the city name. */
  importData(data: unknown): string {
    const state = deserialize(data);
    this.replace(state);
    return state.meta.name;
  }

  /** Replaces the session's game with a loaded one (listeners rebuild everything). */
  replace(state: GameState): void {
    this.#session.replaceState(state);
  }

  #file(): SaveFile {
    return serialize(this.#session.state, this.#options.now());
  }

  async #writeAutosave(reason: AutosaveReason): Promise<void> {
    const point = this.#current();
    const file = this.#file();
    // Hidden may mean closing or reloading: the async write below may never land, the stash will.
    if (reason === 'hidden') this.#stash((stash) => stash.write(saveFileText(file)));
    await this.#storeAutosave(file);
    this.#point = point;
  }

  async #storeAutosave(file: SaveFile): Promise<void> {
    await this.#options.store.save(AUTOSAVE_SLOT, file);
    this.#stash((stash) => stash.clear());
  }

  /** Best effort: a full or blocked localStorage only loses the stash. */
  #stash(action: (stash: AutosaveStash) => void): void {
    const { stash } = this.#options;
    if (!stash) return;
    try {
      action(stash);
    } catch {
      // Quota or blocked storage.
    }
  }

  #current(): SavePoint {
    const { state, commandLog } = this.#session;
    return { state, tick: state.tick, commands: commandLog.length };
  }
}
