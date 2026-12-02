// bulldoze (X): a drag rectangle → `bulldoze`. A building touched by one tile goes as a whole: the
// core puts its whole footprint into `affected`, and a single tile over a building also outlines it. On the
// Underground view (P4-02) it takes the pipes of the rectangle out instead (`removePipes`) and nothing above them.

import { buildingRectAt, rectFromCorners, sameTile } from './geometry.ts';
import { DEFAULT_TOOL_OPTIONS, type Tool } from './types.ts';

export const bulldozeTool: Tool = {
  id: 'bulldoze',
  build: true,
  frame: 'area',
  target(state, g, options = DEFAULT_TOOL_OPTIONS) {
    const rect = rectFromCorners(g.start, g.end);
    if (options.underground) return { cmd: { type: 'removePipes', rect }, area: rect, outline: null };
    const outline = sameTile(g.start, g.end) ? buildingRectAt(state, g.end) : null;
    return { cmd: { type: 'bulldoze', rect }, area: rect, outline };
  },
};
