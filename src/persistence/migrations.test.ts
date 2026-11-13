import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { LAYER_NAMES, LAYER_TYPES } from '../core/world/world.ts';
import { isSaveError } from './errors.ts';
import { deserialize, SAVE_FORMAT, SAVE_VERSION, serialize, summarize } from './format.ts';
import { copyJson } from './json.ts';
import { MIGRATIONS, migrate, type MigrationTable, type VersionedFile } from './migrations.ts';
import { decodeTable, encodeTable } from './table.ts';
import { typedArrayName } from './typed.ts';
import { grownTown } from './test-cities.ts';
import { migrateV1ToV2 } from './v1-to-v2.ts';

/** The first-prototype town of fixtures/saves/legacy (version 1). */
const v1 = (): VersionedFile =>
  JSON.parse(readFileSync(new URL('../../fixtures/saves/legacy/golden-v1-midmonth.json', import.meta.url), 'utf8')) as VersionedFile;

/**
 * An artificial "v0" format, the shape ARCHITECTURE §9 first sketched: layers as bare base64 strings
 * (no array type), buildings as a plain list of objects, no summary.
 */
function toV0(file: VersionedFile): VersionedFile {
  const v0 = structuredClone(file) as Record<string, any>;
  const layers = v0.state.world.layers as Record<string, { base64: string }>;
  v0.state.world.layers = Object.fromEntries(Object.entries(layers).map(([name, blob]) => [name, blob.base64]));
  v0.state.buildings = decodeTable(v0.state.buildings, 'buildings');
  delete v0.summary;
  return { ...v0, version: 0 } as VersionedFile;
}

/** What a real v0 → v1 step would look like (only the layers v1 had). */
const v0ToV1 = (file: VersionedFile): VersionedFile => {
  const state = file.state as Record<string, any>;
  const layers = Object.fromEntries(
    LAYER_NAMES.filter((name) => name in state.world.layers).map((name) => [
      name,
      { type: typedArrayName(LAYER_TYPES[name]), base64: state.world.layers[name] as string },
    ]),
  );
  const buildings = encodeTable(state.buildings as object[], 'state.buildings', copyJson);
  return { ...file, version: 1, state: { ...state, world: { ...state.world, layers }, buildings } };
};

describe('save migrations', () => {
  it('v2 is the current format; the real chain is the one v1 → v2 step (P2-07)', () => {
    expect(SAVE_VERSION).toBe(2);
    expect(MIGRATIONS).toEqual({ 1: migrateV1ToV2 });
    const v2 = serialize(grownTown(100), '2026-11-13T12:00:00.000Z') as unknown as VersionedFile;
    expect(migrate(v2, SAVE_VERSION)).toBe(v2);
  });

  it('a step works on a copy: the caller’s file is never changed', () => {
    const file = v1();
    const before = JSON.stringify(file);
    const migrated = migrate(file, SAVE_VERSION);
    expect(migrated.version).toBe(2);
    expect(migrated).not.toBe(file);
    expect(JSON.stringify(file)).toBe(before);
  });

  it('an artificial v0 → v1 step chains with the real v1 → v2 one: the old file loads as the same city', () => {
    const file = v1();
    const v0 = toV0(file);
    const migrations: MigrationTable = { ...MIGRATIONS, 0: v0ToV1 };
    const before = JSON.stringify(v0);
    const migrated = migrate(v0, SAVE_VERSION, migrations);
    expect(migrated.version).toBe(2);
    expect(JSON.stringify(v0)).toBe(before);
    const city = deserialize(file);
    expect(hashState(deserialize(migrated))).toBe(hashState(city));
    // deserialize runs the chain itself.
    expect(hashState(deserialize(v0, { migrations }))).toBe(hashState(city));
    expect(summarize(deserialize(v0, { migrations }))).toEqual(summarize(city));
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
    const v0 = toV0(v1());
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

  it('the v0 sample really is older: relabelled as v1 it does not load', () => {
    const relabelled = { ...toV0(v1()), version: 1 };
    expect(() => deserialize(relabelled)).toThrow(/expected \{ type, base64 \}|expected \{ count, columns \}/);
  });
});
