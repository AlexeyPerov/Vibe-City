// zone-r / zone-c / zone-i (1, 2, 3): a drag rectangle → `zone` at the density chosen in the HUD
// (P2-09, GAME_DESIGN proto-2 §1). Roads, buildings and tiles already in this zone and density are
// skipped by the core (red / free); empty lots of this zone at another density change to the chosen
// one and are paid for. The density of a built lot changes with `setZoneDensity`.

import type { ZoneKey } from '../../core/types.ts';
import { rectFromCorners } from './geometry.ts';
import { DEFAULT_TOOL_OPTIONS, type Tool, type ToolId } from './types.ts';

function zoneTool(id: ToolId, zone: ZoneKey): Tool {
  return {
    id,
    build: true,
    frame: 'area',
    target(_state, g, options = DEFAULT_TOOL_OPTIONS) {
      const rect = rectFromCorners(g.start, g.end);
      return { cmd: { type: 'zone', rect, zone, density: options.zoneDensity }, area: rect, outline: null };
    },
  };
}

export const zoneRTool = zoneTool('zone-r', 'R');
export const zoneCTool = zoneTool('zone-c', 'C');
export const zoneITool = zoneTool('zone-i', 'I');
