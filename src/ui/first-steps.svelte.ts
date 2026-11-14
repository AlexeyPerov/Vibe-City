// The first steps panel as Svelte state (DECISIONS P2-D49): follows the bridge's snapshots through the
// pure rules of `first-steps.ts` and keeps "finished" in this browser's storage. The HUD makes one for the
// page; the panel renders it, the Controls window brings it back.

import type { UiBridge } from '../game/ui-bridge.ts';
import {
  expireFirstSteps,
  firstStepsShown,
  initialFirstSteps,
  reopenFirstSteps,
  seeFirstSteps,
  skipFirstSteps,
  type FirstStepsPanel,
} from './first-steps.ts';
import {
  browserFirstStepsStorage,
  loadFirstStepsFinished,
  saveFirstStepsFinished,
  type FirstStepsStorage,
} from './first-steps-memory.ts';

export interface FirstStepsState {
  readonly panel: FirstStepsPanel;
  /** On screen (the HUD may still keep it out of the way while City issues or the log is open). */
  readonly shown: boolean;
  /** "Skip tutorial": hidden for good in this browser. */
  skip(): void;
  /** The "all set" panel's time is up. */
  expire(): void;
  reopen(): void;
  dispose(): void;
}

export function createFirstSteps(
  bridge: Pick<UiBridge, 'subscribe'>,
  storage: FirstStepsStorage | null = browserFirstStepsStorage(),
): FirstStepsState {
  let panel = $state.raw(initialFirstSteps(loadFirstStepsFinished(storage)));

  function apply(next: FirstStepsPanel): void {
    if (next === panel) return;
    if (next.finished !== panel.finished) saveFirstStepsFinished(storage, next.finished);
    panel = next;
  }

  const unsubscribe = bridge.subscribe((s) => apply(seeFirstSteps(panel, s.cityKey, s.firstSteps)));
  return {
    get panel() {
      return panel;
    },
    get shown() {
      return firstStepsShown(panel);
    },
    skip: () => apply(skipFirstSteps(panel)),
    expire: () => apply(expireFirstSteps(panel)),
    reopen: () => apply(reopenFirstSteps(panel)),
    dispose: unsubscribe,
  };
}
