// zone-r / zone-c / zone-i (1, 2, 3): a drag rectangle → `zone` at the density chosen in the HUD
// (P2-09, GAME_DESIGN proto-2 §1). Roads, buildings and tiles already in this zone and density are
// skipped by the core (red / free); empty lots of this zone at another density change to the chosen
// one and are paid for. The density of a built lot changes with `setZoneDensity`.
// Lots beyond road reach are zoned and paid for like any other, but get no building until a road
// connected to the highway comes within the access radius: the preview draws them amber and the
// tooltip counts them, telling apart lots with an unconnected road nearby (`zoneOutlook`).
// Industrial zoning also shows what its industry would pollute once it stands — each new I lot a building of
// the highest stage its density allows (`industryHarm`, P2-D55, P3-08): the footprint and the homes, shops and lots.

import { industryHarm, type IndustryHarm } from '../../core/sim/placement-effects.ts';
import { zoneOutlook } from '../../core/sim/placement.ts';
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
    inform(state, target, result, memo) {
      // Also when the money is short, like the landfill: the player still learns which lots would idle.
      if (result.affected.length === 0) return null;
      const lots = result.affected;
      const cmd = target.cmd;
      const density = cmd.type === 'zone' ? (cmd.density ?? 'low') : 'low';
      const make = (): IndustryHarm => industryHarm(state, lots, density);
      const harm = zone !== 'I' ? null : memo ? memo.get(`industry:${JSON.stringify(cmd)}`, make) : make();
      return { type: 'zone', outlook: zoneOutlook(state, lots), harm };
    },
  };
}

export const zoneRTool = zoneTool('zone-r', 'R');
export const zoneCTool = zoneTool('zone-c', 'C');
export const zoneITool = zoneTool('zone-i', 'I');
