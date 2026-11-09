// Shared types of the build tools (T04). DOM- and Babylon-free.

import type { Command } from '../../core/rules/commands.ts';
import type { GameState } from '../../core/state.ts';
import type { TileCoord, TileRect } from '../../core/types.ts';

export const TOOL_IDS = [
  'inspect',
  'road',
  'zone-r',
  'zone-c',
  'zone-i',
  'dezone',
  'bulldoze',
  'place-power',
  'place-water',
] as const;

export type ToolId = (typeof TOOL_IDS)[number];

export function isToolId(value: unknown): value is ToolId {
  return typeof value === 'string' && (TOOL_IDS as readonly string[]).includes(value);
}

/** A pointer gesture: a hover or a click has `start` equal to `end`. */
export interface ToolGesture {
  start: TileCoord;
  end: TileCoord;
  /** Shift held (the road tool swaps the axis order). */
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
  /** Something the command allows but the player should know before paying (see `ToolWarning`). */
  warning?: ToolWarning;
}

/**
 * A warning that does not block the command:
 * - `off_network`: a power plant or water pump here would get no road connected to the highway
 *   within the access radius, so it would stand idle (GAME_DESIGN §5) until such a road reaches it.
 */
export type ToolWarning = 'off_network';

export interface Tool {
  readonly id: ToolId;
  /** Build tools force the grid on and preview their command; `inspect` selects tiles instead. */
  readonly build: boolean;
  /** Hover frame: the hovered tile, the whole area while dragging, or none (the outline replaces it). */
  readonly frame: 'tile' | 'area' | 'none';
  target(state: GameState, gesture: ToolGesture): ToolTarget;
}
