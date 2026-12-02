// The tool set and its hotkeys (GAME_DESIGN §12, P2-09; P3-13). The toolbar (T13) lists the tools and the
// families in its own order; the placement tools and landfill come in families (`TOOL_FAMILIES`): one
// toolbar button and one hotkey per family, a palette of its kinds above the toolbar while one of them is
// in use. P3-13: eight families — police, fire, education, health, parks, power, water, waste — with every
// kind of the catalog (one tool per kind, `place-<kind>`). P4-01: the power family starts with the power line, as
// waste starts with the landfill; its button still picks the plant first (a city starts with one). P4-02: the water
// family starts with the pipe the same way.
//
// Keys (KeyboardEvent.code, layout-independent; an event without a code is matched by its key, as on a
// US layout — `keyCodeOf` in input.ts). The camera and game keys of input.ts are W A S D, the arrows,
// Space, [ ], G, O and F3; the tools take Q R X 1–5, the families C F E H K P U B, and the zone density -
// and = (Esc cancels a drag, then returns to Inspect).

import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf, kindsOfRole, placeableSpec, type KindRole } from '../../core/config/civic.ts';
import { bulldozeTool } from './bulldoze.ts';
import { densityTool } from './density.ts';
import { dezoneTool } from './dezone.ts';
import { inspectTool } from './inspect.ts';
import { landfillTool } from './landfill.ts';
import { PLACE_TOOLS } from './place.ts';
import { pipeTool } from './pipe.ts';
import { powerLineTool } from './power-line.ts';
import { roadTool } from './road.ts';
import { kindOfTool, placeToolOf, type Tool, type ToolId } from './types.ts';
import { zoneCTool, zoneITool, zoneRTool } from './zone.ts';

export interface ToolDef {
  readonly tool: Tool;
  /** Key label for tooltips and buttons (a family tool shows its family's key). */
  readonly hotkey: string;
  /** `KeyboardEvent.code`s that select the tool (layout-independent); none for a family tool. */
  readonly codes: readonly string[];
}

/** The families of the toolbar: one per role of the catalog (`KindRole`). */
export const TOOL_FAMILY_IDS = ['police', 'fire', 'education', 'health', 'parks', 'power', 'water', 'waste'] as const satisfies readonly KindRole[];
export type ToolFamily = (typeof TOOL_FAMILY_IDS)[number];

export interface ToolFamilyDef {
  readonly id: ToolFamily;
  /** Its tools in palette order (the catalog's: smallest first). */
  readonly tools: readonly ToolId[];
  /** The tool its button picks until the player picks another: the kind a city usually starts with. */
  readonly first: ToolId;
  readonly hotkey: string;
  /** Selects the family's last tool; pressed again while one of them is active, the next one. */
  readonly codes: readonly string[];
}

const FAMILY_KEY: Readonly<Record<ToolFamily, string>> = { police: 'C', fire: 'F', education: 'E', health: 'H', parks: 'K', power: 'P', water: 'U', waste: 'B' };

/** The kind each family's button picks first: the successor of the proto-2 building (the city summary's fixes build it too). */
const FIRST_KIND: Readonly<Record<Exclude<ToolFamily, 'waste'>, Parameters<typeof placeToolOf>[0]>> = {
  police: defaultKindOf('police'),
  fire: defaultKindOf('fire'),
  education: defaultKindOf('education'),
  health: defaultKindOf('health'),
  parks: 'park',
  power: DEFAULT_POWER_KIND,
  water: DEFAULT_WATER_KIND,
};

/** Kinds in the catalog but not in a palette yet: the water treatment plant cleans water from P4-04, which adds it. */
const NOT_IN_PALETTE: ReadonlySet<string> = new Set(['water_treatment']);

function familyTools(id: ToolFamily): ToolId[] {
  const kinds = kindsOfRole(id)
    .filter((k) => !NOT_IN_PALETTE.has(k))
    .map(placeToolOf);
  // Waste: the landfill zone first, then its plants; power: the power line first, then the plants (P4-01).
  if (id === 'waste') return ['landfill', ...kinds];
  if (id === 'power') return ['power-line', ...kinds];
  if (id === 'water') return ['pipe', ...kinds];
  return kinds;
}

export const TOOL_FAMILIES: readonly ToolFamilyDef[] = TOOL_FAMILY_IDS.map((id) => ({
  id,
  tools: familyTools(id),
  first: id === 'waste' ? 'landfill' : placeToolOf(FIRST_KIND[id]),
  hotkey: FAMILY_KEY[id],
  codes: [`Key${FAMILY_KEY[id]}`],
}));

export const TOOL_DEFS: readonly ToolDef[] = [
  { tool: inspectTool, hotkey: 'Q', codes: ['KeyQ'] },
  { tool: roadTool, hotkey: 'R', codes: ['KeyR'] },
  { tool: bulldozeTool, hotkey: 'X', codes: ['KeyX'] },
  { tool: zoneRTool, hotkey: '1', codes: ['Digit1', 'Numpad1'] },
  { tool: zoneCTool, hotkey: '2', codes: ['Digit2', 'Numpad2'] },
  { tool: zoneITool, hotkey: '3', codes: ['Digit3', 'Numpad3'] },
  { tool: dezoneTool, hotkey: '4', codes: ['Digit4', 'Numpad4'] },
  { tool: densityTool, hotkey: '5', codes: ['Digit5', 'Numpad5'] },
  { tool: landfillTool, hotkey: FAMILY_KEY.waste, codes: [] },
  { tool: powerLineTool, hotkey: FAMILY_KEY.power, codes: [] },
  { tool: pipeTool, hotkey: FAMILY_KEY.water, codes: [] },
  ...PLACE_TOOLS.map((tool) => ({ tool, hotkey: FAMILY_KEY[placeableSpec(kindOfTool(tool.id)!).role], codes: [] })),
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
