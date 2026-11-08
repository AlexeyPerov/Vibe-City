// bulldoze (X): a drag rectangle → `bulldoze`. A building touched by one tile goes as a whole: the
// core puts its whole footprint into `affected`, and a single tile over a building also outlines it.

import { buildingRectAt, rectFromCorners, sameTile } from './geometry.ts';
import type { Tool } from './types.ts';

export const bulldozeTool: Tool = {
  id: 'bulldoze',
  build: true,
  frame: 'area',
  target(state, g) {
    const rect = rectFromCorners(g.start, g.end);
    const outline = sameTile(g.start, g.end) ? buildingRectAt(state, g.end) : null;
    return { cmd: { type: 'bulldoze', rect }, area: rect, outline };
  },
};
