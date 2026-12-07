// Undo of the player's build actions (DECISIONS P2-D52, ARCHITECTURE §3).
//
// When a build command applies, `captureUndo` + `finishUndo` (called by `applyCommandRecorded`) write
// down what it did: the tiles it changed and what they held before. `{ type: 'undo', action: record }`
// reverses it like any command — validated (the same call the HUD's Undo button shows), applied at a
// tick boundary, logged and replayed — and refunds the command's price, recomputed from BALANCE.
//
// Undoable: roads, power lines (P4-01), pipes (P4-02: the pipes they laid go, broken ones come back broken), R/C/I and landfill zoning, density changes and every placed building
// (utilities, parks, services, waste plants), also one that cleared zoned lots, trees and power lines (a zone or a
// road takes a line off its tile; the undo puts it back). Not undoable: bulldoze and
// dezone (a grown building cannot be brought back exactly), a placement that replaced buildings (its
// record says how many; `undo_demolished`, P2-D53), money commands, the city name. An undo is accepted only
// - while the month of the action is open: no upkeep was billed for it, no month close counted it (taxes,
//   power and water checks, services, waste, pollution and demand), and the refund comes off the same
//   month's capital outflows, so the month reads as if it had never been built;
// - while the world still shows exactly what it did: the road tiles are still roads and no building has
//   appeared within the access radius since; the line tiles are still lines and no building has appeared within
//   the 4 tiles power travels from them (it may have grown thanks to the line); the zoned lots are still empty and zoned as it left them;
//   the landfill tiles are still empty landfill; the density tiles keep the density it set and the same
//   building at the same stage (or none); the placed building still stands where it was placed.
// Reversing restores the tiles as they were: zones, densities and trees the action cleared come back.
// Ids, the simulation RNG and the days that passed stay as they are; that is why the undo is a command.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { monthIndexOf } from '../sim/clock.ts';
import { isParkBuilding, parkStatus } from '../sim/parks.ts';
import type { GameState } from '../state.ts';
import {
  DensityCode,
  densityOf,
  isPlaceableKind,
  isRciZone,
  isZoneDensity,
  isZoneKey,
  MAX_ZONE_TYPE,
  RoadType,
  ZoneType,
  zoneTypeOf,
  type TileIndex,
  type ZoneDensity,
} from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { footprintTiles, removeBuilding } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import { DEFAULT_ZONE_DENSITY, setZone } from '../world/density.ts';
import { landfillCellAt } from '../world/waste-store.ts';
import { inBounds, PipeCode, PowerLineCode, type World } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList } from './area.ts';
import { zoneChangeCost } from './cmd-density.ts';
import { roadTilesCost } from './cmd-roads.ts';
import {
  rejected,
  type Command,
  type CommandOf,
  type CommandType,
  type UndoableCommand,
  type UndoRecord,
  type ValidationResult,
} from './commands.ts';
import type { CommandHandler } from './registry.ts';

const UNDOABLE: ReadonlySet<CommandType> = new Set<CommandType>(['buildRoad', 'buildPowerLine', 'buildPipe', 'zone', 'zoneLandfill', 'setZoneDensity', 'placeBuilding']);

/** Whether an accepted `cmd` can be undone later (it gets a record when it applies). */
export function isUndoableCommand(cmd: Command): cmd is UndoableCommand {
  return UNDOABLE.has(cmd.type);
}

/** Where the power line bit starts in a packed tile: above a tree of any Uint8 value; the pipe code (0–2) above it. */
const LINE_UNIT = 64 * 256;
const PIPE_UNIT = 2 * LINE_UNIT;

/** A tile's zone, density code, tree, power line (P4-01) and pipe (P4-02) in one number (`UndoRecord.before`). */
export function packTile(zone: number, density: number, tree: number, line = 0, pipe = 0): number {
  return zone + 8 * density + 64 * tree + LINE_UNIT * line + PIPE_UNIT * pipe;
}

