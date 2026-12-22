import { describe, expect, it } from 'vitest';
import type { DemandFix } from '../core/sim/economy.ts';
import { demandFixAction } from './demand-actions.ts';

describe('demandFixAction', () => {
  it('zones with their tool, builds with their map, taxes in the budget, desirability on its map', () => {
    const all: Record<DemandFix, ReturnType<typeof demandFixAction>> = {
      zone_R: { kind: 'tool', tool: 'zone-r', map: null },
      zone_C: { kind: 'tool', tool: 'zone-c', map: null },
      zone_I: { kind: 'tool', tool: 'zone-i', map: null },
      road: { kind: 'tool', tool: 'road', map: 'access' },
      power: { kind: 'tool', tool: 'place-coal_plant', map: 'power' },
      water: { kind: 'tool', tool: 'place-water_pump', map: 'water' },
      taxes: { kind: 'budget', tab: 'overview' },
      desirability: { kind: 'map', map: 'desirability' },
      park: { kind: 'tool', tool: 'place-plaza', map: 'parks' },
      edge_road: { kind: 'tool', tool: 'road', map: 'access' },
    };
    for (const [fix, action] of Object.entries(all)) expect(demandFixAction(fix as DemandFix), fix).toEqual(action);
  });
});
