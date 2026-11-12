// Where waste mass lives (GAME_DESIGN proto-2 §5, ARCHITECTURE §2) and the numeric bounds of it.
// Mass is whole units (≈ tonnes) plus fixed-point remainders in milli-units (`BALANCE.waste.fixedPoint`):
// - a building's street backlog and generation remainder are fields of its record (`Building.waste`,
//   `Building.wasteRemainder`);
// - waste left on a tile with no building (after demolition or fire) and the contents of landfill
//   tiles are the sparse lists of `WasteStore` below (empty in a city without waste: nothing to save).
// P2-05 moves mass between these places; moving never creates or destroys it (§5.2 invariant).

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
  /** Most residents or jobs per tile of any zone building (a 2×2 counts a quarter per tile). */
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
  const { capacity } = BALANCE.buildings;
  const { generationMilli, fixedPoint } = BALANCE.waste;
  let perTile = 0;
  let perBuilding = 0;
  let capacityPerTile = 0;
  for (const zone of ['R', 'C', 'I'] as const) {
    const rows = capacity[zone];
    const tileCap = Math.max(rows[1], rows[2], rows[3], rows.big / 4);
    capacityPerTile = Math.max(capacityPerTile, tileCap);
    perTile = Math.max(perTile, (tileCap * generationMilli[zone]) / fixedPoint);
    perBuilding = Math.max(perBuilding, (Math.max(rows[3], rows.big) * generationMilli[zone]) / fixedPoint);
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
