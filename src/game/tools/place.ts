// place-power (P) / place-water (U): the footprint follows the cursor (anchor = its top-left tile =
// the tile under the cursor); releasing LMB places it with `placeBuilding`. A footprint out of reach of
// the road network is allowed but warned about (`off_network`, T20): the building would not work.

import { BALANCE } from '../../core/config/balance.ts';
import { inNetwork } from '../../core/sim/utilities.ts';
import type { UtilityKind } from '../../core/types.ts';
import type { Tool, ToolId } from './types.ts';

function placeTool(id: ToolId, kind: UtilityKind): Tool {
  return {
    id,
    build: true,
    frame: 'none',
    target(state, g) {
      const { w, h } = BALANCE.utilities[kind];
      const rect = { x: g.end.x, y: g.end.y, w, h };
      const { world } = state;
      const inside = rect.x >= 0 && rect.y >= 0 && rect.x + w <= world.width && rect.y + h <= world.height;
      const cmd = { type: 'placeBuilding', kind, x: g.end.x, y: g.end.y } as const;
      return inside && !inNetwork(world, rect)
        ? { cmd, area: rect, outline: rect, warning: 'off_network' }
        : { cmd, area: rect, outline: rect };
    },
  };
}

export const placePowerTool = placeTool('place-power', 'power_plant');
export const placeWaterTool = placeTool('place-water', 'water_pump');
