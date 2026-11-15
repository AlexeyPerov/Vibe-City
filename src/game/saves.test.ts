import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { createNewGame, type GameState } from '../core/state.ts';
import { AUTOSAVE_MIN_INTERVAL_MS, type AutosaveStash } from '../persistence/autosave.ts';
import { isSaveError, SaveError } from '../persistence/errors.ts';
import { deserialize, serialize, type SaveFile } from '../persistence/format.ts';
import { isPreviousSlot, saveMetaOf, type SaveMeta } from '../persistence/slots.ts';
import type { SaveStore } from '../persistence/store.ts';
import { grownTown, road } from '../persistence/test-cities.ts';
import { chooseStartGame, KeepError, SaveManager, type SaveManagerOptions } from './saves.ts';
import { GameSession } from './session.ts';

/** IndexedDB-like store in memory (keeps what it was given, like structured clone would). */
class MemoryStore implements SaveStore {
  readonly kind = 'browser';
  readonly files = new Map<string, SaveFile>();
  writes: string[] = [];

  async list(): Promise<SaveMeta[]> {
    return [...this.files].map(([name, file]) => saveMetaOf(name, file));
  }

  async load(name: string): Promise<unknown> {
    const file = this.files.get(name);
    if (!file) throw new SaveError('not_found', name);
    return structuredClone(file);
  }

  async save(name: string, file: SaveFile): Promise<void> {
    this.writes.push(name);
    this.files.set(name, structuredClone(file));
  }

  async remove(name: string): Promise<void> {
    if (!this.files.delete(name)) throw new SaveError('not_found', name);
  }
}

const NOW = '2026-11-09T12:00:00.000Z';

function setup(state = createNewGame({ seed: 5, size: 32 })) {
  const store = new MemoryStore();
  const fixtures = new Map<string, unknown>();
  const session = new GameSession(state, { speed: 1 });
  const clock = { ms: 0 };
  const saves = new SaveManager(session, {
    store,
    fixture: async (name) => {
      if (!fixtures.has(name)) throw new SaveError('not_found', name);
      return fixtures.get(name);
    },
    now: () => NOW,
    clock: () => clock.ms,
  });
  return { store, fixtures, session, saves, clock };
}

