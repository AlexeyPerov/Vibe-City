// What the HUD's fix buttons do (the city summary, the notifications, the services window): pick the
// build tool that fixes something together with the map that shows it, or just show a map. One table
// of build targets → tools, and one of tools → the map that goes with them (the context map).

import { defaultKindOf, PLACEABLE_KINDS, placeableSpec, type KindRole } from '../core/config/civic.ts';
import type { BuildTarget } from '../core/contracts.ts';
import type { ServiceKind } from '../core/types.ts';
import { placeToolOf, type ToolId } from '../game/tools/index.ts';
import type { UiBridge } from '../game/ui-bridge.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import type { HudContext } from './session-context.ts';

/** The tool that builds a fix (`ProblemAction.target`): each kind its own tool (P3-13). */
export const BUILD_TOOL: Record<BuildTarget, ToolId> = {
  ...(Object.fromEntries(PLACEABLE_KINDS.map((k) => [k, placeToolOf(k)])) as Record<(typeof PLACEABLE_KINDS)[number], ToolId>),
  landfill: 'landfill',
  road: 'road',
  density: 'density',
};

/** The building tool of each service: the kind its family starts with (`defaultKindOf`). */
export const SERVICE_TOOL: Record<ServiceKind, ToolId> = {
  police: placeToolOf(defaultKindOf('police')),
  fire: placeToolOf(defaultKindOf('fire')),
  education: placeToolOf(defaultKindOf('education')),
  health: placeToolOf(defaultKindOf('health')),
};

/** The map of what each role builds: where it spreads or what it covers. */
const ROLE_MAP: Record<KindRole, OverlayMode> = {
  police: 'police',
  fire: 'fire',
  education: 'education',
  health: 'health',
  parks: 'parks',
  power: 'power',
  water: 'water',
  waste: 'waste',
};

/**
 * The map that goes with a tool while it is in use: what the thing being built spreads along or covers.
 * Zone tools and the density brush have none: they show the zoning view of their own (P2-08).
 */
export const CONTEXT_MAP: Partial<Record<ToolId, OverlayMode>> = {
  road: 'access',
  landfill: 'waste',
  ...Object.fromEntries(PLACEABLE_KINDS.map((k) => [placeToolOf(k), ROLE_MAP[placeableSpec(k).role]])),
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