export function unpackTile(packed: number): { zone: number; density: number; tree: number; line: number; pipe: number } {
  return {
    zone: packed % 8,
    density: Math.floor(packed / 8) % 8,
    tree: Math.floor(packed / 64) % 256,
    line: Math.floor(packed / LINE_UNIT) % 2,
    pipe: Math.floor(packed / PIPE_UNIT),
  };
}

/**
 * What `cmd` is about to do, read from the state before it applies (`validation` is its accepted result);
 * `null` for a command that cannot be undone. `finishUndo` completes the record after the apply.
 */
export function captureUndo(state: GameState, cmd: Command, validation: ValidationResult): UndoRecord | null {
  if (!isUndoableCommand(cmd)) return null;
  const { world } = state;
  // A placement: its footprint (`affected` also lists what a replaced 2×2 leaves outside it).
  const footprint = cmd.type === 'placeBuilding' ? footprintAt(world, cmd) : null;
  const tiles = footprint ?? validation.affected.slice();
  const record: UndoRecord = {
    // A copy: the command object belongs to its sender (a tool may reuse it).
    cmd: JSON.parse(JSON.stringify(cmd)) as UndoableCommand,
    tick: state.tick,
    tiles,
    before: tiles.map((i) => packTile(world.zone[i] ?? 0, world.density[i] ?? 0, world.tree[i] ?? 0, world.powerLine[i] ?? 0, world.pipe[i] ?? 0)),
    since: 0,
  };
  if (cmd.type === 'setZoneDensity') {
    record.buildings = tiles.map((i) => world.building[i] ?? 0);
    record.levels = record.buildings.map((id) => (id === 0 ? 0 : (state.buildingIndex.get(id)?.stage ?? 0)));
  }
  if (cmd.type === 'placeBuilding') {
    // R/C/I buildings it replaces (validation let them through only with `replace`, P2-D53).
    const replaced = new Set(tiles.map((i) => world.building[i] ?? 0).filter((id) => id !== 0)).size;
    if (replaced > 0) record.demolished = replaced;
  }
  return record;
}

/** Completes a record once its command has applied: the id mark and the placed building. */
export function finishUndo(state: GameState, record: UndoRecord): void {
  record.since = state.nextBuildingId;
  if (record.cmd.type === 'placeBuilding') record.building = state.nextBuildingId - 1;
}

/** What the recorded command charged, from the same prices its handler uses: the undo gives it back. */
export function undoRefund(state: GameState, record: UndoRecord): number {
  const { cmd } = record;
  const n = record.tiles.length;
  switch (cmd.type) {
    case 'buildRoad':
      return roadTilesCost(state, record.tiles);
    case 'buildPowerLine':
      return n * BALANCE.networks.powerLine.cost;
    case 'buildPipe':
      return n * BALANCE.networks.pipe.cost;
    case 'zone':
      return zoneChangeCost(state, cmd.density ?? DEFAULT_ZONE_DENSITY, record.tiles);
    case 'setZoneDensity':
      return zoneChangeCost(state, cmd.density, record.tiles);
    case 'zoneLandfill':
      return n * BALANCE.money.landfill.zoneCost;
    case 'placeBuilding':
      return placeableSpec(cmd.kind).cost;
  }
}

/** The first tick of the month after the record's: from then on it cannot be undone. */
export function undoDeadline(record: Pick<UndoRecord, 'tick'>): number {
  return (monthIndexOf(record.tick) + 1) * BALANCE.time.daysPerMonth;
}

const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function intArray(v: unknown, length: number, min: number, max?: number): v is number[] {
  return Array.isArray(v) && v.length === length && v.every((x) => isInt(x, min, max));
}

/** Footprint of a placed kind at (x, y), or `null` when it leaves the map. */
function footprintAt(world: World, cmd: CommandOf<'placeBuilding'>): TileIndex[] | null {
  const { w, h } = placeableSpec(cmd.kind);
  if (!inBounds(world, cmd.x, cmd.y) || !inBounds(world, cmd.x + w - 1, cmd.y + h - 1)) return null;
  return footprintTiles(world, { x: cmd.x, y: cmd.y, w, h });
}

