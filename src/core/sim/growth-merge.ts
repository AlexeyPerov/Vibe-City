// Merging four stage-3 buildings into one 2×2 (GAME_DESIGN §6.4, D-07). Checked when the monthly
// pass reaches a stage-3 building: the four squares containing its tile are tried in a fixed order
// and the first one that qualifies may merge (one chance draw). Proto-2 §1: only on four `high` lots.

import { BALANCE } from '../config/balance.ts';
import { nextFloat } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { zoneTypeOf, type TileCoord, type ZoneKey } from '../types.ts';
import { getBuildingAt } from '../world/buildings.ts';
import { inBounds } from '../world/world.ts';
import { mergeBuildings } from './growth-actions.ts';
import {
  checkCapacity,
  checkRequirements,
  densityBlock,
  extraConsumption,
  isZoneBuilding,
  type GrowthBlock,
  type ZoneBuilding,
} from './growth-rules.ts';

const G = BALANCE.growth;

/** Top-left corners of the 2×2 squares containing (x, y): the tile as top-left, top-right, bottom-left, bottom-right corner. */
export function mergeSquares(x: number, y: number): TileCoord[] {
  return [
    { x, y },
    { x: x - 1, y },
    { x, y: y - 1 },
    { x: x - 1, y: y - 1 },
  ];
}

/** The four buildings of the square if all are active 1×1 stage-3 `kind` buildings on `kind` tiles, else null. */
export function squareBuildings(state: GameState, kind: ZoneKey, x: number, y: number): ZoneBuilding[] | null {
  const { world } = state;
  if (!inBounds(world, x, y) || !inBounds(world, x + 1, y + 1)) return null;
  const zone = zoneTypeOf(kind);
  const parts: ZoneBuilding[] = [];
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const b = getBuildingAt(state, x + dx, y + dy);
      if (!b || !isZoneBuilding(b) || b.kind !== kind || b.w !== 1 || b.state !== 'active' || b.level !== 3) return null;
      if (world.zone[(y + dy) * world.width + x + dx] !== zone) return null;
      parts.push(b);
    }
  }
  return parts;
}

/** Average desirability of the four tiles of the square. */
export function squareDesirability(state: GameState, x: number, y: number): number {
  const { width, desirability } = state.world;
  const i = y * width + x;
  return ((desirability[i] ?? 0) + (desirability[i + 1] ?? 0) + (desirability[i + width] ?? 0) + (desirability[i + width + 1] ?? 0)) / 4;
}

/**
 * Reasons the square with top-left (x, y) does not merge into a 2×2 `kind` building (empty: it may):
 * four partners, `high` density on all four lots (alone, proto-2 §1), each partner meeting its own
 * requirements (stage 3 = those of a 2×2), average desirability, demand and spare capacity for the
 * extra consumption.
 */
export function checkMergeSquare(state: GameState, kind: ZoneKey, x: number, y: number): GrowthBlock[] {
  const parts = squareBuildings(state, kind, x, y);
  if (!parts) return [{ code: 'no_merge_partners' }];
  const limit = densityBlock(state.world, { x, y, w: 2, h: 2 }, 'big');
  if (limit) return [limit];
  const out: GrowthBlock[] = [];
  for (const p of parts) {
    for (const block of checkRequirements(state, p)) if (!out.some((o) => o.code === block.code)) out.push(block);
  }
  const desirability = squareDesirability(state, x, y);
  const threshold = G.levelThreshold[kind].big;
  if (desirability < threshold) out.push({ code: 'low_desirability', value: desirability, required: threshold });
  const demand = state.economy.demand[kind];
  if (demand < G.merge.minDemand) out.push({ code: 'low_demand', value: demand, required: G.merge.minDemand });
  return checkCapacity(state, parts, { kind, level: 3, w: 2, h: 2 }, out);
}

/** First square containing the building's tile that may merge (in `mergeSquares` order), or null. */
export function findMergeSquare(state: GameState, b: ZoneBuilding): TileCoord | null {
  if (b.w !== 1 || b.level !== 3 || b.state !== 'active') return null;
  for (const square of mergeSquares(b.x, b.y)) {
    if (checkMergeSquare(state, b.kind, square.x, square.y).length === 0) return square;
  }
  return null;
}

/** GAME_DESIGN §6.4: with chance `merge.base` the first qualifying square becomes a 2×2. Returns whether it merged. */
export function tryMerge(state: GameState, ctx: ApplyContext, b: ZoneBuilding): boolean {
  const square = findMergeSquare(state, b);
  if (!square || nextFloat(state.rng) >= G.merge.base) return false;
  const parts = squareBuildings(state, b.kind, square.x, square.y);
  if (!parts) return false;
  const big = { kind: b.kind, level: 3, w: 2, h: 2 } as const;
  const extra = { power: extraConsumption(parts, big, 'power'), water: extraConsumption(parts, big, 'water') };
  mergeBuildings(state, ctx, parts, square.x, square.y, extra);
  return true;
}