describe('SaveManager', () => {
  it('save → load restores the same game in the session and drops the command log', async () => {
    const { session, saves, store } = setup(grownTown(100));
    const before = hashState(session.state);
    const meta = await saves.save('first');
    expect(meta).toMatchObject({ name: 'first', city: 'Savefield', savedAt: NOW });
    session.dispatch({ type: 'setTaxRate', zone: 'R', rate: 3 });
    session.step(50);
    expect(hashState(session.state)).not.toBe(before);
    await saves.load('first'); // the played city is kept as a previous city first (P2-D57)
    expect(hashState(session.state)).toBe(before);
    expect(session.commandLog).toEqual([]);
    expect((await saves.list()).map((m) => m.name)).toEqual(['previous-1', 'first']);
    await saves.remove('first');
    await saves.remove('previous-1');
    expect(store.files.size).toBe(0);
  });

  it('loads fixtures, refuses bad names, reports missing slots', async () => {
    const { saves, fixtures, session } = setup();
    const town = grownTown(40);
    fixtures.set('demo', JSON.parse(JSON.stringify(serialize(town, NOW))));
    await saves.load('fixture:demo');
    expect(hashState(session.state)).toBe(hashState(town));
    for (const [name, code] of [
      ['nope', 'not_found'],
      ['fixture:none', 'not_found'],
      ['Bad Name', 'invalid_name'],
      ['fixture:../x', 'invalid_name'],
    ] as const) {
      const error = await saves.load(name).catch((e: unknown) => e);
      expect(isSaveError(error, code), `${name}: ${String(error)}`).toBe(true);
    }
    await expect(saves.save('../x')).rejects.toThrow(/Save names/);
  });

  it('export names the file after the city and game date; import checks and loads the data', async () => {
    const { saves, session } = setup(grownTown(375));
    const { file, fileName } = saves.exportFile();
    expect(fileName).toBe('savefield-2001-01-16.citysave.json');
    const hash = hashState(session.state);
    session.replaceState(createNewGame({ seed: 9, size: 32 }));
    expect(await saves.importData(JSON.parse(JSON.stringify(file)))).toBeNull(); // nothing to keep
    expect(session.state.meta.name).toBe('Savefield');
    expect(hashState(session.state)).toBe(hash);
    await expect(saves.importData({ hello: 'world' })).rejects.toThrow(/Not a City Builder save/);
  });

  it('a refused file leaves the current city in the session: corrupted, unknown or newer saves (P2-07)', async () => {
    const { saves, session, store } = setup(grownTown(375));
    const current = session.state;
    const hash = hashState(current);
    const good = JSON.parse(JSON.stringify(serialize(grownTown(400), NOW))) as Record<string, any>;
    const broken = structuredClone(good);
    broken.state.economy.ledger.capitalOutflows += 7; // the ledger no longer explains the funds
    const future = { ...structuredClone(good), version: 3 };
    for (const [data, code] of [
      [broken, 'corrupted'],
      [{ format: 'city-builder-save', version: 0, state: {} }, 'unknown_format'],
      [future, 'future_version'],
      [{ hello: 'world' }, 'unknown_format'],
    ] as const) {
      const error = await saves.importData(data).catch((caught: unknown) => caught);
      expect(isSaveError(error, code), String(error)).toBe(true);
      expect(session.state).toBe(current);
      expect(hashState(session.state)).toBe(hash);
    }
    await store.save('broken', broken as SaveFile);
    session.step(5); // progress to keep: a refused file must not write a previous city either
    const played = session.state;
    await expect(saves.load('broken')).rejects.toThrow(/ledger/);
    expect(session.state).toBe(played);
    expect(store.writes).toEqual(['broken']);
  });

  it('imports a first-prototype (v1) file as a v2 city with the adaptation; its v2 save keeps it (P2-07)', async () => {
    const { saves, session } = setup();
    const v1 = JSON.parse(readFileSync(new URL('../../fixtures/saves/legacy/golden-v1-midmonth.json', import.meta.url), 'utf8')) as unknown;
    await saves.importData(v1);
    expect(session.state.meta.name).toBe('Fixture Falls');
    expect(session.state).toMatchObject({ version: 2, tick: 400, adaptation: { startTick: 390, endTick: 1110 } });
    const { file } = saves.exportFile();
    expect(file).toMatchObject({ version: 2, state: { version: 2, adaptation: { startTick: 390, endTick: 1110 } } });
    session.step(45);
    await saves.save('migrated');
    await saves.load('migrated');
    expect(session.state).toMatchObject({ tick: 445, adaptation: { startTick: 390, endTick: 1110 } });
  });

  it('autosaves every 12 months and on hide, only after the game was played, at most every 30 s', async () => {
    const { saves, session, store, clock } = setup();
    expect(saves.isDirty).toBe(false);
    expect(await saves.autosave.hidden()).toBe(false); // a fresh city is not worth overwriting the autosave
    session.step(11 * 30);
    await saves.autosave.settled();
    expect(store.writes).toEqual([]);
    session.step(30);
    await saves.autosave.settled();
    expect(store.writes).toEqual(['autosave']);
    expect(saves.isDirty).toBe(false);
    expect(hashState(deserialize(store.files.get('autosave')!))).toBe(hashState(session.state));

    session.setSpeed(0);
    session.dispatch(road(1, 1, 1, 8)); // paused: applied at once, the tick stays
    expect(saves.isDirty).toBe(true);
    expect(await saves.autosave.hidden()).toBe(false); // < 30 s since the last one
    clock.ms += AUTOSAVE_MIN_INTERVAL_MS;
    expect(await saves.autosave.hidden()).toBe(true);
    expect(store.writes).toEqual(['autosave', 'autosave']);

    // A load is a fresh start: nothing to autosave until it is played; a named save does not count.
    await saves.save('named');
    clock.ms += AUTOSAVE_MIN_INTERVAL_MS;
    await saves.load('named');
    expect(saves.autosave.monthsSinceSave).toBe(0);
    expect(await saves.autosave.hidden()).toBe(false);
    session.step(1);
    expect(await saves.autosave.hidden()).toBe(true);
  });
});

describe('start-up game', () => {
  const newGame = () => createNewGame({ seed: 77, size: 32 });

  async function start(query: string, store = new MemoryStore(), fixture?: (n: string) => Promise<unknown>) {
    return chooseStartGame(new URLSearchParams(query), { store, ...(fixture ? { fixture } : {}) }, newGame);
  }

  it('a plain page load continues the autosave, or starts a new city without complaint', async () => {
    const store = new MemoryStore();
    expect(await start('', store)).toMatchObject({ loadedFrom: null, error: null });
    const town = grownTown(30);
    await store.save('autosave', serialize(town, NOW));
    const resumed = await start('?speed=0', store);
    expect(resumed.loadedFrom).toBe('autosave');
    expect(hashState(resumed.state)).toBe(hashState(town));
  });

  it('?seed or ?size start a new city even with an autosave; ?load picks a slot or a fixture', async () => {
    const store = new MemoryStore();
    await store.save('autosave', serialize(grownTown(30), NOW));
    await store.save('mine', serialize(grownTown(60), NOW));
    expect((await start('?seed=3', store)).loadedFrom).toBeNull();
    expect((await start('?size=64', store)).loadedFrom).toBeNull();
    const mine = await start('?load=mine', store);
    expect(mine.loadedFrom).toBe('mine');
    expect(mine.state.tick).toBe(60);
    const fixture = await start('?load=fixture:demo', store, async () => serialize(grownTown(90), NOW));
    expect(fixture).toMatchObject({ loadedFrom: 'fixture:demo', error: null });
    expect(fixture.state.tick).toBe(90);
  });

  it('a requested save that cannot load falls back to a new city with the reason', async () => {
    const store = new MemoryStore();
    const missing = await start('?load=ghost', store);
    expect(missing.loadedFrom).toBeNull();
    expect(missing.state.meta.seed).toBe(77);
    expect(missing.error?.code).toBe('not_found');
    expect((await start('?load=../../etc', store)).error?.code).toBe('invalid_name');
    store.files.set('autosave', { format: 'city-builder-save', version: 99 } as unknown as SaveFile);
    expect((await start('', store)).error?.code).toBe('future_version');
  });
});

