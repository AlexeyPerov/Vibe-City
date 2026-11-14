// What the demand panel's fix button does (UX review, Medium 5): the core names a fix for the main driver
// of a zone's demand (`DemandFix`); here it becomes a tool with its map, the budget or a map. Pure, tested.

import type { DemandFix } from '../core/sim/economy.ts';
import type { ToolId } from '../game/tools/index.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import { BUILD_TOOL, CONTEXT_MAP } from './actions.ts';

export type DemandFixAction =
  | { kind: 'tool'; tool: ToolId; map: OverlayMode | null }
  | { kind: 'budget'; tab: 'overview' }
  | { kind: 'map'; map: OverlayMode };

const ZONE_TOOLS: Record<'zone_R' | 'zone_C' | 'zone_I', ToolId> = { zone_R: 'zone-r', zone_C: 'zone-c', zone_I: 'zone-i' };

function build(target: 'road' | 'power_plant' | 'water_pump'): DemandFixAction {
  const tool = BUILD_TOOL[target];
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
    case 'power_plant':
    case 'water_pump':
      return build(fix);
    case 'taxes':
      return { kind: 'budget', tab: 'overview' };
    case 'desirability':
      return { kind: 'map', map: 'desirability' };
  }
}
