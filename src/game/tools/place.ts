// Placement tools: the utilities place-power (P) / place-water (U) and, with P2-09, every civic kind —
// park and plaza, police, fire station, school, hospital, recycling center and incinerator. The
// footprint follows the cursor (anchor = its top-left tile = the tile under the cursor); releasing LMB
// places it with `placeBuilding`. The preview shows what the building would have there now
// (`placementOutlook`, core/sim/placement.ts): upkeep at the current funding, capacity, the reach as a
// dashed frame, and warnings for a missing road, power, water or funding — they never block placing:
// the building would stand idle (facilityStatus) until it gets them.
// Empty zoned lots and trees under the footprint are cleared by the placement itself; R/C/I buildings in
// the way are replaced only while Shift is held (`replace`, DECISIONS P2-D53): without it they are red
// and the tooltip says how to replace them; with it they turn the demolition colour and the price adds
// their demolition (`PlacementOutlook.clearance`).
// What it would do around it (P2-D55, `placementEffect`): a power plant's or an incinerator's pollution
// footprint and the homes, shops and lots it would cost desirability; how many more people a service
// building would serve now; the home and shop lots a park would lift. Kept in the controller's memo per
// anchor and moment (the service allocation of the moment once for every anchor).

import { placeableSpec } from '../../core/config/civic.ts';
import type { Command, CommandOf } from '../../core/rules/commands.ts';
import { workingParks } from '../../core/sim/parks.ts';
import { placementEffect, serviceBase, type EffectContext, type PlacementEffect } from '../../core/sim/placement-effects.ts';
import { placementOutlook, type PlacementOutlook } from '../../core/sim/placement.ts';
import type { GameState } from '../../core/state.ts';
import type { PlaceableKind } from '../../core/types.ts';
import type { PreviewMemo, Tool, ToolId } from './types.ts';

function onMap(state: GameState, x: number, y: number, w: number, h: number): boolean {
  const { width, height } = state.world;
  return x >= 0 && y >= 0 && x + w <= width && y + h <= height;
}

/** What the placement would do around it; with a memo, once per anchor and moment, from the moment's allocation. */
function effectOf(state: GameState, cmd: CommandOf<'placeBuilding'>, outlook: PlacementOutlook, memo?: PreviewMemo): PlacementEffect | null {
  const ctx: EffectContext = { replaced: cmd.replace ? outlook.clearance : null };
  if (memo) {
    ctx.serviceBase = (service) => memo.get(`service:${service}`, () => serviceBase(state, service));
    ctx.parks = () => memo.get('parks', () => workingParks(state));
  }
  const make = (): PlacementEffect | null => placementEffect(state, cmd.kind, cmd.x, cmd.y, ctx);
  return memo ? memo.get(`effect:${cmd.kind}:${cmd.x},${cmd.y}:${cmd.replace ? 'replace' : ''}`, make) : make();
}

function placeTool(id: ToolId, kind: PlaceableKind): Tool {
  return {
    id,
    build: true,
    frame: 'none',
    target(state, g) {
      const { w, h } = placeableSpec(kind);
      const rect = { x: g.end.x, y: g.end.y, w, h };
      // Shift asks to replace what is in the way; without it the command is the plain one.
      const cmd: Command = g.shift
        ? { type: 'placeBuilding', kind, x: g.end.x, y: g.end.y, replace: true }
        : { type: 'placeBuilding', kind, x: g.end.x, y: g.end.y };
      if (!onMap(state, rect.x, rect.y, w, h)) return { cmd, area: rect, outline: rect }; // out_of_bounds instead
      const { reach, gaps } = placementOutlook(state, kind, rect.x, rect.y);
      return { cmd, area: rect, outline: rect, reach, warnings: gaps };
    },
    inform(state, target, result, memo) {
      const { cmd } = target;
      if (cmd.type !== 'placeBuilding') return null;
      const { w, h } = placeableSpec(cmd.kind);
      if (!onMap(state, cmd.x, cmd.y, w, h)) return null;
      const outlook = placementOutlook(state, cmd.kind, cmd.x, cmd.y);
      // Only for a placement that would happen (also when just the money is short), like the warnings.
      const effect = result.affected.length > 0 ? effectOf(state, cmd, outlook, memo) : null;
      return { type: 'placement', outlook, effect };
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