/** localStorage-like stash in memory. */
function memoryStash(): AutosaveStash & { text: string | null } {
  return {
    text: null,
    write(text) {
      this.text = text;
    },
    read() {
      return this.text;
    },
    clear() {
      this.text = null;
    },
  };
}

describe('autosave stash (the write that may not land before the page goes away)', () => {
  const newGame = () => createNewGame({ seed: 77, size: 32 });

  it('a hidden autosave stashes a copy and drops it once the store has the save', async () => {
    const stash = memoryStash();
    const store = new MemoryStore();
    const session = new GameSession(createNewGame({ seed: 5, size: 32 }), { speed: 1 });
    const saves = new SaveManager(session, { store, stash, now: () => NOW, clock: () => 0 });
    let stashedDuringWrite: string | null = null;
    const save = store.save.bind(store);
    store.save = async (name, file) => {
      stashedDuringWrite = stash.text;
      return save(name, file);
    };
    session.step(5);
    expect(await saves.autosave.hidden()).toBe(true);
    expect(stashedDuringWrite).not.toBeNull();
    expect(stash.text).toBeNull();
  });

  it('a reload after a write that never landed continues from the stash and stores it', async () => {
    const stash = memoryStash();
    const store = new MemoryStore();
    await store.save('autosave', serialize(grownTown(30), '2026-11-09T11:00:00.000Z')); // an older autosave
    // The page: played, hidden, and gone before the store finished (IndexedDB aborts, fetch cancelled).
    const town = grownTown(90);
    const hanging: SaveStore = { ...store, kind: 'browser', list: () => store.list(), load: (n) => store.load(n), remove: (n) => store.remove(n), save: () => new Promise<void>(() => undefined) };
    const session = new GameSession(createNewGame({ seed: 5, size: 32 }), { speed: 1 });
    // A page that continued its autosave: the slot holds its own city, nothing to move first (P2-D57).
    const startup = { requested: 'autosave', loadedFrom: 'autosave', error: null };
    const saves = new SaveManager(session, { store: hanging, stash, now: () => NOW, clock: () => 0, startup });
    session.replaceState(town);
    session.step(10);
    void saves.autosave.hidden();
    await Promise.resolve();
    expect(stash.text).not.toBeNull();
    const expected = hashState(session.state);

    // The next page.
    const start = await chooseStartGame(new URLSearchParams(''), { store, stash }, newGame);
    expect(start).toMatchObject({ loadedFrom: 'autosave', fromStash: true, error: null });
    expect(hashState(start.state)).toBe(expected);
    const next = new GameSession(start.state, { speed: 0 });
    new SaveManager(next, { store, stash, now: () => '2026-11-09T12:30:00.000Z', startup: start });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.files.get('autosave')!.state.tick).toBe(100);
    expect(stash.text).toBeNull();
  });

  it('a stale or broken stash is dropped; ?load= and ?seed= never look at it', async () => {
    const store = new MemoryStore();
    await store.save('autosave', serialize(grownTown(60), '2026-11-09T12:00:00.000Z'));
    const stale = memoryStash();
    stale.write(JSON.stringify(serialize(grownTown(30), '2026-11-09T11:00:00.000Z')));
    const a = await chooseStartGame(new URLSearchParams(''), { store, stash: stale }, newGame);
    expect(a.state.tick).toBe(60);
    expect(a.fromStash).toBeUndefined();
    expect(stale.text).toBeNull();

    const broken = memoryStash();
    broken.write('{"format":"city-builder-save","savedAt":"2030-01-01T00:00:00.000Z"');
    expect((await chooseStartGame(new URLSearchParams(''), { store, stash: broken }, newGame)).state.tick).toBe(60);
    expect(broken.text).toBeNull();

    const fresh = memoryStash();
    fresh.write(JSON.stringify(serialize(grownTown(90), '2030-01-01T00:00:00.000Z')));
    expect((await chooseStartGame(new URLSearchParams('?seed=4'), { store, stash: fresh }, newGame)).loadedFrom).toBeNull();
    await store.save('mine', serialize(grownTown(45), NOW));
    expect((await chooseStartGame(new URLSearchParams('?load=mine'), { store, stash: fresh }, newGame)).state.tick).toBe(45);
    expect(fresh.text).not.toBeNull();
    // With no stored autosave at all, the stash is the autosave.
    store.files.delete('autosave');
    expect((await chooseStartGame(new URLSearchParams(''), { store, stash: fresh }, newGame)).state.tick).toBe(90);
  });
});

