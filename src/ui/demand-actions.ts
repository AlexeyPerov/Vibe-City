// What the demand panel's fix button does (UX review, Medium 5): the core names a fix for the main driver
// of a zone's demand (`DemandFix`); here it becomes a tool with its map, the budget or a map. Pure, tested.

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

/** The build target of a fix: the road, or the power plant / water building the toolbar places. */
const TARGET: Record<'road' | 'power' | 'water', BuildTarget> = { road: 'road', power: DEFAULT_POWER_KIND, water: DEFAULT_WATER_KIND };

function build(fix: 'road' | 'power' | 'water'): DemandFixAction {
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
      return build(fix);
    case 'taxes':
      return { kind: 'budget', tab: 'overview' };
    case 'desirability':
      return { kind: 'map', map: 'desirability' };
  }
}
