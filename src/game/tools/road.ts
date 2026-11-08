// road (R): an L-shaped path from the press to the cursor, the longer axis first; Shift swaps the
// order (GAME_DESIGN §12). Existing roads and the highway on the path are free (the core skips them).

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
};