/**
 * What is malformed in a record (it may come from the debug console as raw JSON), or `null`. Records of
 * `captureUndo` always pass: their values come from the world and the command's own validation.
 */
function recordIssue(state: GameState, value: unknown): string | null {
  const r = value as Partial<UndoRecord> | null;
  if (typeof r !== 'object' || r === null) return 'action must be an undo record';
  const cmd = r.cmd as Partial<UndoableCommand> | undefined;
  if (typeof cmd !== 'object' || cmd === null || !isUndoableCommand(cmd as Command)) return 'action.cmd must be a build command';
  if (!isInt(r.tick, 0, state.tick)) return 'action.tick must be a tick that has come';
  const { world } = state;
  const size = world.width * world.height;
  const n = Array.isArray(r.tiles) ? r.tiles.length : 0;
  if (n === 0 || !intArray(r.tiles, n, 0, size - 1) || new Set(r.tiles).size !== n) return 'action.tiles must be distinct map tiles';
  if (!intArray(r.before, n, 0)) return 'action.before must have one value per tile';
  for (const packed of r.before) {
    const { zone, density, tree, line, pipe } = unpackTile(packed);
    if (zone > MAX_ZONE_TYPE || densityOf(density) === null || isRciZone(zone) !== (density !== DensityCode.none)) {
      return 'action.before holds an impossible zone or density';
    }
    if (tree > BALANCE.map.treeVariants) return 'action.before holds an unknown tree';
    // A line lies only on bare land (P4-D05).
    if (line > PowerLineCode.Line || (line !== PowerLineCode.None && zone !== ZoneType.None)) return 'action.before holds an impossible power line';
    if (pipe > PipeCode.Broken) return 'action.before holds an unknown pipe';
  }
  if (!isInt(r.since, 1, state.nextBuildingId)) return 'action.since must be a building id mark';
  const c = cmd as UndoableCommand;
  if (r.demolished !== undefined && (c.type !== 'placeBuilding' || !isInt(r.demolished, 1))) {
    return 'action.demolished must be a count of a placement';
  }
  switch (c.type) {
    case 'zone':
      if (!isZoneKey(c.zone) || (c.density !== undefined && !isZoneDensity(c.density))) return 'action.cmd has a bad zone or density';
      break;
    case 'setZoneDensity':
      if (!isZoneDensity(c.density)) return 'action.cmd has a bad density';
      if (!intArray(r.buildings, n, 0) || !intArray(r.levels, n, 0, 3)) return 'action.buildings and levels must have one value per tile';
      break;
    case 'placeBuilding': {
      if (!isPlaceableKind(c.kind) || !Number.isInteger(c.x) || !Number.isInteger(c.y)) return 'action.cmd has a bad kind or place';
      if (!isInt(r.building, 1, r.since - 1)) return 'action.building must be the id it placed';
      const footprint = footprintAt(world, c);
      if (!footprint || footprint.length !== n || footprint.some((i, k) => i !== r.tiles![k])) return 'action.tiles must be the footprint';
      break;
    }
    case 'buildRoad':
    case 'buildPowerLine':
    case 'buildPipe':
    case 'zoneLandfill':
      break;
  }
  return null;
}

/**
 * The building that appeared after the record (`id ≥ since`) closest in id order within `radius` of `tiles` —
 * Manhattan for a road (as `access` is computed), Chebyshev for a power line (as power travels, AP-25) — or
 * `undefined`. Buildings are kept in id order.
 */
function builtNear(state: GameState, record: UndoRecord, radius: number, metric: 'manhattan' | 'chebyshev'): Building | undefined {
  const { world } = state;
  const coords = record.tiles.map((i) => ({ x: i % world.width, y: Math.floor(i / world.width) }));
  const { buildings } = state;
  for (let k = buildings.length - 1; k >= 0; k--) {
    const b = buildings[k]!;
    if (b.id < record.since) break;
    for (const t of coords) {
      const dx = Math.max(0, b.x - t.x, t.x - (b.x + b.w - 1));
      const dy = Math.max(0, b.y - t.y, t.y - (b.y + b.h - 1));
      if ((metric === 'manhattan' ? dx + dy : Math.max(dx, dy)) <= radius) return b;
    }
  }
  return undefined;
}

