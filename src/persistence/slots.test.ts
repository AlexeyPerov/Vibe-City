import { describe, expect, it } from 'vitest';
import { createNewGame } from '../core/state.ts';
import { serialize } from './format.ts';
import {
  AUTOSAVE_SLOT,
  checkSlotName,
  cityIdOf,
  isPreviousSlot,
  isReservedSlot,
  nextPreviousSlot,
  PREVIOUS_SLOTS,
  quickSaveSlot,
  sameSave,
  saveMetaOf,
  SLOT_NAME_MAX,
  sortSaves,
  toSlotName,
  type SaveMeta,
} from './slots.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 9, 9, minute)).toISOString();
const meta = (name: string, minute: number, city = name): SaveMeta =>
  saveMetaOf(name, serialize({ ...createNewGame({ seed: 1, size: 32 }), meta: { name: city, seed: 1, createdAt: '' } }, at(minute)));
const broken = (name: string): SaveMeta => saveMetaOf(name, undefined);

describe('save slots', () => {
  it('previous-city slots pass the slot rules and are a name a player could type: Save as refuses them (P2-D57)', () => {
    expect(PREVIOUS_SLOTS).toEqual(['previous-1', 'previous-2', 'previous-3']);
    for (const name of PREVIOUS_SLOTS) {
      expect(() => checkSlotName(name)).not.toThrow();
      expect(isPreviousSlot(name)).toBe(true);
    }
    expect(toSlotName('Previous 1')).toBe('previous-1');
    expect([AUTOSAVE_SLOT, 'previous', 'previous-4', 'my-previous-1'].some(isPreviousSlot)).toBe(false);
  });

  it('lists the autosave first, then previous cities, then the other saves, newest first within each', () => {
    const list = [meta('zeta', 50), meta('previous-2', 10), meta(AUTOSAVE_SLOT, 5), meta('alpha', 50), meta('previous-1', 20), meta('old', 1), broken('bad')];
    expect(sortSaves(list).map((m) => m.name)).toEqual([AUTOSAVE_SLOT, 'previous-1', 'previous-2', 'alpha', 'zeta', 'old', 'bad']);
  });

  it('the next previous slot: an empty one, else the oldest (an unreadable file first); the city’s own unchanged slot first', () => {
    expect(nextPreviousSlot([])).toEqual({ name: 'previous-1', replaces: null });
    expect(nextPreviousSlot([meta('previous-1', 5), meta('mine', 1)])).toEqual({ name: 'previous-2', replaces: null });
    const full = [meta('previous-1', 30), meta('previous-2', 10), meta('previous-3', 20)];
    expect(nextPreviousSlot(full)).toEqual({ name: 'previous-2', replaces: full[1] });
    const withBroken = [meta('previous-1', 30), meta('previous-2', 10), broken('previous-3')];
    expect(nextPreviousSlot(withBroken)).toEqual({ name: 'previous-3', replaces: withBroken[2] });
    // Its own older copy gives way — while the slot still holds what the city was loaded from.
    expect(nextPreviousSlot(full, { name: 'previous-1', savedAt: at(30) })).toEqual({ name: 'previous-1', replaces: null });
    expect(nextPreviousSlot(full, { name: 'previous-1', savedAt: at(29) })).toEqual({ name: 'previous-2', replaces: full[1] });
    expect(nextPreviousSlot(full.slice(1), { name: 'previous-1', savedAt: at(30) })).toEqual({ name: 'previous-1', replaces: null });
  });

  it('a copy of a file is the same save; another save of the city is not', () => {
    const a = meta('autosave', 5, 'Town');
    expect(sameSave(a, { ...a, name: 'previous-2' })).toBe(true);
    expect(sameSave(a, meta('previous-2', 6, 'Town'))).toBe(false);
    expect(sameSave(a, meta('previous-2', 5, 'Other'))).toBe(false);
    expect(sameSave(broken('x'), broken('y'))).toBe(false);
  });

  it('a save row knows its city across saves and renames: map seed and founding time (P2-D62)', () => {
    const founded = '2026-11-15T08:00:00.000Z';
    const town = { ...createNewGame({ seed: 4, size: 32 }), meta: { name: 'Town', seed: 4, createdAt: founded } };
    expect(cityIdOf(town.meta)).toBe(`4@${founded}`);
    expect(saveMetaOf('town', serialize(town, at(1))).cityId).toBe(`4@${founded}`);
    const renamed = { ...town, meta: { ...town.meta, name: 'Renamed' } };
    expect(saveMetaOf('other', serialize(renamed, at(2))).cityId).toBe(`4@${founded}`);
    // No founding time (old test cities), not a save, a file without a state: no identity.
    expect(cityIdOf({ seed: 4, createdAt: '' })).toBeNull();
    expect(meta('x', 1).cityId).toBeNull();
    expect(broken('x').cityId).toBeNull();
    expect(saveMetaOf('x', { format: 'city-builder-save', name: 'X', savedAt: at(1) }).cityId).toBeNull();
  });

  describe('quick save slot (P2-D62)', () => {
    const ID = '4@2026-11-15T08:00:00.000Z';
    /** A save row of `city` in slot `name`: `id` its identity, `tick` its game day. */
    const row = (name: string, id: string | null, tick: number, city = 'Savefield'): SaveMeta => ({
      ...meta(name, 1, city),
      cityId: id,
      summary: { tick, population: 0, funds: 0, mapWidth: 32, mapHeight: 32, buildings: 0 },
    });
    const savefield = { name: 'Savefield', cityId: ID, tick: 400 };

    it('the city’s own named slot, whatever it holds; a reserved one never', () => {
      expect(quickSaveSlot([row('mine', 'other-city', 9000)], savefield, 'mine')).toBe('mine');
      expect(quickSaveSlot([], savefield, 'mine')).toBe('mine');
      for (const own of [AUTOSAVE_SLOT, 'previous-2', 'Bad Name']) expect(quickSaveSlot([], savefield, own)).toBe('savefield');
    });

    it('else the slot named after the city: free, or this city no further on; else name-2, name-3…', () => {
      expect(quickSaveSlot([], savefield)).toBe('savefield');
      expect(quickSaveSlot([row('savefield', ID, 400)], savefield)).toBe('savefield'); // the same moment again
      expect(quickSaveSlot([row('savefield', ID, 120)], savefield)).toBe('savefield'); // its older save
      // Another city of that name, a later save of this one, an unreadable file, a row that does not say.
      expect(quickSaveSlot([row('savefield', 'other-city', 10)], savefield)).toBe('savefield-2');
      expect(quickSaveSlot([row('savefield', ID, 401)], savefield)).toBe('savefield-2');
      expect(quickSaveSlot([broken('savefield')], savefield)).toBe('savefield-2');
      expect(quickSaveSlot([row('savefield', null, 10)], savefield)).toBe('savefield-2');
      const taken = [row('savefield', 'a', 10), row('savefield-2', 'b', 10), row('savefield-3', ID, 300)];
      expect(quickSaveSlot(taken, savefield)).toBe('savefield-3');
      expect(quickSaveSlot(taken.slice(0, 2), savefield)).toBe('savefield-3');
      // A city with no identity (no founding time) is never taken for the one in a slot.
      expect(quickSaveSlot([row('savefield', null, 10)], { ...savefield, cityId: null })).toBe('savefield-2');
    });

    it('never the autosave or a previous-city slot; a name with nothing usable is "city"; long names fit', () => {
      expect(quickSaveSlot([], { ...savefield, name: 'Autosave' })).toBe('autosave-2');
      expect(quickSaveSlot([], { ...savefield, name: 'Previous 1' })).toBe('previous-1-2');
      expect(quickSaveSlot([], { ...savefield, name: 'Previous' })).toBe('previous');
      expect(quickSaveSlot([row('previous', 'x', 1)], { ...savefield, name: 'Previous' })).toBe('previous-4'); // -2, -3 are reserved
      expect(quickSaveSlot([], { ...savefield, name: '東京' })).toBe('city');
      const long = 'a'.repeat(SLOT_NAME_MAX);
      const name = quickSaveSlot([row(long, 'x', 1)], { ...savefield, name: long });
      expect(name).toBe(`${'a'.repeat(SLOT_NAME_MAX - 2)}-2`);
      expect(() => checkSlotName(name)).not.toThrow();
      expect([AUTOSAVE_SLOT, ...PREVIOUS_SLOTS].every(isReservedSlot)).toBe(true);
      expect(isReservedSlot('savefield')).toBe(false);
    });
  });
});
