// Fixtures for map command tests (not used by the game): a blank map with a known highway,
// buildings stamped directly, and a diff of base layers to check `affected`.

import { createWorldChange } from '../events.ts';
import { recomputeFields } from '../sim/fields.ts';
import { createNewGame, type GameState } from '../state.ts';
import { RoadType, type TileIndex } from '../types.ts';
import { addBuilding, type Building, type NewBuilding } from '../world/buildings.ts';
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

/** Stamps a building (an active stage-1 R house unless `spec` says otherwise). */
export function stampBuilding(state: GameState, spec: Partial<NewBuilding> & Pick<NewBuilding, 'x' | 'y'>): Building {
  return addBuilding(state, {
    kind: 'R',
    w: 1,
    h: 1,
    level: 1,
    variant: 0,
    state: 'active',
    readyAt: 0,
    bornAt: 0,
    troubleMonths: 0,
    ...spec,
  });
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
