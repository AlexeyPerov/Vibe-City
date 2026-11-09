import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { LAYER_NAMES, LAYER_TYPES } from '../core/world/world.ts';
import { isSaveError } from './errors.ts';
import { deserialize, SAVE_FORMAT, SAVE_VERSION, saveFileText, serialize, summarize } from './format.ts';
import { copyJson } from './json.ts';
import { MIGRATIONS, migrate, type MigrationTable, type VersionedFile } from './migrations.ts';
import { decodeTable, encodeTable } from './table.ts';
import { typedArrayName } from './typed.ts';
import { grownTown } from './test-cities.ts';

/**
 * An artificial "v0" format, the shape ARCHITECTURE §9 first sketched: layers as bare base64 strings
 * (no array type), buildings as a plain list of objects, no summary.
 */
function toV0(file: VersionedFile): VersionedFile {
  const v1 = JSON.parse(JSON.stringify(file)) as Record<string, any>;
  const layers = v1.state.world.layers as Record<string, { base64: string }>;
  v1.state.world.layers = Object.fromEntries(Object.entries(layers).map(([name, blob]) => [name, blob.base64]));
  v1.state.buildings = decodeTable(v1.state.buildings, 'buildings');
  delete v1.summary;
  return { ...v1, version: 0 } as VersionedFile;
}

/** What a real v0 → v1 step would look like. */
const v0ToV1 = (file: VersionedFile): VersionedFile => {
  const state = file.state as Record<string, any>;
  const layers = Object.fromEntries(
    LAYER_NAMES.map((name) => [name, { type: typedArrayName(LAYER_TYPES[name]), base64: state.world.layers[name] as string }]),
  );
  const buildings = encodeTable(state.buildings as object[], 'state.buildings', copyJson);
  return { ...file, version: 1, state: { ...state, world: { ...state.world, layers }, buildings } };
};

describe('save migrations', () => {
  const state = grownTown(400);
  const v1 = serialize(state, '2026-11-09T12:00:00.000Z') as unknown as VersionedFile;
  const v0 = toV0(v1);

  it('v1 is the first format: the real chain is empty', () => {
    expect(SAVE_VERSION).toBe(1);
    expect(Object.keys(MIGRATIONS)).toEqual([]);
    expect(migrate(v1, SAVE_VERSION)).toBe(v1);
  });

  it('an artificial v0 → v1 step migrates an old file into one that loads bit for bit', () => {
    const migrations: MigrationTable = { 0: v0ToV1 };
    const before = JSON.stringify(v0);
    const migrated = migrate(v0, SAVE_VERSION, migrations);
    expect(migrated.version).toBe(1);
    expect(JSON.stringify(v0)).toBe(before); // the input is not touched
    expect(hashState(deserialize(migrated))).toBe(hashState(state));
    // deserialize runs the chain itself.
    expect(hashState(deserialize(v0, { migrations }))).toBe(hashState(state));
    expect(summarize(deserialize(v0, { migrations }))).toEqual(summarize(state));
  });

  it('steps run in order, one version at a time, up to the target', () => {
    const seen: number[] = [];
    const step = (file: VersionedFile): VersionedFile => {
      seen.push(file.version);
      return { ...file, version: file.version + 1, trail: [...((file.trail as number[] | undefined) ?? []), file.version] };
    };
    const out = migrate({ format: SAVE_FORMAT, version: 0 }, 3, { 0: step, 1: step, 2: step });
    expect(seen).toEqual([0, 1, 2]);
    expect(out).toMatchObject({ version: 3, trail: [0, 1, 2] });
  });

  it('a missing step is unknown_format, a step that skips a version is a programming error', () => {
    expect(() => migrate(v0, SAVE_VERSION, {})).toThrow(/No migration from save version 0/);
    let error: unknown = null;
    try {
      deserialize(v0);
    } catch (caught) {
      error = caught;
    }
    expect(isSaveError(error, 'unknown_format')).toBe(true);
    const skip = (file: VersionedFile): VersionedFile => ({ ...file, version: file.version + 2 });
    expect(() => migrate({ format: SAVE_FORMAT, version: 0 }, 2, { 0: skip })).toThrow(/expected v1/);
  });

  it('the v0 sample really is older: it does not load as v1', () => {
    const relabelled = JSON.parse(saveFileText(v0 as never)) as VersionedFile;
    relabelled.version = 1;
    expect(() => deserialize(relabelled)).toThrow(/expected \{ type, base64 \}|expected \{ count, columns \}/);
  });
});
