import { describe, expect, it } from 'vitest';
import { hashState } from '../core/hash.ts';
import { fork } from '../core/rng.ts';
import { defaultFunding, INCIDENT_SALT } from '../core/state.ts';
import { DensityCode, isRciZone } from '../core/types.ts';
import { v1Projection } from '../core/v1-projection.ts';
import { PROTO2_BUILDING_FIELDS } from '../core/world/buildings.ts';
import { isSaveError } from './errors.ts';
import { deserialize, serialize, type SaveFile } from './format.ts';
import type { JsonObject } from './json.ts';
import { denseCity, grownTown } from './test-cities.ts';
import { decodeTyped, encodeTyped } from './typed.ts';

const SAVED_AT = '2026-11-12T12:00:00.000Z';

/** A save as the T20 code wrote it: the same file without anything proto-2 added. */
function asV1File(file: SaveFile): JsonObject {
  const data = structuredClone(file) as unknown as JsonObject;
  const state = data.state as JsonObject;
  delete (state.world as { layers: JsonObject }).layers.density;
  const columns = (state.buildings as { columns: JsonObject }).columns;
  for (const field of PROTO2_BUILDING_FIELDS) delete columns[field];
  for (const key of ['options', 'incidents', 'adaptation', 'waste']) delete state[key];
  delete (state.economy as JsonObject).funding;
  return data;
}

function corruptedBy(data: unknown): string {
  try {
    deserialize(data);
  } catch (error) {
    if (isSaveError(error) && error.code === 'corrupted') return error.message;
    throw error;
  }
  throw new Error('loaded');
}

describe('reading v1 saves from before proto-2 (P2-00)', () => {
  it('fills neutral proto-2 data and keeps the v1 city exactly', () => {
    const town = denseCity(400);
    const loaded = deserialize(asV1File(serialize(town, SAVED_AT)));
    expect(hashState(v1Projection(loaded))).toBe(hashState(v1Projection(town)));
    const { zone, density } = loaded.world;
    for (let i = 0; i < zone.length; i++) {
      expect(density[i], `tile ${i}`).toBe(isRciZone(zone[i] ?? 0) ? DensityCode.high : DensityCode.none);
    }
    expect(loaded.economy.funding).toEqual(defaultFunding());
    expect(loaded.options).toEqual({ localFires: true });
    expect(loaded.incidents.rng).toEqual(fork(loaded.meta.seed, INCIDENT_SALT));
    expect(loaded.adaptation).toBeNull();
    expect(loaded.waste).toEqual({ street: [], landfill: [] });
    expect(loaded.buildings.some((b) => b.state === 'abandoned')).toBe(true);
    for (const b of loaded.buildings) {
      expect(b).toMatchObject({ education: 40, health: 50, waste: 0, wasteRemainder: 0 });
      expect(b.abandonCause).toBe(b.state === 'abandoned' ? 'decline' : 'none');
    }
  });

  it('a save of this build keeps every proto-2 value through the round trip', () => {
    const town = grownTown(200);
    const b = town.buildings.find((x) => x.kind === 'R')!;
    Object.assign(b, { education: 63, health: 71, waste: 70_000, wasteRemainder: 999 });
    town.economy.funding.parks = 35;
    town.options.localFires = false;
    town.adaptation = { startTick: 30, endTick: 750 };
    const loaded = deserialize(structuredClone(serialize(town, SAVED_AT)));
    expect(hashState(loaded)).toBe(hashState(town));
    expect(loaded.buildings.find((x) => x.id === b.id)).toMatchObject({ education: 63, health: 71, waste: 70_000, wasteRemainder: 999 });
  });

  it('fills a proto-2 part that an earlier proto-2 build did not write yet', () => {
    const data = structuredClone(serialize(grownTown(60), SAVED_AT)) as unknown as JsonObject;
    delete (data.state as JsonObject).waste;
    expect(deserialize(data).waste).toEqual({ street: [], landfill: [] });
  });

  it('rejects proto-2 values out of bounds as corrupted', () => {
    const base = serialize(grownTown(120), SAVED_AT);
    const edit = (change: (state: JsonObject) => void): unknown => {
      const data = structuredClone(base) as unknown as JsonObject;
      change(data.state as JsonObject);
      return data;
    };
    const layer = (state: JsonObject, name: string, set: (values: Uint8Array) => void) => {
      const layers = (state.world as { layers: JsonObject }).layers;
      const values = Uint8Array.from(decodeTyped(layers[name], name));
      set(values);
      layers[name] = encodeTyped(values);
    };
    const column = (state: JsonObject, name: string, value: number) => {
      const columns = (state.buildings as { count: number; columns: JsonObject }).columns;
      const count = (state.buildings as { count: number }).count;
      columns[name] = encodeTyped(Uint32Array.from({ length: count }, () => value));
    };
    const cases: [unknown, RegExp][] = [
      [edit((s) => layer(s, 'density', (v) => v.fill(DensityCode.low))), /density: tile \d+ with zone none has density low/],
      [edit((s) => layer(s, 'zone', (v) => (v[0] = 9))), /unknown zone 9/],
      [edit((s) => ((s.economy as JsonObject).funding = { ...defaultFunding(), health: 33 })), /funding: health/],
      [edit((s) => column(s, 'education', 101)), /education/],
      [edit((s) => column(s, 'wasteRemainder', 1000)), /wasteRemainder/],
      [edit((s) => ((s.waste as JsonObject).street = [{ tile: 5, amount: 0 }])), /state\.waste\.street/],
      [edit((s) => ((s.incidents as JsonObject).rng = [1, 2, 3, 4.5])), /incidents\.rng/],
      [edit((s) => ((s.options as JsonObject).localFires = 1)), /options\.localFires/],
    ];
    for (const [data, message] of cases) expect(corruptedBy(data)).toMatch(message);
  });
});
