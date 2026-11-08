// place-power (P) / place-water (U): the footprint follows the cursor (anchor = its top-left tile =
// the tile under the cursor); releasing LMB places it with `placeBuilding`. Until T06 registers that
// command the core answers `not_implemented`, and the preview shows it as an error.

import { BALANCE } from '../../core/config/balance.ts';
import type { UtilityKind } from '../../core/types.ts';
import type { Tool, ToolId } from './types.ts';

function placeTool(id: ToolId, kind: UtilityKind): Tool {
  return {
    id,
    build: true,
    frame: 'none',
    target(_state, g) {
      const { w, h } = BALANCE.utilities[kind];
      const rect = { x: g.end.x, y: g.end.y, w, h };
      return { cmd: { type: 'placeBuilding', kind, x: g.end.x, y: g.end.y }, area: rect, outline: rect };
    },
  };
}

export const placePowerTool = placeTool('place-power', 'power_plant');
export const placeWaterTool = placeTool('place-water', 'water_pump');
