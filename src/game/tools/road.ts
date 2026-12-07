// road (R): an L-shaped path from the press to the cursor, the longer axis first; Shift swaps the
// order (GAME_DESIGN §12). Existing roads and the highway on the path are free (the core skips them).
// Over water the road is a bridge (P5-01): the tooltip names its length and price.

import { roadTilesCost } from '../../core/rules/cmd-roads.ts';
import { isWaterTile } from '../../core/world/terrain.ts';
import { boundsOf, lPath } from './geometry.ts';
import type { Tool } from './types.ts';

export const roadTool: Tool = {
  id: 'road',
  build: true,
  frame: 'tile',
  target(_state, g) {
    const path = lPath(g.start, g.end, g.shift);
    return { cmd: { type: 'buildRoad', path }, area: boundsOf(path), cells: path, outline: null };
  },
  // A bridge (P5-01): how many of the new tiles span water and what they cost (×5 a tile, AP-45).
  inform(state, _target, result) {
    const bridge = result.affected.filter((i) => isWaterTile(state, i));
    if (bridge.length === 0) return null;
    return { type: 'road', bridgeTiles: bridge.length, bridgeCost: roadTilesCost(state, bridge) };
  },
};
