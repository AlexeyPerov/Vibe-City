// Where waste mass lives (GAME_DESIGN proto-2 §5, proto-3 §13, ARCHITECTURE §2) and the numeric bounds of it.
// Mass is whole units (≈ tonnes) plus fixed-point remainders in milli-units (`BALANCE.waste.fixedPoint`):
// - a building's street backlog and generation remainder are fields of its record (`Building.waste`,
//   `Building.wasteRemainder`);
// - waste left on a tile with no building (after demolition or fire) and the contents of landfill
//   tiles are the sparse lists of `WasteStore` below (empty in a city without waste: nothing to save).
// P2-05 (proto-3 P3-09) moves mass between these places; moving never creates or destroys it (§5.2 invariant).

import { BALANCE } from '../config/balance.ts';
import { ZoneType, type TileIndex } from '../types.ts';
import type { World } from './world.ts';

/**
 * Most mass one place may hold: a building backlog, a street pile or a landfill tile. Uint32 range —
 * the save table stores such columns as Uint32 — and far above anything reachable (`wasteBounds`).
 */
export const MAX_STORED_MASS = 0xffff_ffff;

/** Waste on a tile without a source building, whole units ≥ 1. */
export interface StreetWaste {
  tile: TileIndex;
  amount: number;
}

/** A landfill tile with contents. A landfill tile that is not listed is empty. */
export interface LandfillCell {
  tile: TileIndex;
  /** Whole units buried there. */
  stored: number;
  /** Decomposition carried over, milli-units below one unit. */
  remainder: number;
}

export interface WasteStore {
  /** Ascending by tile, at most one entry per tile. */
  street: StreetWaste[];
  /** Ascending by tile; only tiles whose zone is `Landfill`. */
  landfill: LandfillCell[];
}

export function emptyWasteStore(): WasteStore {
  return { street: [], landfill: [] };
}

/**
 * Position of `tile` in a list ascending by tile: its index, or `-(insertion point) - 1` when absent
 * (binary search; both lists of the store keep this order).
 */
function searchTile(list: readonly { tile: TileIndex }[], tile: TileIndex): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = list[mid]!.tile;
    if (at === tile) return mid;
    if (at < tile) lo = mid + 1;
    else hi = mid - 1;
  }
  return -lo - 1;
}

/** The landfill record of `tile`, or `undefined` when that tile holds nothing (or is no landfill). */
export function landfillCellAt(store: WasteStore, tile: TileIndex): LandfillCell | undefined {
  const k = searchTile(store.landfill, tile);
  return k >= 0 ? store.landfill[k] : undefined;
}

/** Whole units buried on `tile` (0 for an empty or non-landfill tile). */
export function landfillStoredAt(store: WasteStore, tile: TileIndex): number {
  return landfillCellAt(store, tile)?.stored ?? 0;
}

/** Whole units lying on the street of `tile` without a source building (0 when there is no pile). */
export function streetWasteAt(store: WasteStore, tile: TileIndex): number {
  const k = searchTile(store.street, tile);
  return k >= 0 ? store.street[k]!.amount : 0;
}

/** Puts `amount` whole units on the street pile of `tile`, creating it in tile order (`addMass` bounds). */
export function addStreetWaste(store: WasteStore, tile: TileIndex, amount: number): void {
  if (amount === 0) return;
  const k = searchTile(store.street, tile);
  if (k >= 0) store.street[k]!.amount = addMass(store.street[k]!.amount, amount);
  else store.street.splice(-k - 1, 0, { tile, amount: addMass(0, amount) });
}

/** Mass of the city outside the processing flow: every backlog, street pile and landfill tile (§5.2 `stored`). */
export function totalStoredMass(buildings: readonly { waste: number }[], store: WasteStore): number {
  let total = 0;
  for (const b of buildings) total += b.waste;
  for (const s of store.street) total += s.amount;
  for (const c of store.landfill) total += c.stored;
  return total;
}

