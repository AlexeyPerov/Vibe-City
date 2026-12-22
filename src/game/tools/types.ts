// Shared types of the build tools (T04, P2-09). DOM- and Babylon-free.

import type { Command, ValidationResult } from '../../core/rules/commands.ts';
import type { DesirabilityHarm, IndustryHarm, PlacementEffect } from '../../core/sim/placement-effects.ts';
import type { LandfillOutlook, LineOutlook, PipeOutlook, PlacementGap, PlacementOutlook, ZoneOutlook } from '../../core/sim/placement.ts';
import type { GameState } from '../../core/state.ts';
import { PLACEABLE_KINDS } from '../../core/config/civic.ts';
import { isPlaceableKind, type PlaceableKind, type TileCoord, type TileRect, type ZoneDensity } from '../../core/types.ts';
import { DEFAULT_ZONE_DENSITY } from '../../core/world/density.ts';

/** Tools other than the placement of a catalog kind. */
const BASE_TOOL_IDS = ['inspect', 'road', 'zone-r', 'zone-c', 'zone-i', 'dezone', 'bulldoze', 'density', 'landfill', 'power-line', 'pipe'] as const;

/**
 * One placement tool per catalog kind (P3-13): `place-police_post`, `place-coal_plant`… The toolbar groups
 * them into family palettes (`TOOL_FAMILIES`, registry.ts).
 */
export type PlaceToolId = `place-${PlaceableKind}`;

export type ToolId = (typeof BASE_TOOL_IDS)[number] | PlaceToolId;

/** The tool that places `kind`. */
export function placeToolOf(kind: PlaceableKind): PlaceToolId {
  return `place-${kind}`;
}

/** The kind a placement tool places; `null` for the other tools. */
export function kindOfTool(id: ToolId): PlaceableKind | null {
  if (!id.startsWith('place-')) return null;
  const kind = id.slice('place-'.length);
  return isPlaceableKind(kind) ? kind : null;
}

export const TOOL_IDS: readonly ToolId[] = [...BASE_TOOL_IDS, ...PLACEABLE_KINDS.map(placeToolOf)];

export function isToolId(value: unknown): value is ToolId {
  return typeof value === 'string' && (TOOL_IDS as readonly string[]).includes(value);
}

/** A pointer gesture: a hover or a click has `start` equal to `end`. */
export interface ToolGesture {
  start: TileCoord;
  end: TileCoord;
  /** Shift held (the road and power line tools swap the axis order; placement tools replace R/C/I buildings in the way). */
  shift: boolean;
  /** LMB is held (a drag, possibly still on its first tile). */
  dragging: boolean;
}

/** What a tool would do for a gesture. */
export interface ToolTarget {
  /** Command to preview and to dispatch on release; `null` when the tool issues no command. */
  cmd: Command | null;
  /** Tiles the gesture spans (the hover frame of area tools while dragging). */
  area: TileRect;
  /** The gesture's tiles when they are not the whole `area` (the road path). */
  cells?: TileCoord[];
  /** Footprint drawn as a yellow outline (building to place, building under the bulldozer). */
  outline: TileRect | null;
  /** What the building being placed would reach (a dashed frame; `reachRect` of the catalog radius). */
  reach?: TileRect | null;
  /** Things the command allows but the player should know before paying (see `ToolWarning`). */
  warnings?: readonly ToolWarning[];
}

/**
 * A warning that does not block the command: what a building placed here would lack to work once it
 * is finished (`placementGaps`, the reasons of `facilityStatus`): no road connected to the highway
 * within the access radius, no spare power, no spare water, its department funded at 0%.
 */
export type ToolWarning = PlacementGap;

/** A density change of the brush (`setZoneDensity`): what the release does to the lots and buildings. */
export interface DensityChange {
  density: ZoneDensity;
  /** Highest stage homes and shops may reach at `density` (`stages.bands`, P5-02; industry: `maxStageOf('I', …)`). */
  maxStage: number;
  /** Tiles that get a lower / higher density. */
  lowered: number;
  raised: number;
  /** Buildings on the changed tiles already above what `density` allows: they stay, but stop growing. */
  aboveLimit: number;
  /** Footprints of buildings the gesture covers only in part (`partial_footprint`): they do not change. */
  partial: TileRect[];
}

/**
 * What the tooltip shows beside the price, by tool (P2-09); computed from the core, never in the UI. The
 * `offNetwork` tiles of a zone or landfill outlook are the preview's amber tiles (`ToolPreview.warnTiles`).
 * What the action would do to the city around it (P2-D55) — `effect` of a placement (pollution, people a
 * service would serve more, lots a park would lift), `harm` of industrial zoning (its stage-1 pollution)
 * and of landfill (its nuisance) — only for an action that would build something; the harm's tiles are the
 * preview's pollution footprint (`PreviewTiles.harm`).
 */
export type PreviewInfo =
  | { type: 'placement'; outlook: PlacementOutlook; effect: PlacementEffect | null }
  | { type: 'zone'; outlook: ZoneOutlook; harm: IndustryHarm | null }
  | { type: 'landfill'; outlook: LandfillOutlook; harm: DesirabilityHarm | null }
  | { type: 'line'; outlook: LineOutlook }
  | { type: 'pipe'; outlook: PipeOutlook }
  | { type: 'density'; change: DensityChange }
  /**
   * P5-01: the new road tiles over water (a bridge, AP-45) and what they cost of the price; P5-04: what the road adds to
   * the cap of each kind of offices by connecting to SimNation at the map edge (0: none; negative never).
   */
  | { type: 'road'; bridgeTiles: number; bridgeCost: number; officeCap: number };

/**
 * Results a tool may keep while the city stays at one moment (P2-D55): the controller hands the same memo
 * to every `inform` until the city changes (paused: any change; running: at most every 500 ms of real
 * time), funding changes, or the player applies an action. `make` runs once per key.
 */
export interface PreviewMemo {
  get<T>(key: string, make: () => T): T;
}

/** What the player chose in the HUD beside the tool itself (P2-09). */
export interface ToolOptions {
  /** Density the zone tools zone at and the density brush paints (GAME_DESIGN proto-2 §1); one choice. */
  zoneDensity: ZoneDensity;
  /** The Underground view is on (P4-02): the bulldozer takes pipes out instead of the surface. */
  underground: boolean;
}

/** A new page starts zoning at the default density of a new zone (`low`), above the ground. */
export const DEFAULT_TOOL_OPTIONS: Readonly<ToolOptions> = { zoneDensity: DEFAULT_ZONE_DENSITY, underground: false };

export interface Tool {
  readonly id: ToolId;
  /** Build tools force the grid on and preview their command; `inspect` selects tiles instead. */
  readonly build: boolean;
  /** Hover frame: the hovered tile, the whole area while dragging, or none (the outline replaces it). */
  readonly frame: 'tile' | 'area' | 'none';
  /** `options` default to `DEFAULT_TOOL_OPTIONS`; the controller always passes the player's. */
  target(state: GameState, gesture: ToolGesture, options?: Readonly<ToolOptions>): ToolTarget;
  /**
   * Figures for the tooltip once the command is validated (price aside): upkeep, capacity, effects.
   * `memo`: what the controller keeps for the moment (without one, everything is computed afresh).
   */
  inform?(state: GameState, target: ToolTarget & { cmd: Command }, result: ValidationResult, memo?: PreviewMemo): PreviewInfo | null;
}
