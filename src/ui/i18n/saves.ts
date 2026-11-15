// Texts about keeping a replaced city (DECISIONS P2-D57): the slots of previous cities in Save / Load and
// what New City, Load and Import do with the current city, said before they do it.

import type { KeepPlan } from '../../game/saves.ts';
import { PREVIOUS_SLOTS, type SaveMeta } from '../../persistence/slots.ts';
import { formatSavedAt } from '../format.ts';

/** “Oldtown” (saved Mar 3, 2026, 14:05), or an unreadable file. */
function named(meta: SaveMeta): string {
  if (meta.broken || meta.city === null) return 'an unreadable save';
  const when = meta.savedAt ? formatSavedAt(meta.savedAt) : '';
  return when ? `“${meta.city}” (saved ${when})` : `“${meta.city}”`;
}

export const keepTexts = {
  previous: 'Previous city',
  previousHint: `Kept automatically when New, Load or Import replaced a city with unsaved progress; the newest ${PREVIOUS_SLOTS.length} stay`,
  loadPreviousHint: 'Load this previous city: if the current one has unsaved progress, it takes this place',
  reservedName: (slot: string): string => `“${slot}” is kept for previous cities: choose another name`,

  /** Under the list of Save / Load: what Load and Import do with the current city. */
  loadNote(plan: KeepPlan): string {
    switch (plan.kind) {
      case 'saved':
        return 'Loading or importing replaces the current city; it has no unsaved progress.';
      case 'off':
        return 'Loading or importing replaces the current city. Autosave is off in this tab, so it is not kept: save it first.';
      case 'keep': {
        // Two lines at most for usual names: the list above shows the dates, the dialog fits 1024×640.
        if (!plan.replaces) return `Loading or importing replaces the current city and keeps “${plan.city}” in this list as a previous city.`;
        const oldest = plan.replaces.broken || plan.replaces.city === null ? 'an unreadable save' : `“${plan.replaces.city}”`;
        return `Loading or importing keeps “${plan.city}” in this list as a previous city, in place of the oldest, ${oldest} (or of the previous city you load).`;
      }
    }
  },

  /** In the New City dialog; `null` — a page without saves. */
  newCityNote(plan: KeepPlan | null): string {
    if (plan === null) return 'The current city will be replaced.';
    switch (plan.kind) {
      case 'saved':
        return 'The current city will be replaced; it has no unsaved progress.';
      case 'off':
        return 'The current city will be replaced. Autosave is off in this tab, so it is not kept: save it first in Save / Load.';
      case 'keep': {
        const kept = `The current city, “${plan.city}”, is kept in Save / Load as a previous city.`;
        return plan.replaces ? `${kept} It takes the place of the oldest one, ${named(plan.replaces)}.` : kept;
      }
    }
  },

  keepFailed: (city: string, reason: string): string => `Could not keep “${city}” as a previous city: ${reason}.`,
  replaceAnyway: 'Replace anyway',
  replaceAnywayHint: 'Replace the current city without keeping a copy of it',
  createAnyway: 'Create anyway',
};

/** Quick save, Ctrl+S / ⌘S (DECISIONS P2-D62): the note it shows and where its key is told. */
export const quickSaveTexts = {
  shortcut: (mac: boolean): string => (mac ? '⌘S' : 'Ctrl+S'),
  saving: (city: string): string => `Saving “${city}”…`,
  saved: (city: string, slot: string): string => `Saved “${city}” as ${slot}`,
  failed: (city: string): string => `Could not save “${city}”`,
  failedHint: 'The city is still in play: try again, or export it to a file in Save / Load.',
  openSaveLoad: 'Save / Load',
  dismiss: 'Dismiss',
  /** After "Saves as “slot”" in Save / Load, when the field holds the quick save's slot. */
  fieldHint: (key: string): string => `${key} quick-saves here`,
  /** After the top bar's Save / Load hint. */
  topBarHint: (key: string): string => `Quick save: ${key}`,
  /** The Controls window's row. */
  controls: (key: string): readonly [string, string] =>
    [key, 'Quick save, without a window or a pause'] as const,
};
