// Step 6 of the month close (ARCHITECTURE proto-3 §5): local fires, then the incidents of the networks. The rules
// of fires — flammability, hotspots, random fires, putting out by the fire field — are `fires.ts` (proto-3 P3-06,
// GAME_DESIGN proto-3 §11); this step only runs them when the option allows (`options.localFires`, the New City
// checkbox). With fires off nothing is drawn: the incident stream (`state.incidents.rng`) stays as it is. Then the
// sparks of power lines and the bursts and repairs of pipes (`network-incidents.ts`, P4-05): they run whatever the
// option (with fires off a spark lights nothing) and draw from generators of their own.

import type { LocalFireReport } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { fireHazard, monthlyFires } from './fires.ts';
import { networkIncidents } from './network-incidents.ts';
import type { SimSystem } from './tick.ts';

/** Fires may break out this month: the option is on. */
export function firesAllowed(state: Pick<GameState, 'options'>): boolean {
  return state.options.localFires;
}

/**
 * Step 6 of the month close: the month's fires, kept for step 7 (utilities and stats after a loss), and the
 * hotspots they drew from, kept for the notification of step 9 (P3-11).
 */
export const incidentsSystem: SimSystem = {
  name: 'incidents',
  monthly: (state, ctx, month) => {
    let fires: LocalFireReport[] = [];
    if (firesAllowed(state)) {
      const hazard = fireHazard(state);
      fires = monthlyFires(state, ctx, hazard);
      if (month) month.hotspots = hazard.hotspots;
    }
    // A spark's fire is a local fire too: step 7 recomputes after a damaging one.
    const network = networkIncidents(state, ctx, new Set(fires.map((f) => f.buildingId)));
    if (month) month.fires = [...fires, ...network.fires];
  },
};
