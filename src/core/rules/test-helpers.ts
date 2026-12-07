// Fixtures for map command tests (not used by the game): a blank map with a known highway,
// buildings stamped directly, and a diff of base layers to check `affected`.

import { placeableSpec } from '../config/civic.ts';
import { createWorldChange } from '../events.ts';
import { recomputeFields } from '../sim/fields.ts';
import { initialFunding } from '../sim/funding.ts';
import { gridLabels, lineRoute } from '../sim/power-grid.ts';
import { pipeRoute } from '../sim/water-grid.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, type PlaceableKind, type TileIndex } from '../types.ts';
import { addBuilding, type Building, type NewBuilding } from '../world/buildings.ts';
import { PipeCode, PowerLineCode } from '../world/world.ts';
import { applyCommand } from './apply.ts';
import type { Command, ValidationResult } from './commands.ts';
import type { ApplyContext } from './registry.ts';
import { recomputeRoadNetwork } from './roads.ts';

export const BLANK_SIZE = 32;
export const HIGHWAY_ROW = 4;

/** 32×32 grass without trees, a horizontal highway on `highwayRow` (none for `null`), derived layers ready. */
export function blankGame(options: { highwayRow?: number | null; funds?: number } = {}): GameState {
  const state = createNewGame({ seed: 1, size: BLANK_SIZE });
  const { world } = state;
  world.tree.fill(0);
  world.road.fill(0);
  const row = options.highwayRow === undefined ? HIGHWAY_ROW : options.highwayRow;
  if (row !== null) {
    for (let x = 0; x < world.width; x++) world.road[row * world.width + x] = RoadType.Highway;
  }
  recomputeRoadNetwork(world);
  recomputeFields(state);
  if (options.funds !== undefined) state.economy.funds = options.funds;
  return state;
}

/**
 * Terrain for a beach at (x, y) (P5-01, AP-58): the map's water level becomes 1 m, every tile 1 m high, and the
 * `w` tiles of row `y − 1` from `x` water (0 m), so a 3×2 beach at (x, y) faces the water to the north. Nothing else
 * changes for the other kinds (`kind` other than `beach` is a no-op): flat land at 1 m is as flat as at 0 m.
 */
export function shoreFor(state: GameState, kind: PlaceableKind, x: number, y: number, w = 3): void {
  if (kind !== 'beach') return;
  const { world } = state;
  state.map.waterLevel = 1;
  world.elevation.fill(1);
  for (let k = 0; k < w; k++) world.elevation[(y - 1) * world.width + x + k] = 0;
}

export function newContext(): ApplyContext {
  return { changes: createWorldChange(), events: [] };
}

export interface RunResult {
  result: ValidationResult;
  ctx: ApplyContext;
  /** Funds before minus funds after. */
  spent: number;
}

/** Validates and applies `cmd` the way a tick does. */
export function run(state: GameState, cmd: Command): RunResult {
  const ctx = newContext();
  const before = state.economy.funds;
  const result = applyCommand(state, cmd, ctx);
  return { result, ctx, spent: before - state.economy.funds };
}

/**
 * Stamps a building (an active stage-1 R house unless `spec` says otherwise). Like `placeBuilding`, a kind
 * with funding of its own starts at its department's level (`initialFunding`, P3-02).
 */
export function stampBuilding(state: GameState, spec: Partial<NewBuilding> & Pick<NewBuilding, 'x' | 'y'>): Building {
  return addBuilding(state, {
    kind: 'R',
    w: 1,
    h: 1,
    stage: 1,
    variant: 0,
    state: 'active',
    readyAt: 0,
    bornAt: 0,
    troubleMonths: 0,
    ...initialFunding(state.economy.funding, spec.kind ?? 'R'),
    ...spec,
  });
}

/** Stamps an active building of a placeable kind with its catalog footprint (`extra` overrides fields). */
export function stampPlaceable(
  state: GameState,
  kind: PlaceableKind,
  x: number,
  y: number,
  extra: Partial<NewBuilding> = {},
): Building {
  const { w, h } = placeableSpec(kind);
  return stampBuilding(state, { kind, x, y, w, h, ...extra });
}

/**
 * The power plant of the test towns: a coal plant (4×4, the successor of the proto-2 2×2 plant; 6 000 MWh a
 * month, P3-10) in the top-right corner of a `blankGame`, right above the
 * highway: tiles (26..29, 0..3). Leaves (30, `HIGHWAY_ROW` − 1) free for a pump.
 */
export function stampPlant(state: GameState, x = 26, y = HIGHWAY_ROW - 4): Building {
  return stampPlaceable(state, 'coal_plant', x, y);
}

