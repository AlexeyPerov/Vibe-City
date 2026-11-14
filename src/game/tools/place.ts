// Placement tools: the utilities place-power (P) / place-water (U) and, with P2-09, every civic kind —
// park and plaza, police, fire station, school, hospital, recycling center and incinerator. The
// footprint follows the cursor (anchor = its top-left tile = the tile under the cursor); releasing LMB
// places it with `placeBuilding`. The preview shows what the building would have there now
// (`placementOutlook`, core/sim/placement.ts): upkeep at the current funding, capacity, the reach as a
// dashed frame, and warnings for a missing road, power, water or funding — they never block placing:
// the building would stand idle (facilityStatus) until it gets them.

import { placeableSpec } from '../../core/config/civic.ts';
import { placementOutlook } from '../../core/sim/placement.ts';
import type { GameState } from '../../core/state.ts';
import type { PlaceableKind } from '../../core/types.ts';
import type { Tool, ToolId } from './types.ts';

function onMap(state: GameState, x: number, y: number, w: number, h: number): boolean {
  const { width, height } = state.world;
  return x >= 0 && y >= 0 && x + w <= width && y + h <= height;
}

function placeTool(id: ToolId, kind: PlaceableKind): Tool {
  return {
    id,
    build: true,
    frame: 'none',
    target(state, g) {
      const { w, h } = placeableSpec(kind);
      const rect = { x: g.end.x, y: g.end.y, w, h };
      const cmd = { type: 'placeBuilding', kind, x: g.end.x, y: g.end.y } as const;
      if (!onMap(state, rect.x, rect.y, w, h)) return { cmd, area: rect, outline: rect }; // out_of_bounds instead
      const { reach, gaps } = placementOutlook(state, kind, rect.x, rect.y);
      return { cmd, area: rect, outline: rect, reach, warnings: gaps };
    },
    inform(state, target) {
      const { cmd } = target;
      if (cmd.type !== 'placeBuilding') return null;
      const { w, h } = placeableSpec(cmd.kind);
      if (!onMap(state, cmd.x, cmd.y, w, h)) return null;
      return { type: 'placement', outlook: placementOutlook(state, cmd.kind, cmd.x, cmd.y) };
    },
  };
}

export const placePowerTool = placeTool('place-power', 'power_plant');
export const placeWaterTool = placeTool('place-water', 'water_pump');
export const placeParkTool = placeTool('place-park', 'park');
export const placePlazaTool = placeTool('place-plaza', 'plaza');
export const placePoliceTool = placeTool('place-police', 'police_station');
export const placeFireTool = placeTool('place-fire', 'fire_station');
export const placeSchoolTool = placeTool('place-school', 'school');
export const placeHospitalTool = placeTool('place-hospital', 'hospital');
export const placeRecyclingTool = placeTool('place-recycling', 'recycling_center');
export const placeIncineratorTool = placeTool('place-incinerator', 'incinerator');

/** The kind each placement tool places. */
export const PLACED_KIND: Readonly<Partial<Record<ToolId, PlaceableKind>>> = {
  'place-power': 'power_plant',
  'place-water': 'water_pump',
  'place-park': 'park',
  'place-plaza': 'plaza',
  'place-police': 'police_station',
  'place-fire': 'fire_station',
  'place-school': 'school',
  'place-hospital': 'hospital',
  'place-recycling': 'recycling_center',
  'place-incinerator': 'incinerator',
};
