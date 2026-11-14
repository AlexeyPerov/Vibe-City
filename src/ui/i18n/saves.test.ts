import { describe, expect, it } from 'vitest';
import { saveMetaOf } from '../../persistence/slots.ts';
import { formatSavedAt } from '../format.ts';
import { en } from './en.ts';

const oldtown = saveMetaOf('previous-2', {
  format: 'city-builder-save',
  version: 2,
  name: 'Oldtown',
  savedAt: '2026-11-03T14:05:00.000Z',
  summary: { tick: 400, population: 900, funds: 1000, mapWidth: 64, mapHeight: 64, buildings: 80 },
});

describe('texts about keeping the current city (P2-D57)', () => {
  it('New City says the city is kept, and which previous city makes room for it', () => {
    expect(en.newCity.note({ kind: 'keep', city: 'Savefield', slot: 'previous-1', replaces: null })).toBe(
      'The current city, “Savefield”, is kept in Save / Load as a previous city.',
    );
    expect(en.newCity.note({ kind: 'keep', city: 'Savefield', slot: 'previous-2', replaces: oldtown })).toBe(
      `The current city, “Savefield”, is kept in Save / Load as a previous city. It takes the place of the oldest one, “Oldtown” (saved ${formatSavedAt('2026-11-03T14:05:00.000Z')}).`,
    );
    expect(en.newCity.note({ kind: 'saved' })).toBe('The current city will be replaced; it has no unsaved progress.');
    expect(en.newCity.note({ kind: 'off' })).toMatch(/Autosave is off in this tab, so it is not kept: save it first/);
    expect(en.newCity.note(null)).toBe('The current city will be replaced.');
  });

  it('Save / Load says it for loads and imports, the swap with a previous city and an unreadable slot', () => {
    expect(en.saves.loadNote({ kind: 'keep', city: 'Savefield', slot: null, replaces: null })).toBe(
      'Loading or importing replaces the current city and keeps “Savefield” in this list as a previous city.',
    );
    expect(en.saves.loadNote({ kind: 'keep', city: 'Savefield', slot: 'previous-2', replaces: oldtown })).toBe(
      'Loading or importing keeps “Savefield” in this list as a previous city, in place of the oldest, “Oldtown” (or of the previous city you load).',
    );
    const unreadable = saveMetaOf('previous-3', undefined);
    expect(en.saves.loadNote({ kind: 'keep', city: 'A', slot: 'previous-3', replaces: unreadable })).toMatch(/an unreadable save/);
    expect(en.saves.loadNote({ kind: 'saved' })).toMatch(/no unsaved progress/);
    expect(en.saves.loadNote({ kind: 'off' })).toMatch(/not kept: save it first/);
    expect(en.saves.reservedName('previous-1')).toBe('“previous-1” is kept for previous cities: choose another name');
    expect(en.saves.keepFailed('Savefield', 'The storage is not available')).toBe(
      'Could not keep “Savefield” as a previous city: The storage is not available.',
    );
  });
});
