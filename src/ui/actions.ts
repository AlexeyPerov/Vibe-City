// What the HUD's fix buttons do (the city summary, the notifications, the services window): pick the
// build tool that fixes something together with the map that shows it, or just show a map. One table
// of build targets → tools, and one of tools → the map that goes with them (the context map).

import { defaultKindOf, PLACEABLE_KINDS, placeableSpec, producesFor, type KindRole } from '../core/config/civic.ts';
import type { BuildTarget, CityProblem, ProblemAction } from '../core/contracts.ts';
import type { ServiceKind } from '../core/types.ts';
import { placeToolOf, type ToolId } from '../game/tools/index.ts';
import type { UiBridge } from '../game/ui-bridge.ts';
import type { MapView, OverlayMode } from '../render/overlay-modes.ts';
import type { BudgetTab } from './i18n/management.ts';
import type { HudContext } from './session-context.ts';

/** The tool that builds a fix (`ProblemAction.target`): each kind its own tool (P3-13). */
export const BUILD_TOOL: Record<BuildTarget, ToolId> = {
  ...(Object.fromEntries(PLACEABLE_KINDS.map((k) => [k, placeToolOf(k)])) as Record<(typeof PLACEABLE_KINDS)[number], ToolId>),
  landfill: 'landfill',
  road: 'road',
  density: 'density',
  power_line: 'power-line',
  pipe: 'pipe',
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
  'power-line': 'power',
  ...Object.fromEntries(PLACEABLE_KINDS.map((k) => [placeToolOf(k), ROLE_MAP[placeableSpec(k).role]])),
};

/** Service maps open on their coverage view: what each building really gets. */
export function isServiceMap(map: OverlayMode): boolean {
  return map === 'police' || map === 'fire' || map === 'education' || map === 'health';
}

type Actors = Pick<HudContext, 'tools'> & { bridge: Pick<UiBridge, 'setOverlay' | 'setOverlayView'> };

/** The view a map opens on by default: a service map's coverage (what each building really gets). */
export function defaultView(map: OverlayMode | null): MapView | null {
  return map !== null && isServiceMap(map) ? 'coverage' : null;
}

/** Shows a map, on `view` when given (a service map on its coverage by default; the fire hazard for a hotspot, P3-14). */
export function showMap(hud: Pick<Actors, 'bridge'>, map: OverlayMode, view: MapView | null = defaultView(map)): void {
  if (view) hud.bridge.setOverlayView(view);
  hud.bridge.setOverlay(map);
}

/** Picks a tool and, when given, the map that shows what it fixes, on `view`. */
export function pickTool(hud: Actors, tool: ToolId, map: OverlayMode | null, view: MapView | null = defaultView(map)): void {
  hud.tools.select(tool);
  if (map) showMap(hud, map, view);
}

/** What a City issues button does (P2-11, P3-14): a tool with the map (and view) that shows the cause, or a budget tab. */
export type IssueActionFix = { kind: 'tool'; tool: ToolId; map: OverlayMode | null; view: MapView | null } | { kind: 'budget'; tab: BudgetTab };

/**
 * The map that shows what a build fix is about: the road network for a road, power or water for a plant or a pump,
 * else the service's map, the fire map for a hotspot, the waste map for waste.
 */
function issueMap(p: Pick<CityProblem, 'code' | 'service'>, target: BuildTarget): OverlayMode | null {
  if (target === 'road') return 'access';
  const makes = target === 'landfill' || target === 'density' ? null : producesFor(target);
  if (makes) return makes;
  if (p.service) return p.service;
  if (p.code === 'fire_hotspot') return 'fire';
  if (p.code.startsWith('waste_') || p.code === 'landfill_filling') return 'waste';
  return null;
}

/** The fix of one action of a cause: a hotspot opens the fire map on its hazard view (P3-14), a service's map its coverage. */
export function issueFix(p: Pick<CityProblem, 'code' | 'service'>, a: ProblemAction): IssueActionFix {
  if (a.kind === 'funding') return { kind: 'budget', tab: 'funding' };
  if (a.kind === 'budget') return { kind: 'budget', tab: a.tab };
  const map = issueMap(p, a.target);
  const view: MapView | null = map === 'fire' && p.code === 'fire_hotspot' ? 'hazard' : map !== null && isServiceMap(map) ? 'coverage' : null;
  return { kind: 'tool', tool: BUILD_TOOL[a.target], map, view };
}
