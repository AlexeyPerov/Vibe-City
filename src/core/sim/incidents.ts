// Step 6 of the month close (ARCHITECTURE proto-3 §5): local fires. The rules — flammability, hotspots,
// random fires, putting out by the fire field — are `fires.ts` (proto-3 P3-06, GAME_DESIGN proto-3 §11);
// this step only runs them when the option allows (`options.localFires`, the New City checkbox). With
// fires off nothing is drawn: the incident stream (`state.incidents.rng`) stays as it is.

import type { GameState } from '../state.ts';
import { monthlyFires } from './fires.ts';
import type { SimSystem } from './tick.ts';

/** Fires may break out this month: the option is on. */
export function firesAllowed(state: Pick<GameState, 'options'>): boolean {
  return state.options.localFires;
}

/** Step 6 of the month close: the month's fires, kept for step 7 (utilities and stats after a loss). */
export const incidentsSystem: SimSystem = {
  name: 'incidents',
  monthly: (state, ctx, month) => {
    if (!firesAllowed(state)) return;
    const fires = monthlyFires(state, ctx);
    if (month) month.fires = fires;
  },
};
