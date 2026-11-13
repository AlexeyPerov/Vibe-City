import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { createNewGame } from '../core/state.ts';
import { AUTOSAVE_MIN_INTERVAL_MS, type AutosaveStash } from '../persistence/autosave.ts';
import { isSaveError, SaveError } from '../persistence/errors.ts';
import { deserialize, serialize, type SaveFile } from '../persistence/format.ts';
import { saveMetaOf, type SaveMeta } from '../persistence/slots.ts';
import type { SaveStore } from '../persistence/store.ts';
import { grownTown, road } from '../persistence/test-cities.ts';
import { chooseStartGame, SaveManager } from './saves.ts';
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
    await saves.load('first');
    expect(hashState(session.state)).toBe(before);
    expect(session.commandLog).toEqual([]);
    expect((await saves.list()).map((m) => m.name)).toEqual(['first']);
    await saves.remove('first');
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

  it('export names the file after the city and game date; import checks and loads the data', () => {
    const { saves, session } = setup(grownTown(375));
    const { file, fileName } = saves.exportFile();
    expect(fileName).toBe('savefield-2001-01-16.citysave.json');
    const hash = hashState(session.state);
    session.replaceState(createNewGame({ seed: 9, size: 32 }));
    expect(saves.importData(JSON.parse(JSON.stringify(file)))).toBe('Savefield');
    expect(hashState(session.state)).toBe(hash);
    expect(() => saves.importData({ hello: 'world' })).toThrow(/Not a City Builder save/);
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
      let error: unknown = null;
      try {
        saves.importData(data);
      } catch (caught) {
        error = caught;
      }
      expect(isSaveError(error, code), String(error)).toBe(true);
      expect(session.state).toBe(current);
      expect(hashState(session.state)).toBe(hash);
    }
    await store.save('broken', broken as SaveFile);
    await expect(saves.load('broken')).rejects.toThrow(/ledger/);
    expect(session.state).toBe(current);
  });

  it('imports a first-prototype (v1) file as a v2 city with the adaptation; its v2 save keeps it (P2-07)', async () => {
    const { saves, session } = setup();
    const v1 = JSON.parse(readFileSync(new URL('../../fixtures/saves/legacy/golden-v1-midmonth.json', import.meta.url), 'utf8')) as unknown;
    expect(saves.importData(v1)).toBe('Fixture Falls');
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
    const saves = new SaveManager(session, { store: hanging, stash, now: () => NOW, clock: () => 0 });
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
