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
  type Developer,
  type Facing,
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
  /** Footprint in tiles: 1×1 or a merged 2×2 for R/C/I, the catalog size for the rest (up to `MAX_FOOTPRINT_SIDE`). */
  w: number;
  h: number;
  /** Growth stage for R/C/I (proto-5 P5-00: was `level`); always 1 for utilities and civic buildings. */
  stage: BuildingLevel;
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
  // Proto-3 fields (P3-00 storage, ARCHITECTURE proto-3 §2): every record has them; kinds they mean
  // nothing to keep the neutral value (state-check.ts `buildingIssue` enforces it).
  /**
   * Funding of this building, whole percent `buildingFunding.min..max` in steps of `step`, for kinds with
   * `buildingFunding` (police, fire, schools, health, power plants); `buildingFunding.default` for the rest.
   * Owner: P3-02.
   */
  funding: number;
  /** Funding of the buses or ambulances of a school or health building (same range); the default for the rest. Owner: P3-02. */
  fleetFunding: number;
  /** The waste-to-energy plant: power (MWh) it gives next month from the waste burnt in this one; 0 for the rest. Owner: P3-09. */
  output: number;
  // Proto-4 field (P4-00 storage, ARCHITECTURE proto-4 §2).
  /**
   * Share of its life used, in millionths (`wear.scale`: 1 000 000 = 100 %), 0..`wear.max`, for kinds with a life
   * (`PlaceableSpec.life`: plants and water buildings); 0 for the rest. Owner: P4-03.
   */
  wear: number;
  // Proto-5 fields (P5-00 storage, ARCHITECTURE proto-5 §2).
  /**
   * Developer type of an R/C/I building (GAME_DESIGN proto-5 §2), `none` for every other kind. Until P5-03 chooses by
   * demand and desirability, every R/C/I building gets its zone's bridge type (`bridgeDeveloperOf`, DECISIONS P5-D17).
   */
  developer: Developer;
  /** Side that faces the road (proto-5 lots, P5-02); 0 until then and for every kind without a lot. */
  facing: Facing;
}

/**
 * The developer a building of `kind` gets until P5-03 chooses one (DECISIONS P5-D17): R2, Cs2 or IM — the middle
 * columns, as proto-3's desirability — for R/C/I, `none` for every other kind.
 */
export function bridgeDeveloperOf(kind: BuildingKind): Developer {
  return isZoneKey(kind) ? BALANCE.developers.bridge[kind] : 'none';
}

/** Fields a new record may leave out: `neutralBuildingFields` fills them in. */
export const DEFAULTED_BUILDING_FIELDS = [
  'education',
  'health',
  'waste',
  'wasteRemainder',
  'abandonCause',
  'funding',
  'fleetFunding',
  'output',
  'wear',
  'facing',
] as const;
export type DefaultedBuildingField = (typeof DEFAULTED_BUILDING_FIELDS)[number];

/**
 * A record to add: the defaulted fields take neutral values (`neutralBuildingFields`) and a missing `developer` the
 * bridge type of its kind (`bridgeDeveloperOf`).
 */
export type NewBuilding = Omit<Building, 'id' | DefaultedBuildingField | 'developer'> & Partial<Pick<Building, DefaultedBuildingField | 'developer'>>;

/**
 * Neutral defaulted fields of a building in `state`: social indicators at their neutral start, no
 * waste, the cause of abandonment `decline` for an abandoned one (growth only knows that cause), funding
 * at the default and no output. Neutral values create no service demand, waste or expense by themselves.
 */
export function neutralBuildingFields(state: BuildingState): Pick<Building, DefaultedBuildingField> {
  const { neutral } = BALANCE.social;
  const funding = BALANCE.buildingFunding.default;
  return {
    education: neutral.education,
    health: neutral.health,
    waste: 0,
    wasteRemainder: 0,
    abandonCause: state === 'abandoned' ? 'decline' : 'none',
    funding,
    fleetFunding: funding,
    output: 0,
    wear: 0,
    facing: 0,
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
 * its stage, or `big` for a merged 2×2. Only zone buildings have a stage — a 2×2 school or a 4×4 power
 * plant is not `big` — so any other kind throws: callers branch on `buildingClassOf` first.
 */
export function stageKeyOf(b: Pick<Building, 'kind' | 'w' | 'h' | 'stage'>): StageKey {
  if (!isZoneKey(b.kind)) throw new TypeError(`stageKeyOf: ${b.kind} is not an R/C/I building`);
  return b.w > 1 || b.h > 1 ? 'big' : b.stage;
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
  const building: Building = { ...neutralBuildingFields(spec.state), developer: bridgeDeveloperOf(spec.kind), ...spec, id: store.nextBuildingId };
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

/** A funding level a building may hold: a whole percent in `buildingFunding` range, a multiple of its step. */
export function isBuildingFundingLevel(value: unknown): value is number {
  const { min, max, step } = BALANCE.buildingFunding;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max && value % step === 0;
}

/**
 * Bounds of the defaulted fields of a record that do not depend on its kind (loaders and tests): what
 * is wrong, or `null`. Indicators are whole points 0..`social.max`, waste a whole number within
 * `MAX_STORED_MASS`, the remainder below one unit, the cause one of `ABANDON_CAUSES` and `none` exactly
 * when the building is not abandoned, funding levels in range, output a whole number ≥ 0. What a kind
 * allows (its own funding, an output) is `buildingIssue`'s (state-check.ts).
 */
export function buildingFieldsIssue(b: Pick<Building, DefaultedBuildingField | 'state'>): string | null {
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
  const { min, max, step } = BALANCE.buildingFunding;
  for (const field of ['funding', 'fleetFunding'] as const) {
    if (!isBuildingFundingLevel(b[field])) return `${field}: expected ${min}..${max} in steps of ${step}`;
  }
  if (!isWholeIn(b.output, 0, 0xffff_ffff)) return 'output: expected a whole number ≥ 0';
  if (!isWholeIn(b.wear, 0, BALANCE.wear.max)) return `wear: expected a whole number in 0..${BALANCE.wear.max}`;
  if (!isWholeIn(b.facing, 0, 3)) return 'facing: expected 0..3 (north, east, south, west)';
  return null;
}