/** Where the first city of a page came from (`chooseStartGame`), as main.ts hands it on. */
const FROM_SAVE = { requested: 'mine', loadedFrom: 'mine', error: null };
const FROM_AUTOSAVE = { requested: 'autosave', loadedFrom: 'autosave', error: null };
/** `?seed=` / `?size=`: a new city, the autosave not looked at. */
const SEED_PAGE = { requested: null, loadedFrom: null, error: null };

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 9, 9, minute)).toISOString();
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const town = (name: string, ticks: number): GameState => {
  const state = grownTown(ticks);
  state.meta.name = name;
  return state;
};

/** A page with saves as main.ts makes it, paused; every save gets a later time. */
function page(
  state: GameState,
  options: { store?: MemoryStore; startup?: SaveManagerOptions['startup']; autosave?: boolean; stash?: AutosaveStash } = {},
) {
  const store = options.store ?? new MemoryStore();
  const session = new GameSession(state, { speed: 0 });
  const clock = { ms: 0 };
  let second = 0;
  const saves = new SaveManager(session, {
    store,
    now: () => new Date(Date.UTC(2026, 10, 9, 12, 0, second++)).toISOString(),
    clock: () => clock.ms,
    ...(options.startup ? { startup: options.startup } : {}),
    ...(options.autosave === undefined ? {} : { autosave: options.autosave }),
    ...(options.stash ? { stash: options.stash } : {}),
  });
  return { store, session, saves, clock };
}

/** A store holding `files` already (their writes not counted). */
async function storeWith(files: Record<string, SaveFile>): Promise<MemoryStore> {
  const store = new MemoryStore();
  for (const [name, file] of Object.entries(files)) await store.save(name, file);
  store.writes = [];
  return store;
}

