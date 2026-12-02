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

/**
 * Views a tool forces whatever map is open (P4-02, answer 2a): the pipe tool shows the Underground view, and leaving it
 * puts back the map that was on before (or none). The one exception to the rule above: pipes are invisible otherwise.
 */
export const FORCED_VIEW: Partial<Record<ToolId, OverlayMode>> = { pipe: 'underground' };

/** Follows the tool controller's tool and opens or closes its context map. */
export class ContextMapFollower {
  #tool: ToolId | null = null;
  #auto: OverlayMode | null = null;
  /** The map on screen before a forced view, to put back when its tool goes; `null` while none is forced. */
  #restore: OverlayMode | null = null;

  /** `show` opens a map (`none` hides it). Does something only when the tool changed. */
  onTool(tool: ToolId, current: OverlayMode, show: (map: OverlayMode) => void): void {
    if (tool === this.#tool) return;
    const first = this.#tool === null;
    const previous = this.#tool;
    this.#tool = tool;
    // Leaving a forced view: the map before it is what is on now (unless the player picked another meanwhile).
    let now = current;
    if (previous !== null && this.#restore !== null) {
      if (current === FORCED_VIEW[previous]) now = this.#restore;
      this.#restore = null;
    }
    const forced = FORCED_VIEW[tool];
    if (forced !== undefined) {
      this.#restore = now === forced ? 'none' : now;
      if (current !== forced) show(forced);
      return;
    }
    let target = now;
    if (!first) {
      const step = contextMapStep(tool, now, this.#auto);
      this.#auto = step.auto;
      target = step.show ?? now;
    }
    if (target !== current) show(target);
  }
}
