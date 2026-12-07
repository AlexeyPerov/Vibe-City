// placeBuilding (GAME_DESIGN §5, proto-2 §2, DECISIONS P2-D53): the player puts a utility or a civic
// building with its top-left tile at (x, y). All or nothing, one rule for every placeable kind
// (`placementClearance`):
// - empty zoned lots (R/C/I at any density, a landfill tile that holds no waste) and trees under the
//   footprint are cleared for free as part of the command — the preview says how many;
// - R/C/I buildings in the way (any stage or state: sites, abandoned and burnt ones too; a 2×2 goes
//   whole, its tiles outside the footprint keep their zone) are demolished only with `replace` — the
//   Shift of the placement tools — through the bulldozer's own removal and price (cmd-bulldoze.ts);
//   without it they are `buildings_in_way`;
// - roads, the highway, utilities and civic buildings are `occupied` (bulldoze them deliberately), a
//   landfill that holds waste `landfill_not_empty` (P2-05), a power line `power_line` (P4-01); with any of
//   these, the R/C/I buildings in the way are `occupied` too: Shift would not help.
// Utilities work at once (`active`); civic buildings start as construction sites (cmd-civic.ts).
// Footprint and price come from the catalog (config/civic.ts); civic kinds still in
// `PLANNED_PLACEMENTS` answer `not_implemented`.
// Terrain (proto-5 §1, P5-01): no footprint tile may be water (`on_water`) and the footprint may rise at most
// `terrain.slope.place` metres (`too_steep`, AP-43). The beach (AP-58) stands on the shore with a long side to the
// water: `placementLayout` turns its 3×2 footprint (or 2×3) to the side where the water is (`beach_no_water`
// when there is none).

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { nextU32 } from '../rng.ts';
import { capacityOf } from '../sim/economy.ts';
import { initialFunding } from '../sim/funding.ts';
import { isParkBuilding, parkStatus } from '../sim/parks.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isUtilityKind, isZoneKey, RoadType, ZoneType, type Facing, type PlaceableKind, type TileIndex } from '../types.ts';
import { addBuilding, footprintTiles, stageKeyOf, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { setZone } from '../world/density.ts';
import { isWaterTile, surfaceHeight } from '../world/terrain.ts';
import { inBounds, PowerLineCode } from '../world/world.ts';
import { afterMapEdit } from './after-edit.ts';
import { IssueList } from './area.ts';
import { demolishBuildings, demolitionCost } from './cmd-bulldoze.ts';
import { placeCivic } from './cmd-civic.ts';
import { isHeldLandfill } from './cmd-landfill.ts';
import { accepted, PLANNED_PLACEMENTS, rejected, type CommandOf, type Issue } from './commands.ts';
import type { ApplyContext, CommandHandler } from './registry.ts';

/** What stands on a placement's footprint and what placing there would clear (P2-D53). */
export interface PlacementClearance {
  /** Footprint tiles nothing clears: roads, the highway, utilities and civic buildings. */
  occupied: TileIndex[];
  /** Footprint landfill tiles that still hold waste (P2-05: no tool clears them). */
  held: TileIndex[];
  /** Footprint tiles under a power line (P4-01: `power_line`, bulldoze the line first). */
  lines: TileIndex[];
  /** Footprint tiles under R/C/I buildings: replaced only with `replace`. */
  underBuildings: TileIndex[];
  /** Those R/C/I buildings, by id. */
  buildings: number[];
  /** Every tile of those buildings, also the part of a 2×2 outside the footprint, ascending. */
  demolished: TileIndex[];
  /** Their demolition price: `demolitionCost`, what the bulldozer charges for them. */
  demolition: number;
  /** Residents (R) and jobs (C, I) they hold now: finished ones (`capacityOf`); sites and abandoned house nobody. */
  residents: number;
  jobs: number;
  /** Empty footprint tiles whose R/C/I zone placing removes, and empty landfill tiles it takes. */
  lots: number;
  landfill: number;
  /** Trees on the footprint (cleared for free). */
  trees: number;
}

/** Whether the R/C/I buildings in the way are all that stands between the placement and its footprint. */
export function canReplace(c: PlacementClearance): boolean {
  return c.occupied.length === 0 && c.held.length === 0 && c.lines.length === 0;
}

/** What placing on `tiles` (a footprint on the map) would meet and clear. Pure: reads the state only. */
export function placementClearance(state: GameState, tiles: readonly TileIndex[]): PlacementClearance {
  const { world } = state;
  const c: PlacementClearance = {
    occupied: [],
    held: [],
    lines: [],
    underBuildings: [],
    buildings: [],
    demolished: [],
    demolition: 0,
    residents: 0,
    jobs: 0,
    lots: 0,
    landfill: 0,
    trees: 0,
  };
  const seen = new Set<number>();
  for (const i of tiles) {
    const id = world.building[i] ?? 0;
    if (world.road[i] !== RoadType.None) {
      c.occupied.push(i);
    } else if (id !== 0) {
      const b = state.buildingIndex.get(id);
      if (!b) throw new Error(`Tile ${i} points at unknown building ${id}`);
      if (!isZoneKey(b.kind)) {
        c.occupied.push(i);
        continue;
      }
      c.underBuildings.push(i);
      if (seen.has(id)) continue;
      seen.add(id);
      c.buildings.push(id);
      c.demolition += demolitionCost(b);
      c.demolished.push(...footprintTiles(world, b));
      if (b.state === 'active') {
        const n = capacityOf(b.kind, stageKeyOf(b));
        if (b.kind === 'R') c.residents += n;
        else c.jobs += n;
      }
    } else if (isHeldLandfill(state, i)) {
      c.held.push(i);
    } else if (world.powerLine[i] !== PowerLineCode.None) {
      c.lines.push(i);
    } else {
      const zone = world.zone[i] ?? ZoneType.None;
      if (zone === ZoneType.Landfill) c.landfill += 1;
      else if (zone !== ZoneType.None) c.lots += 1;
      if (world.tree[i] !== 0) c.trees += 1;
    }
  }
  c.buildings.sort((a, b) => a - b);
  c.demolished.sort((a, b) => a - b);
  return c;
}

/** Footprint size and facing of a placement: the catalog's, or for a beach the turn that faces the water. */
export interface PlacementLayout {
  w: number;
  h: number;
  /** Side the building faces: 0 north, 1 east, 2 south, 3 west (a beach: the water side). */
  facing: Facing;
  /** A beach with no water along a long side (`beach_no_water`); always `true` for other kinds. */
  shore: boolean;
}

/**
 * How many of the `n` tiles along the outer side `facing` of the rect are water: the row above (north), the column
 * to the right (east), the row below (south) or the column to the left (west). Tiles off the map are not water.
 */
function waterAlong(state: GameState, x: number, y: number, w: number, h: number, facing: Facing): number {
  const { world } = state;
  let n = 0;
  const count = (tx: number, ty: number): void => {
    if (inBounds(world, tx, ty) && isWaterTile(state, ty * world.width + tx)) n += 1;
  };
  if (facing === 0 || facing === 2) for (let tx = x; tx < x + w; tx++) count(tx, facing === 0 ? y - 1 : y + h);
  else for (let ty = y; ty < y + h; ty++) count(facing === 1 ? x + w : x - 1, ty);
  return n;
}

/**
 * The layout of `kind` at (x, y). A beach (AP-58) lies along the shore: 3×2 facing north or south, or 2×3 facing
 * west or east — the first turn in that order whose long side has water along at least half of it (2 of 3 tiles)
 * and whose footprint fits the map; without one it is the plain 3×2 that `placeBuilding` refuses.
 */
export function placementLayout(state: GameState, kind: PlaceableKind, x: number, y: number): PlacementLayout {
  const { w, h } = placeableSpec(kind);
  if (kind !== 'beach') return { w, h, facing: 0, shore: true };
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const need = Math.ceil(long / 2);
  for (const facing of [0, 2, 3, 1] as const) {
    const across = facing === 0 || facing === 2;
    const lw = across ? long : short;
    const lh = across ? short : long;
    if (!inBounds(state.world, x, y) || !inBounds(state.world, x + lw - 1, y + lh - 1)) continue;
    if (waterAlong(state, x, y, lw, lh, facing) >= need) return { w: lw, h: lh, facing, shore: true };
  }
  return { w: long, h: short, facing: 0, shore: false };
}

/** The footprint of `kind` at (x, y) in its layout, or `null` when it leaves the map. */
export function placementFootprint(state: GameState, kind: PlaceableKind, x: number, y: number): TileIndex[] | null {
  const { world } = state;
  const { w, h } = placementLayout(state, kind, x, y);
  if (!inBounds(world, x, y) || !inBounds(world, x + w - 1, y + h - 1)) return null;
  return footprintTiles(world, { x, y, w, h });
}

/** Terrain refusals of a footprint (P5-01): water tiles, or a surface rise over `terrain.slope.place` metres. */
export function placementTerrainIssues(state: GameState, tiles: readonly TileIndex[]): Issue[] {
  const issues = new IssueList();
  let min = Infinity;
  let max = -Infinity;
  for (const i of tiles) {
    if (isWaterTile(state, i)) issues.tile('on_water', i);
    const h = surfaceHeight(state, i);
    min = Math.min(min, h);
    max = Math.max(max, h);
  }
  if (max - min > BALANCE.terrain.slope.place) for (const i of tiles) issues.tile('too_steep', i);
  return issues.toArray();
}

/** The refusal of a placement whose footprint is not clear, or `null` when it may go ahead. */
function clearanceIssues(c: PlacementClearance, tiles: readonly TileIndex[], replace: boolean): Issue[] | null {
  if (canReplace(c)) {
    if (c.buildings.length === 0 || replace) return null;
    return [{ code: 'buildings_in_way', tiles: c.underBuildings.slice() }];
  }
  // Something no option clears: everything in the way is `occupied` (houses too), in footprint order.
  const occupied = new Set([...c.occupied, ...c.underBuildings]);
  const held = new Set(c.held);
  const lines = new Set(c.lines);
  const issues = new IssueList();
  for (const i of tiles) {
    if (occupied.has(i)) issues.tile('occupied', i);
    else if (held.has(i)) issues.tile('landfill_not_empty', i);
    else if (lines.has(i)) issues.tile('power_line', i);
  }
  return issues.toArray();
}

export const placeBuilding: CommandHandler<CommandOf<'placeBuilding'>> = {
  validate(state, cmd) {
    const { kind } = cmd;
    if (isCivicKind(kind)) {
      const owner = PLANNED_PLACEMENTS[kind];
      if (owner) return rejected('not_implemented', `placing ${kind} arrives with ${owner}`);
    } else if (!isUtilityKind(kind)) {
      return rejected('invalid_value', 'kind must be a utility or a civic building');
    }
    if (!Number.isInteger(cmd.x) || !Number.isInteger(cmd.y)) return rejected('invalid_value', 'x and y must be integers');
    if (cmd.replace !== undefined && typeof cmd.replace !== 'boolean') return rejected('invalid_value', 'replace must be true or false');
    const tiles = placementFootprint(state, kind, cmd.x, cmd.y);
    if (!tiles) {
      const { w, h } = placeableSpec(kind);
      return rejected('out_of_bounds', `a ${w}×${h} footprint at (${cmd.x}, ${cmd.y}) leaves the map`);
    }
    const terrain = placementTerrainIssues(state, tiles);
    if (!placementLayout(state, kind, cmd.x, cmd.y).shore) terrain.push({ code: 'beach_no_water', tiles: tiles.slice() });
    if (terrain.length > 0) return { ok: false, cost: 0, affected: [], issues: terrain };
    const c = placementClearance(state, tiles);
    const issues = clearanceIssues(c, tiles, cmd.replace === true);
    if (issues) return { ok: false, cost: 0, affected: [], issues };
    // The footprint first (in its order), then what a replaced 2×2 leaves outside it.
    const inside = new Set(tiles);
    const outside = c.demolished.filter((i) => !inside.has(i));
    return accepted(placeableSpec(kind).cost + c.demolition, [...tiles, ...outside]);
  },

  apply(state, cmd, validation, ctx) {
    const { world } = state;
    const tiles = placementFootprint(state, cmd.kind, cmd.x, cmd.y);
    if (!tiles) throw new Error('placeBuilding: the validated footprint left the map');
    // Validation let R/C/I buildings through only with `replace`: they go as the bulldozer takes them.
    const replaced = [...new Set(tiles.map((i) => world.building[i] ?? 0).filter((id) => id !== 0))].sort((a, b) => a - b);
    demolishBuildings(state, ctx, replaced);
    clearFootprint(state, ctx, tiles);
    const layout = placementLayout(state, cmd.kind, cmd.x, cmd.y);
    const building = isCivicKind(cmd.kind) ? placeCivic(state, ctx, cmd.kind, cmd.x, cmd.y, layout) : placeUtility(state, ctx, cmd);
    const parks = isParkBuilding(building) && parkStatus(state, building) === 'working';
    afterMapEdit(state, ctx, { tiles: validation.affected, roads: false, buildings: true, parks });
  },
};

/** Removes the zone (a landfill tile's too) and the tree of every footprint tile and marks it for redraw. */
function clearFootprint(state: GameState, ctx: ApplyContext, tiles: readonly TileIndex[]): void {
  const { world } = state;
  const { dirty } = ctx.changes;
  for (const i of tiles) {
    if (world.zone[i] !== ZoneType.None) {
      if (world.zone[i] === ZoneType.Landfill) markTileDirty(dirty, world, 'waste', i);
      setZone(world, i, ZoneType.None);
      markTileDirty(dirty, world, 'ground', i);
    }
    if (world.tree[i] !== 0) {
      world.tree[i] = 0;
      markTileDirty(dirty, world, 'decor', i);
    }
    markTileDirty(dirty, world, 'buildings', i);
  }
}

/** A utility works at once: no construction site. */
function placeUtility(state: GameState, ctx: ApplyContext, cmd: CommandOf<'placeBuilding'>): Building {
  const { w, h } = placeableSpec(cmd.kind);
  const building = addBuilding(state, {
    kind: cmd.kind,
    x: cmd.x,
    y: cmd.y,
    w,
    h,
    stage: 1,
    variant: nextU32(state.rng),
    state: 'active',
    readyAt: state.tick,
    bornAt: state.tick,
    troubleMonths: 0,
    ...initialFunding(state.economy.funding, cmd.kind),
  });
  ctx.changes.buildingsAdded.push(building.id);
  return building;
}
