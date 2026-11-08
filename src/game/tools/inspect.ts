// inspect (Q): a click selects a tile (`session.selectedTile`, read by the info panel T13 and the
// inspector T15). No command; the selection is outlined — the whole building when there is one.

import type { GameState } from '../../core/state.ts';
import type { TileCoord, TileRect } from '../../core/types.ts';
import { inBounds } from '../../core/world/world.ts';
import { buildingRectAt, tileRect } from './geometry.ts';
import type { Tool } from './types.ts';

export const inspectTool: Tool = {
  id: 'inspect',
  build: false,
  frame: 'tile',
  target: (_state, g) => ({ cmd: null, area: tileRect(g.end), outline: null }),
};

/** Outline of the selected tile: its building's footprint, or the tile itself. */
export function selectionOutline(state: GameState, tile: TileCoord | null): TileRect | null {
  if (!tile || !inBounds(state.world, tile.x, tile.y)) return null;
  return buildingRectAt(state, tile) ?? tileRect(tile);
}
