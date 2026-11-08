// Building table: records ordered by id plus the `building` layer that points every footprint tile
// at its building. The id → building map is derived and rebuilt on load (not saved).

import type { BuildingKind, BuildingLevel, BuildingState, StageKey, TileIndex } from '../types.ts';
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
  /** Stage for R/C/I; always 1 for utilities. */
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
}

export type NewBuilding = Omit<Building, 'id'>;

/** The part of GameState that owns buildings. */
export interface BuildingStore {
  world: World;
  buildings: Building[];
  buildingIndex: Map<number, Building>;
  nextBuildingId: number;
}

/** Which row of the per-stage balance tables (capacity, consumption) applies to a building. */
export function stageKeyOf(b: Pick<Building, 'w' | 'h' | 'level'>): StageKey {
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
  const building: Building = { ...spec, id: store.nextBuildingId };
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
