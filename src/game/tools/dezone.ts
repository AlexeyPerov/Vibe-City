// dezone (4): a drag rectangle → `dezone`. Unzoned tiles are skipped for free, zoned tiles under a
// building are `occupied` (bulldoze first).

import { rectFromCorners } from './geometry.ts';
import type { Tool } from './types.ts';

export const dezoneTool: Tool = {
  id: 'dezone',
  build: true,
  frame: 'area',
  target(_state, g) {
    const rect = rectFromCorners(g.start, g.end);
    return { cmd: { type: 'dezone', rect }, area: rect, outline: null };
  },
};
