// The "First steps" checklist of a new city (DECISIONS P2-D49): when the HUD shows it and what each step
// offers to do. Pure: the steps done come from the UI snapshot (`game/first-steps.ts`), the memory of
// this browser from storage (`first-steps-memory.ts`). The panel shows for a city the player starts; once every step
// is done (it says so, then goes) or the player closes it, it does not come back by itself in this
// browser — the Controls window brings it back. "Skip tutorial" in its header finishes it at any moment. A city that already has every city step when it appears
// (a grown save) is left alone.

import { allStepsDone, cityStepsDone, type FirstStepId, type FirstStepsProgress } from '../game/first-steps.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND } from '../core/config/civic.ts';
import { placeToolOf, type ToolId } from '../game/tools/index.ts';

/** How long the "all set" panel stays (while the pointer is not over it), ms of real time. */
export const FIRST_STEPS_DONE_MS = 12_000;

export interface FirstStepsPanel {
  /** Done or closed in this browser (kept in storage): the panel does not come back by itself. */
  finished: boolean;
  /** The city on screen had every city step done when it appeared (a grown city): no panel for it. */
  grown: boolean;
  /** `cityKey` of the city the panel last looked at; `null` before the first snapshot. */
  city: number | null;
  /** Every step was done at the last look (the "all set" moment is the change to true). */
  allDone: boolean;
  /**
   * `list` — on screen; `done` — the last step got done while on screen: it says so, then goes after
   * `FIRST_STEPS_DONE_MS`; `hidden`.
   */
  phase: 'list' | 'done' | 'hidden';
}

export function initialFirstSteps(finished: boolean): FirstStepsPanel {
  return { finished, grown: false, city: null, allDone: false, phase: 'hidden' };
}

export function firstStepsShown(panel: FirstStepsPanel): boolean {
  return panel.phase !== 'hidden';
}

/**
 * A snapshot: a city seen for the first time (the page's first, a new city, a load) is looked at afresh —
 * the panel shows unless this browser finished it or the city is grown. On the same city, the last
 * open step getting done while the panel is on screen finishes it (the "all set" moment). Returns the
 * same object when nothing changes.
 */
export function seeFirstSteps(panel: FirstStepsPanel, city: number, progress: FirstStepsProgress): FirstStepsPanel {
  const allDone = allStepsDone(progress);
  if (city !== panel.city) {
    const grown = cityStepsDone(progress);
    return { ...panel, city, grown, allDone, phase: panel.finished || grown ? 'hidden' : 'list' };
  }
  if (panel.phase === 'list' && allDone && !panel.allDone) return { ...panel, allDone, finished: true, phase: 'done' };
  return allDone === panel.allDone ? panel : { ...panel, allDone };
}

/**
 * "Skip tutorial" (or "Close" on "all set"): gone at once, at any moment — any phase, compact or not, no
 * confirmation — and finished in this browser.
 */
export function skipFirstSteps(panel: FirstStepsPanel): FirstStepsPanel {
  return { ...panel, finished: true, phase: 'hidden' };
}

/** The "all set" panel's time is up. */
export function expireFirstSteps(panel: FirstStepsPanel): FirstStepsPanel {
  return panel.phase === 'done' ? { ...panel, phase: 'hidden' } : panel;
}

/**
 * The Controls window brings it back for the city on screen, grown or not, and this browser forgets that it
 * was finished. With every step already done it shows "all set" until closed (no timer: the player asked).
 */
export function reopenFirstSteps(panel: FirstStepsPanel): FirstStepsPanel {
  return { ...panel, finished: false, grown: false, phase: 'list' };
}

/** What an open step's button does: pick the build tool (with its map), or start the clock. */
export type FirstStepAction = { kind: 'tool'; tool: ToolId } | { kind: 'play' };

export const FIRST_STEP_ACTIONS: Record<FirstStepId, readonly FirstStepAction[]> = {
  road: [{ kind: 'tool', tool: 'road' }],
  homes: [{ kind: 'tool', tool: 'zone-r' }],
  jobs: [
    { kind: 'tool', tool: 'zone-c' },
    { kind: 'tool', tool: 'zone-i' },
  ],
  // P4-01: a plant, then a line from it to the zones.
  power: [
    { kind: 'tool', tool: placeToolOf(DEFAULT_POWER_KIND) },
    { kind: 'tool', tool: 'power-line' },
  ],
  // P4-02: a pump, then pipes to the zones.
  water: [
    { kind: 'tool', tool: placeToolOf(DEFAULT_WATER_KIND) },
    { kind: 'tool', tool: 'pipe' },
  ],
  clock: [{ kind: 'play' }],
};