/** Marks the tiles that no longer show what the record did (`undo_changed`) or were built on (`undo_built`). */
function worldIssues(state: GameState, record: UndoRecord, issues: IssueList): void {
  const { world } = state;
  const { cmd, tiles } = record;
  switch (cmd.type) {
    case 'buildRoad': {
      for (const i of tiles) if (world.road[i] !== RoadType.Road) issues.tile('undo_changed', i);
      if (issues.toArray().length > 0) return;
      const b = builtNear(state, record, BALANCE.roads.accessRadius, 'manhattan');
      if (b) for (const i of footprintTiles(world, b)) issues.tile('undo_built', i);
      return;
    }
    case 'buildPowerLine': {
      for (const i of tiles) if (world.powerLine[i] !== PowerLineCode.Line) issues.tile('undo_changed', i);
      if (issues.toArray().length > 0) return;
      const b = builtNear(state, record, BALANCE.networks.powerLine.reach, 'chebyshev');
      if (b) for (const i of footprintTiles(world, b)) issues.tile('undo_built', i);
      return;
    }
    case 'buildPipe': {
      for (const i of tiles) if (world.pipe[i] !== PipeCode.Pipe) issues.tile('undo_changed', i);
      if (issues.toArray().length > 0) return;
      const b = builtNear(state, record, BALANCE.networks.pipe.reach, 'chebyshev');
      if (b) for (const i of footprintTiles(world, b)) issues.tile('undo_built', i);
      return;
    }
    case 'zone': {
      const zone = zoneTypeOf(cmd.zone);
      const code = DensityCode[cmd.density ?? DEFAULT_ZONE_DENSITY];
      tiles.forEach((i, k) => {
        if (world.building[i] !== 0) issues.tile('undo_built', i);
        else if (world.zone[i] !== zone || world.density[i] !== code || world.tree[i] !== unpackTile(record.before[k]!).tree) {
          issues.tile('undo_changed', i);
        }
      });
      return;
    }
    case 'zoneLandfill':
      for (const i of tiles) {
        if (world.zone[i] !== ZoneType.Landfill || landfillCellAt(state.waste, i) !== undefined || world.tree[i] !== 0) {
          issues.tile('undo_changed', i);
        }
      }
      return;
    case 'setZoneDensity': {
      const code = DensityCode[cmd.density];
      tiles.forEach((i, k) => {
        const was = record.buildings![k]!;
        const id = world.building[i] ?? 0;
        const grown = id !== was ? id !== 0 : id !== 0 && state.buildingIndex.get(id)?.stage !== record.levels![k];
        if (grown) issues.tile('undo_built', i);
        else if (id !== was || world.zone[i] !== unpackTile(record.before[k]!).zone || world.density[i] !== code) {
          issues.tile('undo_changed', i);
        }
      });
      return;
    }
    case 'placeBuilding': {
      const b = state.buildingIndex.get(record.building!);
      if (!b || b.kind !== cmd.kind || b.x !== cmd.x || b.y !== cmd.y) for (const i of tiles) issues.tile('undo_changed', i);
      return;
    }
  }
}

/** Puts back the zone, density, tree and power line tile `i` had (`packed`), marking what changed. */
function restoreTile(world: World, i: TileIndex, packed: number, dirty: DirtySet): void {
  const { zone, density, tree, line } = unpackTile(packed);
  if (world.powerLine[i] !== line) {
    world.powerLine[i] = line;
    markTileDirty(dirty, world, 'networks', i);
  }
  const key = densityOf(density);
  const changed = setZone(world, i, zone as ZoneType, isZoneDensity(key) ? key : DEFAULT_ZONE_DENSITY);
  if (changed || zone === ZoneType.Landfill) markTileDirty(dirty, world, 'ground', i);
  if (zone === ZoneType.Landfill) markTileDirty(dirty, world, 'waste', i);
  if (world.tree[i] !== tree) {
    world.tree[i] = tree;
    markTileDirty(dirty, world, 'decor', i);
  }
}

