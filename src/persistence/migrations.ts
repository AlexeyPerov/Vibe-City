// Save migrations: `migrations[v]` turns a file of version `v` into version `v + 1`. A file runs the
// chain step by step up to the version this build writes, so every old format needs only one step
// written when the format changes. v1 is the first format: the chain is empty (a test runs an
// artificial v0 → v1 step to keep the mechanism honest).

import { SaveError } from './errors.ts';

/** A save file of any version: only `format` and `version` are known before migrating. */
export interface VersionedFile {
  format: string;
  version: number;
  [key: string]: unknown;
}

export type SaveMigration = (file: VersionedFile) => VersionedFile;

export type MigrationTable = Readonly<Record<number, SaveMigration>>;

/** The real chain. Add `[n]: (file) => …` when version n + 1 appears (and bump SAVE_VERSION). */
export const MIGRATIONS: MigrationTable = {};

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
