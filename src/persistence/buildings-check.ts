// Loaded buildings must be real buildings, ordered by id, and agree with the `building` layer tile for
// tile (ARCHITECTURE §3.2): a save that says otherwise is corrupted, not something to simulate.
// Kinds, footprints by class and the proto-2…proto-5 fields follow the core checks (state-check.ts).

import { buildingIssue } from '../core/state-check.ts';
import { isBuildingKind, isDeveloperType, MAX_FOOTPRINT_SIDE, MAX_STAGE } from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';
import type { World } from '../core/world/world.ts';
import { corrupted } from './errors.ts';

/** Every field of `Building`: TypeScript fails here when the record gains or loses one. */
const BUILDING_FIELDS = {
  id: true,
  kind: true,
  x: true,
  y: true,
  w: true,
  h: true,
  stage: true,
  variant: true,
  state: true,
  readyAt: true,
  bornAt: true,
  troubleMonths: true,
  education: true,
  health: true,
  waste: true,
  wasteRemainder: true,
  abandonCause: true,
  funding: true,
  fleetFunding: true,
  output: true,
  wear: true,
  developer: true,
  facing: true,
  declined: true,
} as const satisfies Record<keyof Building, true>;

const FIELDS = Object.keys(BUILDING_FIELDS);
const STATES: readonly unknown[] = ['construction', 'active', 'abandoned'];

function isDeveloper(value: unknown): boolean {
  return value === 'none' || isDeveloperType(value);
}

function isWhole(value: unknown, min: number, max = 0xffff_ffff): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function checkRecord(b: Record<string, unknown>, world: World, path: string): void {
  const keys = Object.keys(b);
  const missing = FIELDS.find((f) => !keys.includes(f));
  if (missing) throw corrupted(`${path}.${missing}: missing`);
  const extra = keys.find((k) => !FIELDS.includes(k));
  if (extra) throw corrupted(`${path}.${extra}: not a building field`);
  if (!isWhole(b.id, 1, 0x7fff_ffff)) throw corrupted(`${path}.id: bad id`);
  if (!isBuildingKind(b.kind)) throw corrupted(`${path}.kind: unknown kind`);
  if (!STATES.includes(b.state)) throw corrupted(`${path}.state: unknown state`);
  // Stages 1–8 (R, C; I 1–3, a farm 1 — the state check knows the zone), P5-02.
  if (!isWhole(b.stage, 1, MAX_STAGE)) throw corrupted(`${path}.stage: must be 1..${MAX_STAGE}`);
  if (!isDeveloper(b.developer)) throw corrupted(`${path}.developer: unknown developer type`);
  if (!isWhole(b.w, 1, MAX_FOOTPRINT_SIDE) || !isWhole(b.h, 1, MAX_FOOTPRINT_SIDE)) {
    throw corrupted(`${path}: footprint must be 1..${MAX_FOOTPRINT_SIDE} tiles a side`);
  }
  if (!isWhole(b.x, 0, world.width - b.w) || !isWhole(b.y, 0, world.height - b.h)) {
    throw corrupted(`${path}: footprint outside the map`);
  }
  for (const field of ['variant', 'readyAt', 'bornAt', 'troubleMonths', 'declined'] as const) {
    if (!isWhole(b[field], 0)) throw corrupted(`${path}.${field}: expected a whole number ≥ 0`);
  }
  const issue = buildingIssue(b as unknown as Building);
  if (issue) throw corrupted(`${path}: ${issue}`);
}

/**
 * Checks decoded building records against the world and returns them as buildings: valid fields,
 * ids strictly ascending, no overlaps, and the `building` layer equal to the stamped footprints.
 */
export function checkBuildings(records: Record<string, unknown>[], world: World): Building[] {
  const stamped = new Int32Array(world.width * world.height);
  let lastId = 0;
  records.forEach((record, n) => {
    const path = `state.buildings[${n}]`;
    checkRecord(record, world, path);
    const b = record as unknown as Building;
    if (b.id <= lastId) throw corrupted(`${path}.id: ids must ascend`);
    lastId = b.id;
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = y * world.width + x;
        if (stamped[i] !== 0) throw corrupted(`${path}: overlaps building ${stamped[i]}`);
        stamped[i] = b.id;
      }
    }
  });
  for (let i = 0; i < stamped.length; i++) {
    if (stamped[i] !== world.building[i]) {
      throw corrupted(`state.world.layers.building: tile ${i} says ${world.building[i]}, the buildings say ${stamped[i]}`);
    }
  }
  return records as unknown as Building[];
}
