// SaveManager (T14): save, load, export and import of the session's game, autosave, and the choice
// of the first game at start-up (`?load=`, the autosave, or a new city). DOM-free: main.ts reports
// visibility, the HUD reaches it through the UI bridge, `__city.save/load` through the debug API.
// A city is never replaced with progress no save holds: New City, Load and Import keep it in a slot of
// previous cities first, and a page started on another city moves the autosave there before it first
// writes over it (P2-D57). Quick save (Ctrl+S / ⌘S) writes the city to its own named slot (P2-D62).

import type { GameState } from '../core/state.ts';
import { AutosaveScheduler, type AutosaveReason, type AutosaveStash } from '../persistence/autosave.ts';
import { isSaveError, SaveError } from '../persistence/errors.ts';
import { exportFileName } from '../persistence/file-io.ts';
import { deserialize, saveFileText, serialize, type SaveFile } from '../persistence/format.ts';
import {
  AUTOSAVE_SLOT,
  checkSlotName,
  cityIdOf,
  isPreviousSlot,
  isReservedSlot,
  isSlotName,
  nextPreviousSlot,
  quickSaveSlot,
  sameSave,
  saveMetaOf,
  sortSaves,
  type SaveMeta,
} from '../persistence/slots.ts';
import type { SaveStore, SaveStoreKind } from '../persistence/store.ts';
import type { GameSession } from './session.ts';

/** `?load=fixture:<name>` and `__city.load('fixture:<name>')` read `fixtures/saves/<name>.json`. */
export const FIXTURE_PREFIX = 'fixture:';

/** A slot a player's own save lives in: not a fixture, the autosave or a previous city (P2-D62). */
function isNamedSlot(name: string | null): name is string {
  return name !== null && !name.startsWith(FIXTURE_PREFIX) && isSlotName(name) && !isReservedSlot(name);
}

export interface SaveSource {
  store: SaveStore;
  /** Reads a fixture (store.ts `loadFixture`); absent — fixtures are not available. */
  fixture?: (name: string) => Promise<unknown>;
  /** Synchronous copy of the autosave taken when the page was hidden (autosave.ts, `localStorageStash`). */
  stash?: AutosaveStash | null;
}

/** Reads and checks a saved game: a slot of the store or `fixture:<name>`. */
export async function readSavedGame(source: SaveSource, name: string): Promise<GameState> {
  return (await readSaved(source, name)).state;
}

/** A checked saved game and the time it was saved (from the file; `null` when it has none). */
async function readSaved(source: SaveSource, name: string): Promise<{ state: GameState; savedAt: string | null }> {
  let data: unknown;
  if (name.startsWith(FIXTURE_PREFIX)) {
    const fixture = name.slice(FIXTURE_PREFIX.length);
    checkSlotName(fixture);
    if (!source.fixture) throw new SaveError('not_found', 'Fixtures are not available here');
    data = await source.fixture(fixture);
  } else {
    checkSlotName(name);
    data = await source.store.load(name);
  }
  return { state: deserialize(data), savedAt: saveMetaOf(name, data).savedAt };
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
  const name = requested ?? (params.has('seed') || params.has('size') || params.has('preset') ? null : AUTOSAVE_SLOT);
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
  /**
   * How the page started: a failed `?load=` is shown by the Save / Load dialog; where the first city came
   * from tells what keeps it and what the autosave slot holds (P2-D57).
   */
  startup?: Pick<StartGame, 'requested' | 'error' | 'fromStash' | 'loadedFrom'>;
}

/** New City, Load and Import (P2-D57). */
export interface ReplaceOptions {
  /** `false`: replace without keeping the current city — the player's choice after keeping it failed. */
  keep?: boolean;
}

