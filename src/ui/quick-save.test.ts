import { describe, expect, it } from 'vitest';
import { SaveError } from '../persistence/errors.ts';
import { en } from './i18n/en.ts';
import { quickSaveFailed, quickSaveNote } from './quick-save.ts';

describe('quick save note (P2-D62)', () => {
  it('while it is written and once it is: the city and its slot', () => {
    expect(quickSaveNote({ kind: 'saving', city: 'Demo City' })).toEqual({ tone: 'busy', text: 'Saving “Demo City”…', reason: null, detail: null, hint: null });
    expect(quickSaveNote({ kind: 'saved', city: 'Demo City', slot: 'demo-city' })).toMatchObject({ tone: 'ok', text: 'Saved “Demo City” as demo-city' });
  });

  it('a failure: why, the store’s own words when they add something, and that the city is still there', () => {
    const full = new SaveError('storage', 'Browser storage is full: delete old saves or export the city to a file');
    expect(quickSaveNote(quickSaveFailed('Demo City', full))).toEqual({
      tone: 'bad',
      text: 'Could not save “Demo City”',
      reason: 'The storage is not available.',
      detail: 'Browser storage is full: delete old saves or export the city to a file',
      hint: 'The city is still in play: try again, or export it to a file in Save / Load.',
    });
    expect(quickSaveNote(quickSaveFailed('X', new SaveError('not_found', 'No save "x"')))).toMatchObject({ reason: 'There is no such save.', detail: null });
    // Not a save error (a bug, a failed fetch): a storage failure with its message.
    expect(quickSaveFailed('X', new TypeError('Failed to fetch'))).toEqual({ kind: 'failed', city: 'X', code: 'storage', message: 'Failed to fetch' });
  });

  it('its key, per platform, in the top bar tip, the Controls window and the Save / Load field', () => {
    const t = en.saves.quick;
    expect([t.shortcut(false), t.shortcut(true)]).toEqual(['Ctrl+S', '⌘S']);
    expect(en.hud.saveLoadHint('Ctrl+S')).toBe('Save, load, export and import cities. Quick save: Ctrl+S');
    expect(t.controls('⌘S')).toEqual(['⌘S', 'Quick save, without a window or a pause']); // one line in Controls at 1024×640
    expect(t.fieldHint('Ctrl+S')).toBe('Ctrl+S quick-saves here');
  });
});
