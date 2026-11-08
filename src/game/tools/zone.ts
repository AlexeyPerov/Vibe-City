// zone-r / zone-c / zone-i (1, 2, 3): a drag rectangle → `zone`. Roads, buildings and tiles already
// in this zone are skipped by the core (red / free).

import type { ZoneKey } from '../../core/types.ts';
import { rectFromCorners } from './geometry.ts';
import type { Tool, ToolId } from './types.ts';

function zoneTool(id: ToolId, zone: ZoneKey): Tool {
  return {
    id,
    build: true,
    frame: 'area',
    target(_state, g) {
      const rect = rectFromCorners(g.start, g.end);
      return { cmd: { type: 'zone', rect, zone }, area: rect, outline: null };
    },
  };
}

export const zoneRTool = zoneTool('zone-r', 'R');
export const zoneCTool = zoneTool('zone-c', 'C');
export const zoneITool = zoneTool('zone-i', 'I');