describe('previous cities: a replaced city with unsaved progress is kept (P2-D57)', () => {
  it('New City, Load and Import keep it first; it loads back bit for bit; nothing unsaved — nothing written', async () => {
    const { store, session, saves } = page(grownTown(100), { startup: FROM_SAVE });
    expect(saves.needsKeeping).toBe(false);
    expect(saves.keepPlan()).toEqual({ kind: 'saved' });
    session.step(30);
    expect(saves.keepPlan()).toEqual({ kind: 'keep', city: 'Savefield', slot: null, replaces: null });
    expect(saves.keepPlan(await saves.list())).toEqual({ kind: 'keep', city: 'Savefield', slot: 'previous-1', replaces: null });
    const savefield = hashState(session.state);
    expect(await saves.newCity(createNewGame({ seed: 9, size: 32 }))).toMatchObject({ name: 'previous-1', city: 'Savefield', summary: { tick: 130 } });
    expect(session.state.meta.seed).toBe(9);

    // A new city nobody built in: days alone are no progress; it is replaced at once, nothing written.
    session.step(40);
    expect(saves.needsKeeping).toBe(false);
    const fresh = createNewGame({ seed: 10, size: 32 });
    const replacing = saves.newCity(fresh);
    expect(session.state).toBe(fresh);
    expect(await replacing).toBeNull();

    // Built in: kept before an import.
    session.dispatch(road(1, 1, 1, 8));
    const roads = hashState(session.state);
    const imported = JSON.parse(JSON.stringify(serialize(town('Imported', 50), NOW))) as unknown;
    expect(await saves.importData(imported)).toMatchObject({ name: 'previous-2', city: 'New City' });
    expect(hashState(deserialize(store.files.get('previous-2')!))).toBe(roads);

    // The imported city is unplayed: loading the first previous city back writes nothing.
    expect(await saves.load('previous-1')).toBeNull();
    expect(hashState(session.state)).toBe(savefield);
    expect(store.writes).toEqual(['previous-1', 'previous-2']);
    expect((await saves.list()).map((m) => [m.name, m.city])).toEqual([
      ['previous-2', 'New City'],
      ['previous-1', 'Savefield'],
    ]);

    // Saved under a name after playing: that save holds it.
    session.step(5);
    expect(saves.needsKeeping).toBe(true);
    await saves.save('named');
    expect(saves.keepPlan()).toEqual({ kind: 'saved' });
  });

  it('three slots, newest first; the fourth city takes the oldest one’s place; named saves are never written', async () => {
    const mine = serialize(town('Mine', 30), at(1));
    const store = await storeWith({ mine, previous: serialize(town('Named Previous', 20), at(2)) });
    const { session, saves } = page(createNewGame({ seed: 1, size: 32 }), { store, startup: FROM_SAVE });
    const slots: (string | undefined)[] = [];
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      session.dispatch({ type: 'setCityName', name });
      if (name === 'Delta') {
        expect(saves.keepPlan(await saves.list())).toMatchObject({ kind: 'keep', city: 'Delta', slot: 'previous-1', replaces: { city: 'Alpha' } });
      }
      slots.push((await saves.newCity(createNewGame({ seed: 2, size: 32 })))?.name);
    }
    expect(slots).toEqual(['previous-1', 'previous-2', 'previous-3', 'previous-1']);
    expect((await saves.list()).map((m) => [m.name, m.city])).toEqual([
      ['previous-1', 'Delta'],
      ['previous-3', 'Gamma'],
      ['previous-2', 'Beta'],
      ['previous', 'Named Previous'],
      ['mine', 'Mine'],
    ]);
    expect(store.writes.every(isPreviousSlot)).toBe(true);
    expect(store.files.get('mine')).toEqual(mine);
    const refused = await saves.save('previous-2').catch((e: unknown) => e);
    expect(isSaveError(refused, 'invalid_name'), String(refused)).toBe(true);
  });

  it('with autosave off nothing is written: no previous city, no autosave, no move, no stash', async () => {
    const store = await storeWith({ autosave: serialize(town('Autosaved', 30), at(0)) });
    const { session, saves } = page(createNewGame({ seed: 3, size: 32 }), { store, startup: SEED_PAGE, autosave: false });
    expect(saves.keepPlan()).toEqual({ kind: 'saved' });
    session.dispatch(road(1, 1, 1, 8));
    session.step(400);
    expect(saves.keepPlan()).toEqual({ kind: 'off' });
    expect(await saves.autosave.hidden()).toBe(false);
    expect(await saves.newCity(createNewGame({ seed: 4, size: 32 }))).toBeNull();
    session.dispatch(road(1, 1, 1, 8));
    expect(await saves.load('autosave')).toBeNull();
    expect(session.state.meta.name).toBe('Autosaved');

    const stash = memoryStash();
    stash.write(JSON.stringify(serialize(town('Stashed', 60), at(5))));
    page(town('Stashed', 60), { store, stash, startup: { ...FROM_AUTOSAVE, fromStash: true }, autosave: false });
    await flush();
    expect(store.writes).toEqual([]);
    expect(stash.text).not.toBeNull();
  });

  it('a city continued from the autosave is kept even unplayed — the next city writes over its only copy; then that slot is not copied again', async () => {
    const store = await storeWith({ autosave: serialize(town('Continued', 60), at(0)) });
    const { session, saves } = page(deserialize(store.files.get('autosave')), { store, startup: FROM_AUTOSAVE });
    const continued = hashState(session.state);
    expect(saves.needsKeeping).toBe(true);
    expect(saves.keepPlan()).toMatchObject({ kind: 'keep', city: 'Continued' });
    await saves.newCity(createNewGame({ seed: 4, size: 32 }));
    expect(hashState(deserialize(store.files.get('previous-1')!))).toBe(continued);
    session.dispatch(road(1, 1, 1, 8));
    expect(await saves.autosave.hidden()).toBe(true);
    expect(store.writes).toEqual(['previous-1', 'autosave']);
    expect(store.files.get('autosave')!.state.meta.seed).toBe(4);
  });

  it('a page started on another city (?seed=) moves the autosave to a previous slot as soon as it is played, then writes over it', async () => {
    const autosaved = serialize(town('Autosaved', 60), at(0));
    const store = await storeWith({ autosave: autosaved });
    const { session, saves } = page(createNewGame({ seed: 4, size: 32 }), { store, startup: SEED_PAGE });
    expect(await saves.autosave.hidden()).toBe(false); // not played: nothing moves, nothing is written
    expect(store.writes).toEqual([]);
    session.dispatch(road(1, 1, 1, 8));
    await flush(); // moved right away, not when the tab goes (an unloading page may not finish it)
    expect(store.writes).toEqual(['previous-1']);
    expect(store.files.get('previous-1')).toEqual(autosaved); // as it was, its save time included
    expect(await saves.autosave.hidden()).toBe(true);
    expect(store.writes).toEqual(['previous-1', 'autosave']);
    expect(store.files.get('autosave')!.state.meta.seed).toBe(4);
    expect(saves.needsKeeping).toBe(true); // the new city is still only in the autosave

    // A previous slot holding that very file already: not copied again.
    const again = await storeWith({ autosave: autosaved, 'previous-2': autosaved });
    const second = page(createNewGame({ seed: 5, size: 32 }), { store: again, startup: SEED_PAGE });
    second.session.dispatch(road(1, 1, 1, 8));
    expect(await second.saves.autosave.hidden()).toBe(true);
    expect(again.writes).toEqual(['autosave']);

    // The stash newer than the stored autosave (its last write never landed): the stash is the one kept.
    const stashed = serialize(town('Autosaved', 90), at(10));
    const stash = memoryStash();
    stash.write(JSON.stringify(stashed));
    const third = page(createNewGame({ seed: 6, size: 32 }), { store: await storeWith({ autosave: autosaved }), stash, startup: SEED_PAGE });
    third.session.dispatch(road(1, 1, 1, 8));
    expect(await third.saves.autosave.hidden()).toBe(true);
    expect(third.store.files.get('previous-1')).toEqual(stashed);
    expect(stash.text).toBeNull();

    // A first visit found no autosave: nothing to move.
    const first = page(createNewGame({ seed: 7, size: 32 }), { startup: { requested: 'autosave', loadedFrom: null, error: null } });
    first.session.dispatch(road(1, 1, 1, 8));
    expect(await first.saves.autosave.hidden()).toBe(true);
    expect(first.store.writes).toEqual(['autosave']);
  });

  it('keeping that fails leaves the city in play; `keep: false` goes on without it', async () => {
    const store = new MemoryStore();
    const save = store.save.bind(store);
    store.save = async (name, file) => {
      if (isPreviousSlot(name)) throw new SaveError('storage', 'disk full');
      return save(name, file);
    };
    const { session, saves } = page(grownTown(40), { store, startup: FROM_SAVE });
    session.step(10);
    const current = session.state;
    for (const replace of [() => saves.newCity(createNewGame({ seed: 6, size: 32 })), () => saves.importData(serialize(town('Other', 20), NOW))]) {
      const error = await replace().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(KeepError);
      expect(error).toMatchObject({ city: 'Savefield', message: 'Could not keep "Savefield" as a previous city: disk full' });
      expect(isSaveError((error as KeepError).cause, 'storage')).toBe(true);
      expect(session.state).toBe(current);
    }
    const next = createNewGame({ seed: 6, size: 32 });
    expect(await saves.newCity(next, { keep: false })).toBeNull();
    expect(session.state).toBe(next);
    expect(store.writes).toEqual([]);
  });

  it('loading a previous city: a current city to keep takes its place; otherwise, played, it goes back to its own slot', async () => {
    const files = {
      'previous-1': serialize(town('X', 30), at(1)),
      'previous-2': serialize(town('Y', 60), at(2)),
      'previous-3': serialize(town('Z', 90), at(3)),
      mine: serialize(town('Mine', 20), at(4)),
    };
    const store = await storeWith(files);
    const { session, saves } = page(createNewGame({ seed: 7, size: 32, name: 'Current' }), { store, startup: FROM_SAVE });
    session.dispatch(road(1, 1, 1, 8));
    const y = hashState(deserialize(files['previous-2']));
    expect(await saves.load('previous-2')).toMatchObject({ name: 'previous-2', city: 'Current' });
    expect(hashState(session.state)).toBe(y);
    expect([store.files.get('previous-1')!.name, store.files.get('previous-3')!.name]).toEqual(['X', 'Z']);
    // Its slot went to the city it replaced: the autosave holds it now (a closed tab continues it), and
    // replacing it keeps it again.
    expect(store.writes).toEqual(['previous-2', 'autosave']);
    expect(hashState(deserialize(store.files.get('autosave')))).toBe(y);
    expect(saves.isDirty).toBe(false);
    expect(saves.needsKeeping).toBe(true);
    store.writes = [];

    await saves.load('mine', { keep: false });
    expect(await saves.load('previous-3')).toBeNull(); // nothing to keep: Z stays in its slot too
    session.step(30);
    expect(saves.keepPlan(await saves.list())).toMatchObject({ kind: 'keep', city: 'Z', slot: 'previous-3', replaces: null });
    expect(await saves.newCity(createNewGame({ seed: 8, size: 32 }))).toMatchObject({ name: 'previous-3', city: 'Z', summary: { tick: 120 } });
    expect(store.writes).toEqual(['previous-3']);
    expect(store.files.get('previous-1')!.name).toBe('X');

    // Played again and another previous city loaded: Z goes back to its own slot, nothing is swapped.
    await saves.load('previous-3', { keep: false });
    session.step(30);
    store.writes = [];
    expect(await saves.load('previous-1')).toMatchObject({ name: 'previous-3', city: 'Z', summary: { tick: 150 } });
    expect(session.state.meta.name).toBe('X');
    expect(store.writes).toEqual(['previous-3']);
    expect(saves.needsKeeping).toBe(false); // X still in its slot
  });

  it('a city replaced while its autosave is being written: the slot then holds a kept city, the new one has nothing to autosave', async () => {
    const store = new MemoryStore();
    const save = store.save.bind(store);
    let release: (() => void) | null = null;
    store.save = (name, file) =>
      name === 'autosave' ? new Promise<void>((done) => (release = () => void save(name, file).then(done))) : save(name, file);
    const { session, saves, clock } = page(grownTown(40), { store, startup: FROM_SAVE });
    session.step(10);
    const writing = saves.autosave.hidden();
    await flush();
    expect(release).not.toBeNull();
    expect(await saves.newCity(createNewGame({ seed: 8, size: 32 }))).toMatchObject({ name: 'previous-1', city: 'Savefield' });
    store.save = save;
    release!();
    expect(await writing).toBe(true);
    expect(saves.isDirty).toBe(false);
    clock.ms += AUTOSAVE_MIN_INTERVAL_MS;
    expect(await saves.autosave.hidden()).toBe(false);
    session.dispatch(road(1, 1, 1, 8));
    expect(await saves.autosave.hidden()).toBe(true);
    // The slot held the replaced, kept city: written over, not moved to a second previous slot.
    expect(store.writes).toEqual(['previous-1', 'autosave', 'autosave']);
    expect(store.files.get('autosave')!.state.meta.seed).toBe(8);
  });
});