/** What replacing the city in play would do with it now (P2-D57): the dialogs say it before. */
export type KeepPlan =
  /**
   * It is kept as a previous city: in `slot` (`null` while the save list is not known); `replaces` — the
   * previous city that slot holds now and loses (`null`: an empty slot or the city's own older copy).
   */
  | { kind: 'keep'; city: string; slot: string | null; replaces: SaveMeta | null }
  /** Nothing to keep: no progress since its save, load or import, or a new city nobody touched. */
  | { kind: 'saved' }
  /** It has progress, but autosave is off in this tab (`?autosave=0`): nothing is written. */
  | { kind: 'off' };

/** Keeping the current city failed: it was not replaced (`ReplaceOptions.keep: false` goes on without it). */
export class KeepError extends Error {
  /** The city that could not be kept. */
  readonly city: string;

  constructor(city: string, cause: unknown) {
    super(`Could not keep "${city}" as a previous city: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'KeepError';
    this.city = city;
  }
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

/**
 * The session when a save last held the city in play (P2-D57): loaded from a slot other than the
 * autosave, a fixture or a file, saved under a name, or created. The autosave slot does not count — the
 * next city writes over it. `ticks`: time alone is progress (not in a new city nobody touched yet);
 * `from`: the previous-city slot it was loaded from and what that slot held then.
 */
interface KeptPoint extends SavePoint {
  ticks: boolean;
  from: { name: string; savedAt: string | null } | null;
}

/**
 * What the autosave slot holds for this session (P2-D57): `session` — the city in play (continued from it,
 * or autosaved since); `kept` — nothing that would be lost (empty, or a replaced city a save holds);
 * `other` — maybe another city, its only copy (the page started on `?seed=`, `?size=` or `?load=`): it moves
 * to the previous cities before this session first writes the slot.
 */
type AutosaveSlot = 'session' | 'kept' | 'other';

/**
 * What keeps a city that comes into play: `saved` — its fixture or file; `named` — its named slot (quick
 * save writes there, P2-D62); `new` — nothing to keep until it is built in; `unkept` — nothing (the
 * autosave slot at most: loaded from it, or a previous city whose slot the replaced city took);
 * `previous` — the previous-city slot it was loaded from.
 */
type Origin = 'saved' | 'new' | 'unkept' | { named: string } | { previous: string; savedAt: string | null };

export class SaveManager {
  readonly #session: GameSession;
  readonly #options: SaveManagerOptions;
  readonly autosave: AutosaveScheduler;
  #point: SavePoint;
  #startupError: { name: string; error: SaveError } | null;
  /** `null`: no save holds the city in play — only the autosave slot or the page (P2-D57). */
  #kept: KeptPoint | null;
  #slot: AutosaveSlot;
  /** Moving the autosave slot's city to the previous cities; `#moveFailed` — wait for the next autosave. */
  #moving: Promise<void> | null = null;
  #moveFailed = false;
  /** Writes of previous cities, one after another (each picks its slot from the list it reads). */
  #previousQueue: Promise<unknown> = Promise.resolve();
  /**
   * The named slot of the city in play (P2-D62): the one it was loaded from or last saved to under a name
   * in this page; `null` — none (a new city, a fixture, a file, the autosave or a previous city).
   */
  #own: string | null;
  /** The quick save being written: a second press meanwhile is the same save. */
  #quick: Promise<SaveMeta> | null = null;

  constructor(session: GameSession, options: SaveManagerOptions) {
    this.#session = session;
    this.#options = options;
    this.#point = this.#current();
    const { startup } = options;
    this.#startupError = startup?.error && startup.requested !== null ? { name: startup.requested, error: startup.error } : null;
    const from = startup?.loadedFrom ?? null;
    this.#kept = from === AUTOSAVE_SLOT ? null : { ...this.#point, ticks: from !== null, from: null };
    this.#own = isNamedSlot(from) ? from : null;
    // A plain start that found no autosave: nothing in the slot to lose.
    const noAutosave = startup?.requested === AUTOSAVE_SLOT && from === null && startup.error === null;
    this.#slot = from === AUTOSAVE_SLOT ? 'session' : noAutosave ? 'kept' : 'other';
    this.autosave = new AutosaveScheduler({
      write: (reason) => this.#writeAutosave(reason),
      isDirty: () => this.isDirty,
      now: options.clock ?? (() => Date.now()),
      ...(options.onAutosaveError ? { onError: options.onAutosaveError } : {}),
    });
    this.autosave.enabled = options.autosave ?? true;
    session.onEvents((events) => {
      for (const e of events) if (e.kind === 'monthStarted') void this.autosave.monthPassed();
      this.#noteProgress();
    });
    session.onChange((change) => {
      if (!change.full) {
        this.#noteProgress();
        return;
      }
      // New city or load: autosave starts over and waits until the new game is actually played.
      this.#point = this.#current();
      this.autosave.reset();
      // The replaced city in the slot was kept just now, or a save holds it (or the player let it go).
      if (this.#slot === 'session') this.#slot = 'kept';
      this.#kept = { ...this.#point, ticks: true, from: null }; // `#replace` says what keeps it
      this.#own = null; // and which named slot is its own
    });
    // Started from the stash: put it into the store, where the save list and other tabs see it.
    if (startup?.fromStash && this.autosave.enabled) {
      void this.#storeAutosave(this.#file()).catch((error: unknown) => options.onAutosaveError?.(error));
    }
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

  /**
   * Replacing the city now would lose progress that no save holds (P2-D57): it was played (or, in a new
   * city, built in) since it was saved, loaded or imported, or its only copy is the autosave slot.
   */
  get needsKeeping(): boolean {
    const kept = this.#kept;
    if (kept === null) return true;
    const now = this.#current();
    return now.state !== kept.state || now.commands !== kept.commands || (kept.ticks && now.tick !== kept.tick);
  }

  /** What New City, Load or Import would do with the current city; `list` — the saves, for the slot. */
  keepPlan(list: readonly SaveMeta[] | null = null): KeepPlan {
    if (!this.needsKeeping) return { kind: 'saved' };
    if (!this.autosave.enabled) return { kind: 'off' };
    const city = this.#session.state.meta.name;
    if (!list) return { kind: 'keep', city, slot: null, replaces: null };
    const { name, replaces } = nextPreviousSlot(list, this.#kept?.from ?? null);
    return { kind: 'keep', city, slot: name, replaces };
  }

  /** Saves: autosave first, then previous cities, then the others, newest first. */
  async list(): Promise<SaveMeta[]> {
    return sortSaves(await this.#options.store.list());
  }

  /** Saves the current game to slot `name` (overwrites). The slots of previous cities are not for this. */
  async save(name: string): Promise<SaveMeta> {
    checkSlotName(name);
    if (isPreviousSlot(name)) throw new SaveError('invalid_name', `"${name}" is kept for previous cities`);
    return this.#writeNamed(name, this.#current(), this.#session.cityKey, this.#file());
  }

  /**
   * The slot quick save would write now (P2-D62): the city's own named slot, else the one named after it
   * in `list` (`quickSaveSlot`). The Save / Load dialog offers it in its name field.
   */
  quickSlot(list: readonly SaveMeta[]): string {
    return quickSaveSlot(list, this.#quickCity(), this.#own);
  }

  /**
   * Quick save (Ctrl+S / ⌘S, P2-D62): the city as it is now, without a dialog and without stopping the
   * clock, to its own named slot (overwritten), else to the slot `quickSlot` picks from the save list.
   * From then on that slot is its own and nothing needs keeping. Works with autosave off too — it is the
   * player's own act, like Save in the dialog. A failed write rejects and changes nothing: the city stays.
   */
  quickSave(): Promise<SaveMeta> {
    this.#quick ??= this.#quickSave().finally(() => {
      this.#quick = null;
    });
    return this.#quick;
  }

  async #quickSave(): Promise<SaveMeta> {
    // The city as it was when the key was pressed: the list is read first, the clock goes on meanwhile.
    const point = this.#current();
    const city = this.#session.cityKey;
    const file = this.#file();
    const target = this.#quickCity();
    const name = this.#own ?? quickSaveSlot(await this.#options.store.list(), target);
    return this.#writeNamed(name, point, city, file);
  }

  #quickCity(): { name: string; cityId: string | null; tick: number } {
    const { meta, tick } = this.#session.state;
    return { name: meta.name, cityId: cityIdOf(meta), tick };
  }

  /** Writes `file` (the city `city` at `point`) to `name`; if that city is still in play, the save holds it. */
  async #writeNamed(name: string, point: SavePoint, city: number, file: SaveFile): Promise<SaveMeta> {
    await this.#options.store.save(name, file);
    if (this.#session.cityKey === city) {
      if (name === AUTOSAVE_SLOT) {
        this.#point = point;
        this.#slot = 'session';
      } else {
        this.#kept = { ...point, ticks: true, from: null };
        this.#own = name;
      }
    }
    return saveMetaOf(name, file);
  }

  /**
   * Loads slot `name` (or `fixture:<name>`) into the session in place of the current game, which is kept
   * as a previous city first when it needs it — loading a previous city, the two swap places and the
   * loaded one is autosaved. Resolves with the slot the current city went to (`null`: nothing to keep).
   * A save that does not read changes nothing.
   */
  async load(name: string, options: ReplaceOptions = {}): Promise<SaveMeta | null> {
    const { state, savedAt } = await readSaved(this.#options, name);
    if (!isPreviousSlot(name)) {
      const origin: Origin = name === AUTOSAVE_SLOT ? 'unkept' : isNamedSlot(name) ? { named: name } : 'saved';
      return this.#replaceKeeping(state, origin, options);
    }
    const stays: Origin = { previous: name, savedAt };
    if (!this.#mustKeep(options)) return this.#replaceKeeping(state, stays, options);
    // A previous city loaded: the current one goes back to its own slot, or takes the loaded one's — no
    // other previous city is lost. Swapped, the loaded city goes to the autosave at once: its slot no
    // longer holds it, and closing the tab must not lose it.
    const city = this.#session.state.meta.name;
    const kept = await this.#keepCurrent(name).catch((error: unknown) => {
      throw new KeepError(city, error);
    });
    const swapped = kept.name === name;
    this.#replace(state, swapped ? 'unkept' : stays);
    if (swapped) await this.#writeAutosave('months').catch((error: unknown) => this.#options.onAutosaveError?.(error));
    return kept;
  }

  /** A new city in place of the current one, kept first when it needs it (as `load`). */
  newCity(state: GameState, options: ReplaceOptions = {}): Promise<SaveMeta | null> {
    return this.#replaceKeeping(state, 'new', options);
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

  /** Checks, migrates and loads save data from an imported file in place of the current game (as `load`). */
  importData(data: unknown, options: ReplaceOptions = {}): Promise<SaveMeta | null> {
    let state: GameState;
    try {
      state = deserialize(data);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#replaceKeeping(state, 'saved', options);
  }

  #file(): SaveFile {
    return serialize(this.#session.state, this.#options.now());
  }

  #mustKeep(options: ReplaceOptions): boolean {
    return options.keep !== false && this.autosave.enabled && this.needsKeeping;
  }

  /**
   * Keeps the current city when it needs it (in the next previous-city slot), then puts `state` in play.
   * Nothing to keep: replaced at once, before the promise resolves.
   */
  #replaceKeeping(state: GameState, origin: Origin, options: ReplaceOptions): Promise<SaveMeta | null> {
    if (!this.#mustKeep(options)) {
      this.#replace(state, origin);
      return Promise.resolve(null);
    }
    const city = this.#session.state.meta.name;
    return this.#keepCurrent().then(
      (kept) => {
        this.#replace(state, origin);
        return kept;
      },
      (error: unknown) => {
        throw new KeepError(city, error);
      },
    );
  }

  #replace(state: GameState, origin: Origin): void {
    this.#session.replaceState(state);
    if (origin === 'saved') return; // the change listener's default: a fixture or file holds it, no slot
    if (origin === 'unkept') {
      this.#kept = null;
    } else if (origin === 'new') {
      this.#kept = { ...this.#current(), ticks: false, from: null };
    } else if ('named' in origin) {
      this.#own = origin.named; // its save holds it (the listener's default) and is its own slot
    } else {
      this.#kept = { ...this.#current(), ticks: true, from: { name: origin.previous, savedAt: origin.savedAt } };
    }
  }

