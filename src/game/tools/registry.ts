// The tool set and its hotkeys (GAME_DESIGN §12). The toolbar (T13) lists `TOOL_DEFS` in this order.

import { bulldozeTool } from './bulldoze.ts';
import { dezoneTool } from './dezone.ts';
import { inspectTool } from './inspect.ts';
import { placePowerTool, placeWaterTool } from './place.ts';
import { roadTool } from './road.ts';
import type { Tool, ToolId } from './types.ts';
import { zoneCTool, zoneITool, zoneRTool } from './zone.ts';

export interface ToolDef {
  readonly tool: Tool;
  /** Key label for tooltips and buttons. */
  readonly hotkey: string;
  /** `KeyboardEvent.code`s that select the tool (layout-independent). */
  readonly codes: readonly string[];
}

export const TOOL_DEFS: readonly ToolDef[] = [
  { tool: inspectTool, hotkey: 'Q', codes: ['KeyQ'] },
  { tool: roadTool, hotkey: 'R', codes: ['KeyR'] },
  { tool: bulldozeTool, hotkey: 'X', codes: ['KeyX'] },
  { tool: zoneRTool, hotkey: '1', codes: ['Digit1', 'Numpad1'] },
  { tool: zoneCTool, hotkey: '2', codes: ['Digit2', 'Numpad2'] },
  { tool: zoneITool, hotkey: '3', codes: ['Digit3', 'Numpad3'] },
  { tool: dezoneTool, hotkey: '4', codes: ['Digit4', 'Numpad4'] },
  { tool: placePowerTool, hotkey: 'P', codes: ['KeyP'] },
  { tool: placeWaterTool, hotkey: 'U', codes: ['KeyU'] },
];

export const TOOLS = Object.fromEntries(TOOL_DEFS.map((def) => [def.tool.id, def.tool])) as Record<ToolId, Tool>;

/** Cancels a drag, then switches to `inspect`. */
export const ESCAPE_CODE = 'Escape';