describe('quick save, Ctrl+S / ⌘S (P2-D62)', () => {
  it('a city loaded from a named slot overwrites it; from then on nothing needs keeping', async () => {
    const store = await storeWith({ mine: serialize(town('Mine', 30), at(1)), other: serialize(town('Other', 20), at(2)) });
    const { session, saves } = page(deserialize(store.files.get('mine')), { store, startup: FROM_SAVE });
    session.dispatch(road(1, 1, 1, 8));
    session.step(20);
    expect(saves.needsKeeping).toBe(true);
    expect(saves.quickSlot(await saves.list())).toBe('mine');
    const played = hashState(session.state);
    expect(await saves.quickSave()).toMatchObject({ name: 'mine', city: 'Mine', summary: { tick: 50 } });
    expect(hashState(deserialize(store.files.get('mine')))).toBe(played);
    expect(store.writes).toEqual(['mine']);
    expect(saves.needsKeeping).toBe(false);
    expect(saves.keepPlan()).toEqual({ kind: 'saved' });
    expect(saves.isDirty).toBe(true); // the autosave slot still holds something else: the next autosave writes

    // Loaded from another named slot, it is that slot's turn; Save as moves the city to its new name.
    await saves.load('other');
    await saves.quickSave();
    expect(store.writes).toEqual(['mine', 'other']);
    await saves.save('other-copy');
    session.step(5);
    await saves.quickSave();
    expect(store.writes).toEqual(['mine', 'other', 'other-copy', 'other-copy']);
  });

  it('a city with no named slot: the slot named after it, free or its own older save — else name-2; then that one', async () => {
    const otherCity = serialize(createNewGame({ seed: 8, size: 32, name: 'New City', createdAt: at(0) }), at(0));
    const store = await storeWith({ 'new-city': otherCity });
    const fresh = createNewGame({ seed: 9, size: 32, createdAt: at(5) }); // "New City" too
    const { session, saves } = page(fresh, { store, startup: SEED_PAGE });
    session.dispatch(road(1, 1, 1, 8));
    expect(saves.quickSlot(await saves.list())).toBe('new-city-2');
    expect(await saves.quickSave()).toMatchObject({ name: 'new-city-2', city: 'New City' });
    expect(store.files.get('new-city')).toEqual(otherCity); // another city's save is never written over
    // Renamed later: still its own slot.
    session.dispatch({ type: 'setCityName', name: 'Riverside' });
    expect(await saves.quickSave()).toMatchObject({ name: 'new-city-2', city: 'Riverside' });

    // Next visit: the autosave continues it, its slot is not known — the save of this very city named
    // after it is (older in game time): overwritten. A later save of the city is not: riverside-2.
    const riverside = deserialize(store.files.get('new-city-2'));
    await store.save('riverside', serialize(riverside, at(10)));
    await store.save('autosave', serialize(riverside, at(11)));
    const next = page(deserialize(store.files.get('autosave')), { store, startup: FROM_AUTOSAVE });
    next.session.step(30);
    store.writes = [];
    expect(await next.saves.quickSave()).toMatchObject({ name: 'riverside' });
    const branch = page(riverside, { store, startup: FROM_AUTOSAVE }); // the same city, 30 days behind that save
    expect(await branch.saves.quickSave()).toMatchObject({ name: 'riverside-2' });
    expect(store.writes).toEqual(['riverside', 'riverside-2']);
  });

  it('a fixture, a file, the autosave, a previous city and a new city have no slot of their own', async () => {
    const store = await storeWith({ 'previous-1': serialize(town('Kept', 30), at(1)), autosave: serialize(town('Auto', 40), at(2)) });
    const { session, saves, fixtures } = setupWith(store);
    fixtures.set('demo', JSON.parse(JSON.stringify(serialize(town('Demo City', 20), at(3)))));
    await saves.load('fixture:demo');
    expect(saves.quickSlot([])).toBe('demo-city');
    await saves.importData(serialize(town('Imported', 20), at(4)));
    expect(saves.quickSlot([])).toBe('imported');
    await saves.load('autosave', { keep: false });
    expect(saves.quickSlot([])).toBe('auto');
    await saves.load('previous-1', { keep: false });
    expect(saves.quickSlot([])).toBe('kept');
    expect(await saves.quickSave()).toMatchObject({ name: 'kept' }); // never the previous-city slot itself
    await saves.newCity(createNewGame({ seed: 3, size: 32 }));
    expect(session.state.meta.name).toBe('New City');
    expect(saves.quickSlot([])).toBe('new-city');
  });

  it('works with autosave off (the player’s own act); one write for presses while it is written', async () => {
    const { store, session, saves } = page(grownTown(40), { startup: SEED_PAGE, autosave: false });
    session.dispatch(road(1, 1, 1, 8));
    const first = saves.quickSave();
    expect(saves.quickSave()).toBe(first);
    await first;
    expect(store.writes).toEqual(['savefield']);
    expect(saves.keepPlan()).toEqual({ kind: 'saved' });
    await saves.quickSave(); // a later press writes again
    expect(store.writes).toEqual(['savefield', 'savefield']);
  });

  it('a failed write changes nothing: the city stays in play, unsaved, and the next press tries the same slot', async () => {
    const store = new MemoryStore();
    const save = store.save.bind(store);
    let full = true;
    store.save = async (name, file) => {
      if (full) throw new SaveError('storage', 'Browser storage is full: delete old saves or export the city to a file');
      return save(name, file);
    };
    const { session, saves } = page(grownTown(40), { store, startup: SEED_PAGE });
    session.dispatch(road(1, 1, 1, 8));
    const city = session.state;
    const error = await saves.quickSave().catch((e: unknown) => e);
    expect(isSaveError(error, 'storage'), String(error)).toBe(true);
    expect(session.state).toBe(city);
    expect(saves.needsKeeping).toBe(true);
    full = false;
    expect(await saves.quickSave()).toMatchObject({ name: 'savefield' });
    expect(saves.needsKeeping).toBe(false);
  });

  it('the city as it was at the press; replaced meanwhile, the new city does not take that slot', async () => {
    const store = new MemoryStore();
    const list = store.list.bind(store);
    const waiting: (() => void)[] = []; // the list reads of the quick save and of the autosave's move
    store.list = () => new Promise((done) => waiting.push(() => void list().then(done)));
    const { session, saves } = page(grownTown(40), { store, startup: SEED_PAGE });
    session.dispatch(road(1, 1, 1, 8));
    const pressed = hashState(session.state);
    const saving = saves.quickSave();
    await flush();
    await saves.newCity(createNewGame({ seed: 3, size: 32, name: 'Next' }), { keep: false });
    store.list = list;
    for (const release of waiting) release();
    expect(await saving).toMatchObject({ name: 'savefield', city: 'Savefield' });
    expect(hashState(deserialize(store.files.get('savefield')))).toBe(pressed);
    expect(saves.quickSlot([])).toBe('next');
  });
});

/** `setup` on a given store, paused. */
function setupWith(store: MemoryStore) {
  const fixtures = new Map<string, unknown>();
  const session = new GameSession(createNewGame({ seed: 5, size: 32 }), { speed: 0 });
  let second = 0;
  const saves = new SaveManager(session, {
    store,
    fixture: async (name) => {
      if (!fixtures.has(name)) throw new SaveError('not_found', name);
      return fixtures.get(name);
    },
    now: () => new Date(Date.UTC(2026, 10, 9, 12, 0, second++)).toISOString(),
    startup: SEED_PAGE,
  });
  return { session, saves, fixtures };
}
