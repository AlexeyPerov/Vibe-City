// Errors of reading and writing saves, with a code the UI turns into a message (en.saves.errors).

export type SaveErrorCode =
  /** Not a City Builder save at all (another JSON file). */
  | 'unknown_format'
  /**
   * Written by an older build (version below `SAVE_VERSION`): this one does not read old formats while
   * the game is in active development (DECISIONS proto-3 P3-D02) — the slot can only be deleted.
   */
  | 'outdated_format'
  /** Written by a newer build: this one cannot read it. */
  | 'future_version'
  /** Looks like a save, but its data is broken: bad JSON or base64, missing fields, inconsistent layers. */
  | 'corrupted'
  /** No save under this name. */
  | 'not_found'
  /** Save names are `[a-z0-9_-]{1,64}` (D-03). */
  | 'invalid_name'
  /** The storage itself failed: the dev server is down, IndexedDB is blocked, the disk is full… */
  | 'storage';

export class SaveError extends Error {
  readonly code: SaveErrorCode;

  constructor(code: SaveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SaveError';
    this.code = code;
  }
}

export function isSaveError(error: unknown, code?: SaveErrorCode): error is SaveError {
  return error instanceof SaveError && (code === undefined || error.code === code);
}

export function corrupted(message: string): SaveError {
  return new SaveError('corrupted', message);
}
