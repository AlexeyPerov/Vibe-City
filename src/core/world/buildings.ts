// Building table: records ordered by id plus the `building` layer that points every footprint tile
// at its building. The id → building map is derived and rebuilt on load (not saved).

import { BALANCE } from '../config/balance.ts';
import {
  ABANDON_CAUSES,
  isZoneKey,
  type AbandonCause,
  type BuildingKind,
  type BuildingLevel,
  type BuildingState,
  type StageKey,
  type TileIndex,
} from '../types.ts';
import { MAX_STORED_MASS } from './waste-store.ts';
import { inBounds, type World } from './world.ts';

export interface Building {
  /** > 0, from the monotonic `nextBuildingId` counter. */
  id: number;
  kind: BuildingKind;
  /** Top-left tile of the footprint. */
  x: number;
  y: number;
  w: 1 | 2;
  h: 1 | 2;
  /** Stage for R/C/I; always 1 for utilities and civic buildings. */
  level: BuildingLevel;
  /** Appearance seed, drawn from the simulation RNG when the building appears. */
  variant: number;
  state: BuildingState;
  /** Tick when construction ends. */
  readyAt: number;
  /** Tick when the building appeared (age for upgrades). */
  bornAt: number;
  /** Consecutive months without the conditions of its stage (decay). */
  troubleMonths: number;
  // Proto-2 fields (P2-00): every record has them, neutral where they mean nothing (non-R, non-R/C/I).
  /** Education of an R building, whole points 0..`social.max`. Owner: P2-04. */
  education: number;
  /** Health of an R building, whole points 0..`social.max`. Owner: P2-04. */
  health: number;
  /** Street waste backlog of an R/C/I building, whole units, 0..`MAX_STORED_MASS`. Owner: P2-05. */
  waste: number;
  /** Fractional waste generated but not yet a whole unit, milli-units, 0..`waste.fixedPoint − 1`. Owner: P2-05. */
  wasteRemainder: number;
  /** `none` unless `abandoned`; then `decline` (growth) or `fire` (local fire, P2-06). */
  abandonCause: AbandonCause;
}

/** Fields proto-2 added to the record; a v1 save has none of them (filled with neutral values on load). */
export const PROTO2_BUILDING_FIELDS = ['education', 'health', 'waste', 'wasteRemainder', 'abandonCause'] as const;
export type Proto2BuildingField = (typeof PROTO2_BUILDING_FIELDS)[number];

/** A record to add: proto-2 fields default to neutral values (`neutralBuildingFields`). */
export type NewBuilding = Omit<Building, 'id' | Proto2BuildingField> & Partial<Pick<Building, Proto2BuildingField>>;

/**
 * Neutral proto-2 fields of a building in `state`: social indicators at their neutral start, no
 * waste, and the cause of abandonment `decline` for an abandoned one (growth and v1 saves only know
 * that cause). Neutral values create no service demand, waste or expense by themselves.
 */
export function neutralBuildingFields(state: BuildingState): Pick<Building, Proto2BuildingField> {
  const { neutral } = BALANCE.social;
  return {
    education: neutral.education,
    health: neutral.health,
    waste: 0,
    wasteRemainder: 0,
    abandonCause: state === 'abandoned' ? 'decline' : 'none',
  };
}

/** The part of GameState that owns buildings. */
export interface BuildingStore {
  world: World;
  buildings: Building[];
  buildingIndex: Map<number, Building>;
  nextBuildingId: number;
}

/**
 * Which row of the per-stage balance tables (capacity, consumption) applies to an R/C/I building:
 * its stage, or `big` for a merged 2×2. Only zone buildings have a stage — a 2×2 school or power
 * plant is not `big` — so any other kind throws: callers branch on `buildingClassOf` first.
 */
export function stageKeyOf(b: Pick<Building, 'kind' | 'w' | 'h' | 'level'>): StageKey {
  if (!isZoneKey(b.kind)) throw new TypeError(`stageKeyOf: ${b.kind} is not an R/C/I building`);
  return b.w > 1 || b.h > 1 ? 'big' : b.level;
}