/**
 * Wires a test town: `wirePower` (P4-01: power goes through lines, buildings and zones, never along roads) and
 * `plumb` (P4-02: water only through pipes). The power half: every power grid
 * without a working plant gets a power line along `lineRoute` to the nearest powered grid, laid straight into the
 * layer (no command, no cost), then power and water are recomputed. Grids no route reaches stay as they are, and so
 * do the grids of the buildings in `apart` (a test's building meant to stand off every grid).
 * Returns the line tiles laid. Call it once the plants and zones of the town are in place.
 */
export function wire(state: GameState, apart: readonly Pick<Building, 'x' | 'y'>[] = []): number {
  return wirePower(state, apart) + plumb(state);
}

/**
 * Plumbs a test town (P4-02: water goes only through pipes): a pipe under every road and the highway, then every water
 * network joined to the main one (the most supply) along `pipeRoute`, laid straight into the layer (no command, no
 * cost); power and water recomputed. Returns the pipe tiles laid.
 */
export function plumb(state: GameState): number {
  const { world } = state;
  let laid = 0;
  for (let i = 0; i < world.road.length; i++) {
    if (world.road[i] === RoadType.None || world.pipe[i] === PipeCode.Pipe) continue;
    world.pipe[i] = PipeCode.Pipe;
    laid += 1;
  }
  const failed = new Set<number>();
  for (;;) {
    recomputeUtilities(state);
    const grids = state.stats.waterGrids;
    if (grids.length <= 1) return laid;
    let main = 1;
    grids.forEach((g, k) => {
      if (g.supply > (grids[main - 1]?.supply ?? 0)) main = k + 1;
    });
    const from = grids.findIndex((_, k) => k + 1 !== main && !failed.has(k + 1)) + 1;
    if (from === 0) return laid;
    const route = pipeRoute(state, from, (n) => n === main);
    let added = 0;
    for (const t of route ?? []) {
      const i = t.y * world.width + t.x;
      if (world.pipe[i] === PipeCode.Pipe) continue;
      world.pipe[i] = PipeCode.Pipe;
      added += 1;
    }
    if (added === 0) failed.add(from);
    laid += added;
  }
}

/** The power half of `wire`. */
export function wirePower(state: GameState, apart: readonly Pick<Building, 'x' | 'y'>[] = []): number {
  let laid = 0;
  const failed = new Set<TileIndex>();
  for (;;) {
    recomputeUtilities(state);
    const grids = state.stats.powerGrids;
    if (!grids.some((g) => g.supply > 0)) return laid;
    const { label } = gridLabels(state);
    // Grids of the buildings to keep apart are left alone.
    const kept = new Set(apart.map((b) => label[b.y * state.world.width + b.x]));
    // The first unpowered grid (by its first tile) not tried yet.
    let from = 0;
    let first = -1;
    for (let i = 0; i < label.length && from === 0; i++) {
      const g = label[i]!;
      if (g === 0 || kept.has(g) || (grids[g - 1]?.supply ?? 0) > 0 || failed.has(i)) continue;
      if (label.indexOf(g) !== i) continue;
      from = g;
      first = i;
    }
    if (from === 0) return laid;
    const route = lineRoute(state, from, (g) => (grids[g - 1]?.supply ?? 0) > 0);
    if (!route) {
      failed.add(first);
      continue;
    }
    const { world } = state;
    const before = laid;
    for (const t of route) {
      const i = t.y * world.width + t.x;
      if (world.road[i] !== RoadType.None || world.zone[i] !== 0 || world.building[i] !== 0 || world.powerLine[i] !== 0) continue;
      world.powerLine[i] = PowerLineCode.Line;
      world.tree[i] = 0;
      laid += 1;
    }
    if (laid === before) failed.add(first);
  }
}

const BASE_LAYERS = ['zone', 'road', 'building', 'tree'] as const;

export type BaseSnapshot = Record<(typeof BASE_LAYERS)[number], ArrayLike<number>>;

export function snapshotBase(state: GameState): BaseSnapshot {
  const { world } = state;
  return { zone: world.zone.slice(), road: world.road.slice(), building: world.building.slice(), tree: world.tree.slice() };
}

/** Tiles whose base layers differ from `before`, ascending. */
export function changedTiles(before: BaseSnapshot, state: GameState): TileIndex[] {
  const tiles: TileIndex[] = [];
  const size = state.world.width * state.world.height;
  for (let i = 0; i < size; i++) {
    if (BASE_LAYERS.some((layer) => before[layer][i] !== state.world[layer][i])) tiles.push(i);
  }
  return tiles;
}
