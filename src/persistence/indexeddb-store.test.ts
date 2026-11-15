import { describe, expect, it } from 'vitest';
import { isSaveError } from './errors.ts';
import { storageError } from './indexeddb-store.ts';

describe('IndexedDB store errors', () => {
  it('a full storage says so and what to do (P2-D62); other failures keep the browser’s words', () => {
    const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    const full = storageError('save', quota);
    expect(isSaveError(full, 'storage')).toBe(true);
    expect(full.message).toBe('Browser storage is full: delete old saves or export the city to a file');
    expect(full.cause).toBe(quota);
    expect(storageError('save', new DOMException('Transaction aborted', 'AbortError')).message).toBe('Browser storage failed to save: Transaction aborted');
    expect(storageError('open', 'blocked').message).toBe('Browser storage failed to open');
  });
});