export const undo: CommandHandler<CommandOf<'undo'>> = {
  validate(state, cmd) {
    const record = cmd.action;
    const bad = recordIssue(state, record);
    if (bad) return rejected('invalid_value', bad);
    if (record.demolished) return rejected('undo_demolished', 'it demolished buildings to make room');
    if (monthIndexOf(record.tick) !== monthIndexOf(state.tick)) {
      return rejected('undo_expired', 'the month it was applied in has closed');
    }
    const issues = new IssueList();
    worldIssues(state, record, issues);
    const found = issues.toArray();
    if (found.length > 0) return { ok: false, cost: 0, affected: [], issues: found };
    const refund = undoRefund(state, record);
    // Never more than this month spent (records of `captureUndo` always fit: they were charged this month).
    if (refund > state.economy.ledger.capitalOutflows) return rejected('invalid_value', "refund exceeds this month's capital outflows");
    return { ok: true, cost: 0, affected: record.tiles.slice(), issues: [], refund };
  },

  apply(state, cmd, _validation, ctx) {
    const record = cmd.action;
    const { world } = state;
    const { dirty } = ctx.changes;
    const { tiles, before } = record;
    switch (record.cmd.type) {
      case 'buildRoad':
        tiles.forEach((i, k) => {
          world.road[i] = RoadType.None;
          markTileDirty(dirty, world, 'roads', i);
          restoreTile(world, i, before[k]!, dirty);
        });
        afterMapEdit(state, ctx, { tiles, roads: true, buildings: false, conductors: true });
        return;
      case 'buildPowerLine':
        tiles.forEach((i, k) => restoreTile(world, i, before[k]!, dirty));
        afterMapEdit(state, ctx, { tiles, roads: false, buildings: false, conductors: true });
        return;
      case 'buildPipe':
        // Only the pipes: the surface may have changed since (pipes lie under anything).
        tiles.forEach((i, k) => {
          world.pipe[i] = unpackTile(before[k]!).pipe;
          markTileDirty(dirty, world, 'networks', i);
          markTileDirty(dirty, world, 'overlays', i);
        });
        afterMapEdit(state, ctx, { tiles, roads: false, buildings: false, pipes: true });
        return;
      case 'zone':
      case 'zoneLandfill':
        tiles.forEach((i, k) => restoreTile(world, i, before[k]!, dirty));
        afterMapEdit(state, ctx, { tiles, roads: false, buildings: false, conductors: true });
        return;
      case 'setZoneDensity':
        tiles.forEach((i, k) => restoreTile(world, i, before[k]!, dirty));
        return;
      case 'placeBuilding': {
        const id = record.building!;
        const b = state.buildingIndex.get(id);
        // Status before the removal: was its effect on the map (as for bulldoze)?
        const parks = b !== undefined && isParkBuilding(b) && parkStatus(state, b) === 'working';
        // Placed kinds hold no waste: nothing goes to the street.
        removeBuilding(state, id);
        ctx.changes.buildingsRemoved.push(id);
        tiles.forEach((i, k) => {
          markTileDirty(dirty, world, 'buildings', i);
          restoreTile(world, i, before[k]!, dirty);
        });
        afterMapEdit(state, ctx, { tiles, roads: false, buildings: true, conductors: true, parks });
        return;
      }
    }
  },
};

/** The map tile a record is about (its first tile; the anchor of a placed building), for labels and the camera. */
export function undoAnchor(world: World, record: UndoRecord): { x: number; y: number } {
  const { cmd } = record;
  if (cmd.type === 'placeBuilding') return { x: cmd.x, y: cmd.y };
  const i = record.tiles[0] ?? 0;
  return { x: i % world.width, y: Math.floor(i / world.width) };
}

/** The density a zone record left on its tiles (the zone command's own default when it named none). */
export function zonedDensity(cmd: CommandOf<'zone'>): ZoneDensity {
  return cmd.density ?? DEFAULT_ZONE_DENSITY;
}