export function footprintTiles(world: World, b: Pick<Building, 'x' | 'y' | 'w' | 'h'>): TileIndex[] {
  const tiles: TileIndex[] = [];
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) tiles.push(y * world.width + x);
  }
  return tiles;
}

/**
 * Adds a building and stamps its id on every footprint tile. Callers validate first; a footprint
 * outside the map or over another building is a programming error and throws.
 */
export function addBuilding(store: BuildingStore, spec: NewBuilding): Building {
  const { world } = store;
  if (!inBounds(world, spec.x, spec.y) || !inBounds(world, spec.x + spec.w - 1, spec.y + spec.h - 1)) {
    throw new RangeError(`Building footprint ${spec.w}×${spec.h} at (${spec.x}, ${spec.y}) is out of bounds`);
  }
  const tiles = footprintTiles(world, spec);
  const taken = tiles.find((i) => world.building[i] !== 0);
  if (taken !== undefined) {
    throw new Error(`Tile ${taken} already belongs to building ${world.building[taken]}`);
  }
  const building: Building = { ...neutralBuildingFields(spec.state), ...spec, id: store.nextBuildingId };
  store.nextBuildingId += 1;
  for (const i of tiles) world.building[i] = building.id;
  store.buildings.push(building);
  store.buildingIndex.set(building.id, building);
  return building;
}

/** Removes a building and clears its footprint. Returns the removed record, if any. */
export function removeBuilding(store: BuildingStore, id: number): Building | undefined {
  const building = store.buildingIndex.get(id);
  if (!building) return undefined;
  for (const i of footprintTiles(store.world, building)) {
    if (store.world.building[i] === id) store.world.building[i] = 0;
  }
  store.buildings.splice(store.buildings.indexOf(building), 1);
  store.buildingIndex.delete(id);
  return building;
}

export function getBuilding(store: BuildingStore, id: number): Building | undefined {
  return store.buildingIndex.get(id);
}

export function getBuildingAt(store: BuildingStore, x: number, y: number): Building | undefined {
  if (!inBounds(store.world, x, y)) return undefined;
  const id = store.world.building[y * store.world.width + x] ?? 0;
  return id === 0 ? undefined : store.buildingIndex.get(id);
}

/** Recreates the id → building map from the ordered list (after load or bulk edits). */
export function rebuildBuildingIndex(store: BuildingStore): void {
  store.buildingIndex = new Map(store.buildings.map((b) => [b.id, b]));
}

function isWholeIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Bounds of the proto-2 fields of a record (loaders and tests): what is wrong, or `null`. Indicators
 * are whole points 0..`social.max`, waste a whole number within `MAX_STORED_MASS`, the remainder
 * below one unit, the cause one of `ABANDON_CAUSES` and `none` exactly when the building is not abandoned.
 */
export function proto2FieldsIssue(b: Pick<Building, Proto2BuildingField | 'state'>): string | null {
  const top = BALANCE.social.max;
  for (const field of ['education', 'health'] as const) {
    if (!isWholeIn(b[field], 0, top)) return `${field}: expected a whole number in 0..${top}`;
  }
  if (!isWholeIn(b.waste, 0, MAX_STORED_MASS)) return `waste: expected a whole number in 0..${MAX_STORED_MASS}`;
  const fixed = BALANCE.waste.fixedPoint;
  if (!isWholeIn(b.wasteRemainder, 0, fixed - 1)) return `wasteRemainder: expected a whole number in 0..${fixed - 1}`;
  if (!ABANDON_CAUSES.includes(b.abandonCause)) return 'abandonCause: unknown cause';
  if ((b.abandonCause === 'none') !== (b.state !== 'abandoned')) {
    return `abandonCause: ${b.abandonCause} does not match state ${b.state}`;
  }
  return null;
}
