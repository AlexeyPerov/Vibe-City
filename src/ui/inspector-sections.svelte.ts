import { MediaQuery } from 'svelte/reactivity';
import { INSPECTOR_TALL } from './hud-layout.ts';

// The inspector's folding sections (UX review Medium 7): open on a tall window, folded on a shorter one
// until the player opens them. The player's choice holds for every tile for the rest of the page session
// (memory, not localStorage or the save).

/** `conditions`: the growth checklist of a lot or building that meets every condition (nothing to fix). */
export type InspectorSection = 'services' | 'indicators' | 'land' | 'conditions';

const tall = new MediaQuery(`(min-height: ${INSPECTOR_TALL}px)`);
const chosen: Partial<Record<InspectorSection, boolean>> = $state({});

export const inspectorSections = {
  isOpen(id: InspectorSection): boolean {
    return chosen[id] ?? tall.current;
  },
  toggle(id: InspectorSection): void {
    chosen[id] = !this.isOpen(id);
  },
};
