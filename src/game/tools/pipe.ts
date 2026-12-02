// water pipe (Water family, U): an L-shaped path from the press to the cursor, the longer axis first; Shift swaps the
// order, as the road tool (GAME_DESIGN proto-4 §3, P4-02). Pipes lie under anything at 11 a tile; whole pipes on the
// path are free, broken ones are laid again (the core decides). The tool shows the Underground view while it is in
// use and puts the previous map back after it (the HUD, `context-map.ts`). The tooltip adds the upkeep, the skipped
// and relaid tiles and the networks it joins (`pipeOutlook`).

import { pipeOutlook } from '../../core/sim/placement.ts';
import { boundsOf, lPath } from './geometry.ts';
import type { Tool } from './types.ts';

export const pipeTool: Tool = {
  id: 'pipe',
  build: true,
  frame: 'tile',
  target(_state, g) {
    const path = lPath(g.start, g.end, g.shift);
    return { cmd: { type: 'buildPipe', path }, area: boundsOf(path), cells: path, outline: null };
  },
  inform(state, target, result) {
    if (target.cmd.type !== 'buildPipe') return null;
    const { width, height } = state.world;
    const inside = target.cmd.path.filter((t) => t.x >= 0 && t.y >= 0 && t.x < width && t.y < height);
    const path = new Set(inside.map((t) => t.y * width + t.x)).size;
    return { type: 'pipe', outlook: pipeOutlook(state, result.affected, path) };
  },
};
