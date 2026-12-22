// What the demand panel's fix button does (UX review, Medium 5): the core names a fix for the main driver
// of a zone's demand (`DemandFix`); here it becomes a tool with its map, the budget or a map. Pure, tested.
// P5-04: a capped zone's fix — a park for homes (the Medium Plaza: 4 000 of relief for §210, the most a § of the small
// parks, BALANCE §12), the road tool for a road to the map edge (offices).

import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND } from '../core/config/civic.ts';
import type { BuildTarget } from '../core/contracts.ts';
import type { DemandFix } from '../core/sim/economy.ts';
import type { ToolId } from '../game/tools/index.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import { BUILD_TOOL, CONTEXT_MAP } from './actions.ts';

export type DemandFixAction =
  | { kind: 'tool'; tool: ToolId; map: OverlayMode | null }
  | { kind: 'budget'; tab: 'overview' }
  | { kind: 'map'; map: OverlayMode };

const ZONE_TOOLS: Record<'zone_R' | 'zone_C' | 'zone_I', ToolId> = { zone_R: 'zone-r', zone_C: 'zone-c', zone_I: 'zone-i' };

type BuildFix = 'road' | 'power' | 'water' | 'park' | 'edge_road';

/** The build target of a fix: the road, the power plant / water building the toolbar places, a park. */
const TARGET: Record<BuildFix, BuildTarget> = { road: 'road', power: DEFAULT_POWER_KIND, water: DEFAULT_WATER_KIND, park: 'plaza', edge_road: 'road' };

function build(fix: BuildFix): DemandFixAction {
  const tool = BUILD_TOOL[TARGET[fix]];
  return { kind: 'tool', tool, map: CONTEXT_MAP[tool] ?? null };
}

/** The button of a fix: zone tools show their own zoning view (no map), builds their context map (P2-D47). */
export function demandFixAction(fix: DemandFix): DemandFixAction {
  switch (fix) {
    case 'zone_R':
    case 'zone_C':
    case 'zone_I':
      return { kind: 'tool', tool: ZONE_TOOLS[fix], map: null };
    case 'road':
    case 'power':
    case 'water':
    case 'park':
    case 'edge_road':
      return build(fix);
    case 'taxes':
      return { kind: 'budget', tab: 'overview' };
    case 'desirability':
      return { kind: 'map', map: 'desirability' };
  }
}