  /**
   * Writes the city in play as it is now to the next previous-city slot; with `swap` (a previous city
   * being loaded) to its own slot if it still has one, else to `swap`.
   */
  #keepCurrent(swap?: string): Promise<SaveMeta> {
    const file = this.#file();
    const own = this.#kept?.from ?? null;
    return this.#queuePrevious(async () => {
      const next = nextPreviousSlot(await this.#options.store.list(), own).name;
      const name = swap === undefined || (own !== null && own.name !== swap && next === own.name) ? next : swap;
      await this.#options.store.save(name, file);
      return saveMetaOf(name, file);
    });
  }

  #queuePrevious<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#previousQueue.then(task, task);
    this.#previousQueue = run.catch(() => undefined);
    return run;
  }

  /** The city was played: a page started on another city moves the autosave slot's city now, while it can. */
  #noteProgress(): void {
    if (this.#slot !== 'other' || this.#moving || this.#moveFailed || !this.autosave.enabled || !this.isDirty) return;
    this.#startMove().catch((error: unknown) => {
      this.#moveFailed = true;
      this.#options.onAutosaveError?.(error);
    });
  }

  #startMove(): Promise<void> {
    this.#moving ??= this.#moveAutosave().finally(() => {
      this.#moving = null;
    });
    return this.#moving;
  }

  /**
   * Copies the autosave slot's city (or its stash, when newer) as it is to a previous-city slot, unless one
   * holds that very file already; then the slot is free to write over.
   */
  #moveAutosave(): Promise<void> {
    return this.#queuePrevious(async () => {
      if (this.#slot !== 'other') return;
      const { store } = this.#options;
      const list = await store.list();
      const stored = list.find((m) => m.name === AUTOSAVE_SLOT && !m.broken);
      let data: unknown = this.#stashedAutosave();
      let meta = data === undefined ? null : saveMetaOf(AUTOSAVE_SLOT, data);
      if (meta && stored && (meta.savedAt ?? '') <= (stored.savedAt ?? '')) meta = null;
      if (!meta && stored) {
        data = await store.load(AUTOSAVE_SLOT);
        meta = saveMetaOf(AUTOSAVE_SLOT, data);
      }
      if (meta && !meta.broken && !list.some((m) => isPreviousSlot(m.name) && sameSave(m, meta))) {
        await store.save(nextPreviousSlot(list).name, data as SaveFile);
      }
      this.#slot = 'kept';
      this.#moveFailed = false;
    });
  }

  /** The stashed autosave as parsed JSON; `undefined` when there is none or it does not read. */
  #stashedAutosave(): unknown {
    try {
      const text = this.#options.stash?.read() ?? null;
      return text === null ? undefined : (JSON.parse(text) as unknown);
    } catch {
      return undefined;
    }
  }

  async #writeAutosave(reason: AutosaveReason): Promise<void> {
    const city = this.#session.cityKey;
    // Another city's autosave is moved first (P2-D57); only then may the stash and the slot take this one.
    if (this.#slot === 'other') {
      await this.#startMove();
      if (this.#session.cityKey !== city) return; // replaced meanwhile: the new city has nothing to write yet
    }
    const point = this.#current();
    const file = this.#file();
    // Hidden may mean closing or reloading: the async write below may never land, the stash will.
    if (reason === 'hidden') this.#stash((stash) => stash.write(saveFileText(file)));
    await this.#storeAutosave(file);
    if (this.#session.cityKey !== city) {
      this.#slot = 'kept'; // it holds the city replaced meanwhile, which was kept (or let go) then
      return;
    }
    this.#point = point;
    this.#slot = 'session';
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