/** `a + b` of masses; overflow of `MAX_STORED_MASS` is a programming error, never a silent loss. */
export function addMass(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isInteger(sum) || sum < 0 || sum > MAX_STORED_MASS) {
    throw new RangeError(`waste mass ${a} + ${b} leaves 0..${MAX_STORED_MASS}`);
  }
  return sum;
}

export interface WasteBounds {
  /** Most residents or jobs per tile of any zone building (the densest stage, P5-02). */
  capacityPerTile: number;
  /** Most units one tile of buildings generates a month. */
  perTileMonth: number;
  /** Most units one building generates a month. */
  perBuildingMonth: number;
  /** Most units a `side × side` city generates a month. */
  cityMonth: number;
}

/**
 * Upper bounds of generation from the balance tables, for the overflow checks (P2-00): everything
 * zoned and built at the densest stage of the worst zone.
 */
export function wasteBounds(side: number): WasteBounds {
  const { perTile: perTileOf, lots } = BALANCE.zoneStages;
  const { fixedPoint } = BALANCE.waste;
  // The most a building makes: no ordinance or recycling lowers it (`sanitation.generationMilli`, P3-09).
  const { generationMilli } = BALANCE.sanitation;
  let perTile = 0;
  let perBuilding = 0;
  let capacityPerTile = 0;
  for (const zone of ['R', 'C', 'I'] as const) {
    const rows: readonly number[] = perTileOf[zone];
    const sizes: readonly (readonly (readonly [number, number])[])[] = lots[zone];
    rows.forEach((tileCap, k) => {
      const area = Math.max(...(sizes[k] ?? []).map(([w, d]) => w * d));
      capacityPerTile = Math.max(capacityPerTile, tileCap);
      perTile = Math.max(perTile, (tileCap * generationMilli[zone]) / fixedPoint);
      perBuilding = Math.max(perBuilding, (tileCap * area * generationMilli[zone]) / fixedPoint);
    });
  }
  return { capacityPerTile, perTileMonth: perTile, perBuildingMonth: perBuilding, cityMonth: perTile * side * side };
}

function isWholeIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function listIssue(list: unknown, name: string, world: World, check: (item: Record<string, unknown>) => string | null): string | null {
  if (!Array.isArray(list)) return `${name}: expected a list`;
  const size = world.width * world.height;
  let last = -1;
  for (let k = 0; k < list.length; k++) {
    const item = list[k] as Record<string, unknown>;
    if (typeof item !== 'object' || item === null) return `${name}[${k}]: expected an object`;
    if (!isWholeIn(item.tile, 0, size - 1)) return `${name}[${k}].tile: not a tile of the map`;
    if (item.tile <= last) return `${name}[${k}].tile: tiles must ascend without repeats`;
    last = item.tile;
    const issue = check(item);
    if (issue) return `${name}[${k}]${issue}`;
  }
  return null;
}

/** What is wrong with a loaded or built `WasteStore`, or `null` (bounds, order, landfill tiles). */
export function wasteStoreIssue(store: WasteStore, world: World): string | null {
  const fixed = BALANCE.waste.fixedPoint;
  return (
    listIssue(store.street, 'street', world, (s) =>
      Object.keys(s).length === 2 && isWholeIn(s.amount, 1, MAX_STORED_MASS) ? null : `: expected { tile, amount 1..${MAX_STORED_MASS} }`,
    ) ??
    listIssue(store.landfill, 'landfill', world, (c) => {
      if (Object.keys(c).length !== 3) return ': expected { tile, stored, remainder }';
      if (world.zone[c.tile as number] !== ZoneType.Landfill) return '.tile: not a landfill tile';
      if (!isWholeIn(c.stored, 0, MAX_STORED_MASS)) return `.stored: expected 0..${MAX_STORED_MASS}`;
      if (!isWholeIn(c.remainder, 0, fixed - 1)) return `.remainder: expected 0..${fixed - 1}`;
      return (c.stored as number) + (c.remainder as number) > 0 ? null : ': an empty tile is not listed';
    })
  );
}
