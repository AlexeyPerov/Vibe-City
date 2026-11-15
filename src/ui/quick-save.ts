// Quick save, Ctrl+S / ⌘S (DECISIONS P2-D62): what its note under the top bar says while the save is
// written, once it is, and when it failed. The slot and the write are the save manager's (game/saves.ts).

import { isSaveError, type SaveErrorCode } from '../persistence/errors.ts';
import { en } from './i18n/en.ts';

/** How long the note of a written save stays; a failure stays until dismissed. */
export const QUICK_SAVE_NOTE_MS = 3000;

export type QuickSaveState =
  | { kind: 'saving'; city: string }
  | { kind: 'saved'; city: string; slot: string }
  | { kind: 'failed'; city: string; code: SaveErrorCode; message: string };

/** A failed quick save of `city`: the error's code (a thrown non-save error is a storage failure). */
export function quickSaveFailed(city: string, error: unknown): QuickSaveState {
  const code = isSaveError(error) ? error.code : 'storage';
  return { kind: 'failed', city, code, message: error instanceof Error ? error.message : String(error) };
}

export interface QuickSaveNote {
  tone: 'busy' | 'ok' | 'bad';
  text: string;
  /** Why it failed, in the dialog's words (en.saves.errors). */
  reason: string | null;
  /** The store's own message, when it says more than the reason. */
  detail: string | null;
  /** What the player can still do (a failure only). */
  hint: string | null;
}

/** Codes whose technical message adds nothing to the reason (as in the Save / Load dialog). */
const PLAIN: readonly SaveErrorCode[] = ['not_found', 'unknown_format'];

export function quickSaveNote(state: QuickSaveState): QuickSaveNote {
  const t = en.saves.quick;
  switch (state.kind) {
    case 'saving':
      return { tone: 'busy', text: t.saving(state.city), reason: null, detail: null, hint: null };
    case 'saved':
      return { tone: 'ok', text: t.saved(state.city, state.slot), reason: null, detail: null, hint: null };
    case 'failed':
      return {
        tone: 'bad',
        text: t.failed(state.city),
        reason: `${en.saves.errors[state.code]}.`,
        detail: PLAIN.includes(state.code) || !state.message ? null : state.message,
        hint: t.failedHint,
      };
  }
}
