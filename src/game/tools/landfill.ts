// landfill (waste family, B): a drag rectangle → `zoneLandfill` (P2-09, GAME_DESIGN proto-2 §5.3).
// Grass, trees and empty R/C/I lots become landfill at a price per tile; roads, buildings and tiles
// already landfill are skipped by the core (red / free). The preview adds what the new tiles cost a
// month at the current waste funding, hold and take a month, and how many have no road to take waste
// (`landfillOutlook`), and the nuisance it would add to homes, shops and lots around it (`landfillHarm`,
// P2-D55: the preview's footprint and the tooltip line). A landfill that still holds waste is never removed by any tool: the core refuses
// dezoning, rezoning, paving, building over or bulldozing it (`landfill_not_empty`).

import { landfillHarm } from '../../core/sim/placement-effects.ts';
import { landfillOutlook } from '../../core/sim/placement.ts';
import { rectFromCorners } from './geometry.ts';
import type { Tool } from './types.ts';

export const landfillTool: Tool = {
  id: 'landfill',
  build: true,
  frame: 'area',
  target(_state, g) {
    const rect = rectFromCorners(g.start, g.end);
    return { cmd: { type: 'zoneLandfill', rect }, area: rect, outline: null };
  },
  inform(state, target, result, memo) {
    // Also when the money is short: the player still sees what the tiles would cost and hold.
    if (result.affected.length === 0) return null;
    const tiles = result.affected;
    const harm = memo ? memo.get(`landfill:${JSON.stringify(target.cmd)}`, () => landfillHarm(state, tiles)) : landfillHarm(state, tiles);
    return { type: 'landfill', outlook: landfillOutlook(state, tiles), harm };
  },
};
