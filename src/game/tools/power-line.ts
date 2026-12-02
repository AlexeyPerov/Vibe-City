// power line (Power family, P): an L-shaped path from the press to the cursor, the longer axis first; Shift swaps the
// order, as the road tool (GAME_DESIGN proto-4 §2, P4-01). Bare land and trees take a line at 2 a tile; roads,
// zones, buildings and lines on the path are skipped for free (the core decides). The tooltip adds the upkeep, the
// skipped tiles and what the line connects (`lineOutlook`).

import { lineOutlook } from '../../core/sim/placement.ts';
import { boundsOf, lPath } from './geometry.ts';
import type { Tool } from './types.ts';

export const powerLineTool: Tool = {
  id: 'power-line',
  build: true,
  frame: 'tile',
  target(_state, g) {
    const path = lPath(g.start, g.end, g.shift);
    return { cmd: { type: 'buildPowerLine', path }, area: boundsOf(path), cells: path, outline: null };
  },
  inform(state, target, result) {
    if (target.cmd.type !== 'buildPowerLine') return null;
    const { width, height } = state.world;
    const inside = target.cmd.path.filter((t) => t.x >= 0 && t.y >= 0 && t.x < width && t.y < height);
    const path = new Set(inside.map((t) => t.y * width + t.x)).size;
    return { type: 'line', outlook: lineOutlook(state, result.affected, path) };
  },
};
