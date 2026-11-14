// The context map (CONTEXT_MAP): picking a tool opens the map of what it builds — the water map for a
// pump, a service's coverage for its station — and leaving the tool closes it again. A map the player
// opened by hand is theirs: a tool never replaces or closes it. Pure decision + a tiny follower.

import type { ToolId } from '../game/tools/index.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import { CONTEXT_MAP } from './actions.ts';

export interface ContextMapStep {
  /** The map to show now (`none` closes it); `null`: leave the map as it is. */
  show: OverlayMode | null;
  /** The map on screen that the tool opened (and may close); `null` when none or the player's. */
  auto: OverlayMode | null;
}

/**
 * What a tool change does to the map: `current` is on screen, `auto` is what the previous tool opened.
 * - another map is open (the player's): it stays; it counts as the tool's own when it is that map;
 * - no map, or the previous tool's: the new tool's map, or none.
 */
export function contextMapStep(tool: ToolId, current: OverlayMode, auto: OverlayMode | null): ContextMapStep {
  const own = CONTEXT_MAP[tool] ?? null;
  if (current !== 'none' && current !== auto) return { show: null, auto: current === own ? current : null };
  if (own) return { show: own === current ? null : own, auto: own };
  return { show: current === 'none' ? null : 'none', auto: null };
}

/** Follows the tool controller's tool and opens or closes its context map. */
export class ContextMapFollower {
  #tool: ToolId | null = null;
  #auto: OverlayMode | null = null;

  /** `show` opens a map (`none` hides it). Does something only when the tool changed. */
  onTool(tool: ToolId, current: OverlayMode, show: (map: OverlayMode) => void): void {
    if (tool === this.#tool) return;
    const first = this.#tool === null;
    this.#tool = tool;
    if (first) return; // the page's first tool: whatever map is open stays
    const step = contextMapStep(tool, current, this.#auto);
    this.#auto = step.auto;
    if (step.show !== null) show(step.show);
  }
}
