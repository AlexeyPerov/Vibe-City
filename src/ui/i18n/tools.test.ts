import { describe, expect, it } from 'vitest';
import { placeableTerms } from '../../core/sim/placement.ts';
import { TOOL_FAMILY_IDS, TOOL_IDS, type DensityChange } from '../../game/tools/index.ts';
import { en } from './en.ts';

const full = { police: 100, fire: 100, education: 100, health: 100, parks: 100, waste: 100 };

describe('build tool texts (P2-09)', () => {
  it('every tool and family has a name, a price line and a hint', () => {
    for (const id of TOOL_IDS) {
      expect(en.tools.names[id], id).toBeTruthy();
      expect(en.tools.costs[id], id).toBeTruthy();
      expect(en.tools.hints[id], id).toBeTruthy();
    }
    for (const f of TOOL_FAMILY_IDS) {
      expect(en.tools.families[f]).toBeTruthy();
      expect(en.tools.familyCosts[f]).toMatch(/\$/);
      expect(en.tools.familyHints[f]).toBeTruthy();
    }
  });

  it('the placement lines name the upkeep at the funding and the capacity at it', () => {
    const police = placeableTerms('police_station', { ...full, police: 50 });
    expect(en.tools.placementUpkeep(police)).toBe('+$120/month upkeep at 50% police funding');
    expect(en.tools.placementEffect(police)).toBe('Protects 1,250 residents within 12 tiles (2,500 at 100%)');
    expect(en.tools.placementEffect(placeableTerms('park', full))).toBe('Lifts nearby homes and shops within 4 tiles');
    expect(en.tools.placementUpkeep(placeableTerms('power_plant', full))).toBe('+$300/month upkeep');
    expect(en.tools.buildTime(45)).toBe('Ready 45 days after placing');
    expect(en.tools.buildTime(0)).toBeNull();
  });

  it('the downzone hint: buildings stay, growth is limited; raising says what lots may reach', () => {
    const down: DensityChange = { density: 'low', maxStage: 1, lowered: 4, raised: 0, aboveLimit: 2, partial: [] };
    expect(en.tools.densityLines(down)).toEqual([
      'Lower density: buildings stay as they are; new growth only up to stage 1',
      '2 buildings are above that: kept, but no longer grow',
    ]);
    expect(en.tools.densityLines({ ...down, density: 'high', maxStage: 3, lowered: 0, raised: 3, aboveLimit: 0 })).toEqual([
      'Higher density: lots may grow up to stage 3 and 2×2 merges',
    ]);
    expect(en.tools.densityLines({ ...down, lowered: 0 })).toEqual([]);
  });
});
