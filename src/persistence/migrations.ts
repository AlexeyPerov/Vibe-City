// Save migrations: `migrations[v]` turns a file of version `v` into version `v + 1`. A file runs the
// chain step by step up to the version this build writes, so every old format needs only one step
// written when the format changes. v1 was the first format (T14); v2 is proto-2's (P2-07), reached by
// the one step `migrateV1ToV2` (v1-to-v2.ts). Tests also run artificial chains to keep the mechanism honest.

import { SaveError } from './errors.ts';
import { migrateV1ToV2 } from './v1-to-v2.ts';

/** A save file of any version: only `format` and `version` are known before migrating. */
export interface VersionedFile {
  format: string;
  version: number;
  [key: string]: unknown;
}

export type SaveMigration = (file: VersionedFile) => VersionedFile;

export type MigrationTable = Readonly<Record<number, SaveMigration>>;

/**
 * The real chain. Add `[n]: (file) => …` when version n + 1 appears (and bump SAVE_VERSION). A step
 * may change the file it gets: `migrate` hands it a copy.
 */
export const MIGRATIONS: MigrationTable = { 1: migrateV1ToV2 };

/**
 * Runs the chain from `file.version` up to `target`. Works on a copy: the caller's object is never
 * changed. A version without a step is a format this build does not know (`unknown_format`).
 */
export function migrate(file: VersionedFile, target: number, migrations: MigrationTable = MIGRATIONS): VersionedFile {
  if (file.version >= target) return file;
  let current = structuredClone(file);
  while (current.version < target) {
    const step = migrations[current.version];
    if (!step) {
      throw new SaveError('unknown_format', `No migration from save version ${current.version} to ${target}`);
    }
    const from = current.version;
    current = step(current);
    if (current.version !== from + 1) {
      throw new Error(`Migration from v${from} produced v${String(current.version)}, expected v${from + 1}`);
    }
  }
  return current;
}
