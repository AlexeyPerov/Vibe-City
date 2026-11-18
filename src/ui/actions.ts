// What the HUD's fix buttons do (the city summary, the notifications, the services window): pick the
// build tool that fixes something together with the map that shows it, or just show a map. One table
// of build targets → tools, and one of tools → the map that goes with them (the context map).

import { PLACEABLE_KINDS, placeableSpec, type KindRole } from '../core/config/civic.ts';
import type { BuildTarget } from '../core/contracts.ts';
import type { ServiceKind } from '../core/types.ts';
import type { ToolId } from '../game/tools/index.ts';
import type { UiBridge } from '../game/ui-bridge.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import type { HudContext } from './session-context.ts';

/** The toolbar tool of each role until P3-13's palettes offer every kind (parks: by size, see below). */
const ROLE_TOOL: Record<Exclude<KindRole, 'parks' | 'waste'>, ToolId> = {
  police: 'place-police',
  fire: 'place-fire',
  education: 'place-school',
  health: 'place-hospital',
  power: 'place-power',
  water: 'place-water',
};

/** The tool that places a kind or, until P3-13, the one that places another kind of the same role. */
function toolOfKind(kind: (typeof PLACEABLE_KINDS)[number]): ToolId {
  const spec = placeableSpec(kind);
  if (spec.role === 'parks') return spec.w * spec.h === 1 ? 'place-park' : 'place-plaza';
  if (spec.role === 'waste') return spec.pollution === null ? 'place-recycling' : 'place-incinerator';
  return ROLE_TOOL[spec.role];
}

/** The tool that builds a fix (`ProblemAction.target`). */
export const BUILD_TOOL: Record<BuildTarget, ToolId> = {
  ...(Object.fromEntries(PLACEABLE_KINDS.map((k) => [k, toolOfKind(k)])) as Record<(typeof PLACEABLE_KINDS)[number], ToolId>),
  landfill: 'landfill',
  road: 'road',
  density: 'density',
};

/** The building tool of each service. */
export const SERVICE_TOOL: Record<ServiceKind, ToolId> = {
  police: 'place-police',
  fire: 'place-fire',
  education: 'place-school',
  health: 'place-hospital',
};

/**
 * The map that goes with a tool while it is in use: what the thing being built spreads along or covers.
 * Zone tools and the density brush have none: they show the zoning view of their own (P2-08).
 */
export const CONTEXT_MAP: Partial<Record<ToolId, OverlayMode>> = {
  road: 'access',
  'place-power': 'power',
  'place-water': 'water',
  'place-police': 'police',
  'place-fire': 'fire',
  'place-school': 'education',
  'place-hospital': 'health',
  'place-park': 'parks',
  'place-plaza': 'parks',
  landfill: 'waste',
  'place-recycling': 'waste',
  'place-incinerator': 'waste',
};

/** Service maps open on their coverage view: what each building really gets. */
export function isServiceMap(map: OverlayMode): boolean {
  return map === 'police' || map === 'fire' || map === 'education' || map === 'health';
}

type Actors = Pick<HudContext, 'tools'> & { bridge: Pick<UiBridge, 'setOverlay' | 'setOverlayView'> };

/** Shows a map; a service map on its coverage view when `coverage`. */
export function showMap(hud: Pick<Actors, 'bridge'>, map: OverlayMode, coverage = isServiceMap(map)): void {
  if (coverage) hud.bridge.setOverlayView('coverage');
  hud.bridge.setOverlay(map);
}

/** Picks a tool and, when given, the map that shows what it fixes. */
export function pickTool(hud: Actors, tool: ToolId, map: OverlayMode | null, coverage = map !== null && isServiceMap(map)): void {
  hud.tools.select(tool);
  if (map) showMap(hud, map, coverage);
}
