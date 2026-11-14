// The tool set and its hotkeys (GAME_DESIGN §12, P2-09). The toolbar (T13) lists `TOOL_DEFS` in this
// order; the civic and landfill tools come in families (`TOOL_FAMILIES`): one toolbar button and one
// hotkey per family, a palette of its kinds above the toolbar while one of them is in use.
//
// Keys (KeyboardEvent.code, layout-independent; an event without a code is matched by its key, as on a
// US layout — `keyCodeOf` in input.ts). The camera and game keys of input.ts are W A S D, the arrows,
// Space, [ ], G, O and F3; the tools take Q R X 1–5 P U, the families K E B, and the zone density - and =
// (Esc cancels a drag, then returns to Inspect).

import { bulldozeTool } from './bulldoze.ts';
import { densityTool } from './density.ts';
import { dezoneTool } from './dezone.ts';
import { inspectTool } from './inspect.ts';
import { landfillTool } from './landfill.ts';
import {
  placeFireTool,
  placeHospitalTool,
  placeIncineratorTool,
  placeParkTool,
  placePlazaTool,
  placePoliceTool,
  placePowerTool,
  placeRecyclingTool,
  placeSchoolTool,
  placeWaterTool,
} from './place.ts';
import { roadTool } from './road.ts';
import type { Tool, ToolId } from './types.ts';
import { zoneCTool, zoneITool, zoneRTool } from './zone.ts';

export interface ToolDef {
  readonly tool: Tool;
  /** Key label for tooltips and buttons (a family tool shows its family's key). */
  readonly hotkey: string;
  /** `KeyboardEvent.code`s that select the tool (layout-independent); none for a family tool. */
  readonly codes: readonly string[];
}

export const TOOL_FAMILY_IDS = ['parks', 'services', 'waste'] as const;
export type ToolFamily = (typeof TOOL_FAMILY_IDS)[number];

export interface ToolFamilyDef {
  readonly id: ToolFamily;
  /** Its tools in palette order; the first is chosen until the player picks another. */
  readonly tools: readonly ToolId[];
  readonly hotkey: string;
  /** Selects the family's last tool; pressed again while one of them is active, the next one. */
  readonly codes: readonly string[];
}

export const TOOL_FAMILIES: readonly ToolFamilyDef[] = [
  { id: 'parks', tools: ['place-park', 'place-plaza'], hotkey: 'K', codes: ['KeyK'] },
  { id: 'services', tools: ['place-police', 'place-fire', 'place-school', 'place-hospital'], hotkey: 'E', codes: ['KeyE'] },
  { id: 'waste', tools: ['landfill', 'place-recycling', 'place-incinerator'], hotkey: 'B', codes: ['KeyB'] },
];

const FAMILY_KEY: Readonly<Record<ToolFamily, string>> = { parks: 'K', services: 'E', waste: 'B' };

export const TOOL_DEFS: readonly ToolDef[] = [
  { tool: inspectTool, hotkey: 'Q', codes: ['KeyQ'] },
  { tool: roadTool, hotkey: 'R', codes: ['KeyR'] },
  { tool: bulldozeTool, hotkey: 'X', codes: ['KeyX'] },
  { tool: zoneRTool, hotkey: '1', codes: ['Digit1', 'Numpad1'] },
  { tool: zoneCTool, hotkey: '2', codes: ['Digit2', 'Numpad2'] },
  { tool: zoneITool, hotkey: '3', codes: ['Digit3', 'Numpad3'] },
  { tool: dezoneTool, hotkey: '4', codes: ['Digit4', 'Numpad4'] },
  { tool: densityTool, hotkey: '5', codes: ['Digit5', 'Numpad5'] },
  { tool: placePowerTool, hotkey: 'P', codes: ['KeyP'] },
  { tool: placeWaterTool, hotkey: 'U', codes: ['KeyU'] },
  { tool: placeParkTool, hotkey: FAMILY_KEY.parks, codes: [] },
  { tool: placePlazaTool, hotkey: FAMILY_KEY.parks, codes: [] },
  { tool: placePoliceTool, hotkey: FAMILY_KEY.services, codes: [] },
  { tool: placeFireTool, hotkey: FAMILY_KEY.services, codes: [] },
  { tool: placeSchoolTool, hotkey: FAMILY_KEY.services, codes: [] },
  { tool: placeHospitalTool, hotkey: FAMILY_KEY.services, codes: [] },
  { tool: landfillTool, hotkey: FAMILY_KEY.waste, codes: [] },
  { tool: placeRecyclingTool, hotkey: FAMILY_KEY.waste, codes: [] },
  { tool: placeIncineratorTool, hotkey: FAMILY_KEY.waste, codes: [] },
];

export const TOOLS = Object.fromEntries(TOOL_DEFS.map((def) => [def.tool.id, def.tool])) as Record<ToolId, Tool>;

/** The family a tool belongs to, `null` for a tool with its own toolbar button. */
export function familyOf(id: ToolId): ToolFamily | null {
  return TOOL_FAMILIES.find((f) => f.tools.includes(id))?.id ?? null;
}

export function familyDef(id: ToolFamily): ToolFamilyDef {
  const def = TOOL_FAMILIES.find((f) => f.id === id);
  if (!def) throw new RangeError(`Unknown tool family: ${String(id)}`);
  return def;
}

export function isToolFamily(value: unknown): value is ToolFamily {
  return typeof value === 'string' && (TOOL_FAMILY_IDS as readonly string[]).includes(value);
}

/** Tools that paint the zone density chosen in the HUD: R, C and I zoning and the density brush. */
export function usesZoneDensity(id: ToolId): boolean {
  return id === 'zone-r' || id === 'zone-c' || id === 'zone-i' || id === 'density';
}

/** Lower / raise the zone density by one step (while a tool that uses it is active). */
export const DENSITY_DOWN_CODES: readonly string[] = ['Minus', 'NumpadSubtract'];
export const DENSITY_UP_CODES: readonly string[] = ['Equal', 'NumpadAdd'];

/** Cancels a drag, then switches to `inspect`. */
export const ESCAPE_CODE = 'Escape';
