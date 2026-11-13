// The 24-month transition of a city loaded from a v1 save (GAME_DESIGN proto-2 §6): hooks the month
// close reads (P2-06); the migration that sets `state.adaptation` is P2-07. Cities started under
// proto-2 rules have no adaptation: scale 1, fires allowed from the first month.
//
// While it lasts, the new negative effects of services and the waste generation ramp linearly from 0 at
// `startTick` to full at `endTick`; positive effects and the real upkeep of built objects apply at
// once; no local fires. The end date is saved and never restarted.

import { BALANCE } from '../config/balance.ts';
import type { GameState } from '../state.ts';
import { monthIndexOf } from './clock.ts';

type AdaptationView = Pick<GameState, 'adaptation' | 'tick'>;

/** Multiplier 0..1 of the new penalties and waste generation now: 1 without an adaptation or after it. */
export function adaptationScale(state: AdaptationView): number {
  const a = state.adaptation;
  if (!a || state.tick >= a.endTick) return 1;
  if (state.tick <= a.startTick) return 0;
  return (state.tick - a.startTick) / (a.endTick - a.startTick);
}

/** The transition is still running: no local fires yet. */
export function adaptationActive(state: AdaptationView): boolean {
  return state.adaptation !== null && state.tick < state.adaptation.endTick;
}

/** Whole months left of the transition (0 without one or after it), for the HUD (P2-10/P2-11). */
export function adaptationMonthsLeft(state: AdaptationView): number {
  const a = state.adaptation;
  if (!a || state.tick >= a.endTick) return 0;
  return monthIndexOf(a.endTick) - monthIndexOf(state.tick);
}

/** The adaptation of a city migrated at `tick`: `adaptation.months` months from the start of that month. */
export function adaptationFrom(tick: number): { startTick: number; endTick: number } {
  const days = BALANCE.time.daysPerMonth;
  const startTick = monthIndexOf(tick) * days;
  return { startTick, endTick: startTick + BALANCE.adaptation.months * days };
}

/**
 * Whether the month that closes at `tick` is the one to warn about the coming end (GAME_DESIGN §6:
 * one warning `adaptation.warnMonthsBefore` months before it). The notification itself is P2-11's.
 */
export function adaptationWarnsNow(state: AdaptationView): boolean {
  const a = state.adaptation;
  if (!a) return false;
  return monthIndexOf(a.endTick) - monthIndexOf(state.tick + 1) === BALANCE.adaptation.warnMonthsBefore;
}
