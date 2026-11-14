import { describe, expect, it } from 'vitest';
import { createNewGame } from '../core/state.ts';
import { serialize } from './format.ts';
import {
  AUTOSAVE_SLOT,
  checkSlotName,
  isPreviousSlot,
  nextPreviousSlot,
  PREVIOUS_SLOTS,
  sameSave,
  saveMetaOf,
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
});
