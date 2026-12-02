import { describe, expect, it } from 'vitest';
import { GROWTH_CHECKS, type Blocker, type BlockerCode, type GrowthCheck } from '../../core/sim/blockers.ts';
import { MAP_VIEWS } from '../../core/sim/maps.ts';
import { OVERLAY_KINDS, overlayLegend } from '../../render/overlay-modes.ts';
import { growthTexts, overlayTexts } from './growth.ts';

const ALL: BlockerCode[] = [
  'no_zone', 'on_road', 'occupied', 'no_road_access', 'road_not_connected', 'zone_demand_negative', 'low_demand',
  'no_power', 'no_water', 'power_shortage', 'water_shortage', 'low_desirability', 'too_young', 'under_construction',
  'abandoned', 'max_level', 'no_merge_partners', 'density_limit',
];

describe('growth texts', () => {
  it('say every reason with its numbers', () => {
    const r = (b: Blocker, zone: 'R' | 'C' | 'I' | null = 'R'): string => growthTexts.reason(b, zone);
    expect(r({ code: 'low_desirability', value: 32, required: 40, stage: 2 })).toBe('Desirability 32 / 40 needed for stage 2');
    expect(r({ code: 'low_desirability', value: 64.75, required: 65, stage: 'big' })).toBe('Desirability 64 / 65 needed for a 2×2 merge');
    expect(r({ code: 'too_young', value: 4, required: 6, daysLeft: 50, stage: 2 })).toBe('Too young for stage 2: ~2 months to go');
    expect(r({ code: 'too_young', value: 5, required: 6, daysLeft: 12, stage: 2 })).toBe('Too young for stage 2: 12 days to go');
    expect(r({ code: 'zone_demand_negative', value: -12, required: 0 }, 'C')).toBe('No demand for shops (-12)');
    expect(r({ code: 'zone_demand_negative', value: -42, required: -40, noPower: true })).toBe(
      'No demand for homes (-42): nobody moves to a town without power, build a power plant',
    );
    expect(r({ code: 'low_demand', value: 3, required: 5, stage: 2, noPower: true })).toContain('without power');
    expect(r({ code: 'zone_demand_negative', value: -45, required: -30, decline: true }, 'I')).toContain('below -30 buildings get abandoned');
    expect(r({ code: 'power_shortage', value: 1, required: 2, stage: 2 })).toBe('Spare power 1 / 2 MWh needed for stage 2');
    expect(r({ code: 'under_construction', value: 1 })).toBe('Under construction: ready in 1 day');
    expect(r({ code: 'road_not_connected' })).toBe('The road nearby is not connected to the highway');
    expect(r({ code: 'density_limit', value: 1, required: 2, stage: 2 })).toBe('Low density: stage 2 needs medium or high density');
    expect(r({ code: 'density_limit', value: 2, required: 3, stage: 3 })).toBe('Medium density: stage 3 needs high density');
    expect(r({ code: 'density_limit', value: 2, required: 3, stage: 'big' })).toBe(
      'Medium density: a 2×2 merge needs high density on all four lots',
    );
    for (const code of ALL) expect(r({ code, value: 1, required: 2, stage: 2 }, null).length).toBeGreaterThan(10);
    expect(growthTexts.drags([{ term: 'air', value: -21 }, { term: 'noise', value: -5 }])).toBe(
      'Pulled down by air pollution -21, highway noise -5',
    );
    expect(growthTexts.chance(0.004)).toBe('~1% chance each month');
  });

  it('say each line of the checklist: a met condition with its numbers, an unmet one with what is wrong (P2-D51)', () => {
    const c = (check: GrowthCheck, step: 'lot' | 2 | 3 | 'big' = 2, zone: 'R' | 'C' | 'I' | null = 'R'): string => growthTexts.check(check, step, zone);
    // The review's house: low density, no power plant.
    expect(growthTexts.needs(2)).toBe('Stage 2 needs all of these');
    expect(growthTexts.missing(2)).toBe('2 missing');
    expect(c({ code: 'road', blocker: null })).toBe('Road to the highway');
    expect(c({ code: 'power', blocker: { code: 'no_power', stage: 2 } })).toBe('No power: no working power plant in its grid (connect one with a power line)');
    expect(c({ code: 'density', value: 1, required: 2, blocker: { code: 'density_limit', value: 1, required: 2, stage: 2 } })).toBe(
      'Low density: stage 2 needs medium or high density',
    );
    expect(c({ code: 'demand', value: 45, required: 5, blocker: null })).toBe('Demand for homes +45 (needs +5)');
    expect(c({ code: 'desirability', value: 52.4, required: 40, blocker: null })).toBe('Desirability 52 (needs 40)');
    expect(c({ code: 'age', value: 9, required: 6, blocker: null })).toBe('Old enough: 9 months (needs 6)');
    // Unmet numbers and the rest of the codes.
    expect(c({ code: 'density', value: 2, required: 2, blocker: null })).toBe('Medium density allows stage 2');
    expect(c({ code: 'age', value: 4, required: 6, blocker: { code: 'too_young', value: 4, required: 6, daysLeft: 50, stage: 2 } })).toBe(
      'Too young: 4 of 6 months, ~2 months to go',
    );
    expect(c({ code: 'demand', value: 3, required: 5, blocker: { code: 'low_demand', value: 3, required: 5, stage: 2, noPower: true } })).toBe(
      'Demand for homes +3 (needs +5): nobody moves to a town without power, build a power plant',
    );
    expect(c({ code: 'power', blocker: { code: 'power_shortage', value: 1, required: 2, stage: 2 } })).toBe('Not enough spare power: 1 of 2 MWh needed');
    expect(c({ code: 'water', blocker: { code: 'no_water', stage: 3 } }, 3)).toBe('No water: no pipe from a working water pump within 6 tiles (pumps need power)');
    expect(c({ code: 'road', blocker: { code: 'road_not_connected', stage: 2 } })).toBe('The road nearby is not connected to the highway');
    // A first building: demand above the bound.
    expect(growthTexts.needs('lot')).toBe('A building needs all of these');
    expect(c({ code: 'demand', value: 12, required: -40, blocker: null }, 'lot')).toBe('Demand for homes +12 (needs above -40)');
    expect(c({ code: 'demand', value: -45, required: -40, blocker: { code: 'zone_demand_negative', value: -45, required: -40 } }, 'lot', 'C')).toBe(
      'No demand for shops: -45 (needs above -40)',
    );
    // A merge.
    expect(growthTexts.needs('big')).toBe('A 2×2 merge needs all of these');
    expect(c({ code: 'partners', blocker: { code: 'no_merge_partners', stage: 'big' } }, 'big')).toBe('No 2×2 square of four stage-3 neighbours yet');
    expect(c({ code: 'density', value: 3, required: 3, blocker: null }, 'big')).toBe('High density: a 2×2 merge needs it on all four lots');
    expect(c({ code: 'desirability', value: 59.75, required: 60, blocker: { code: 'low_desirability', value: 59.75, required: 60, stage: 'big' } }, 'big')).toBe(
      'Desirability 59 (needs 60)',
    );
    for (const code of GROWTH_CHECKS) expect(c({ code, value: 1, required: 2, blocker: null }, 3, null).length).toBeGreaterThan(4);
  });

  it('the folded checklist of a tile with nothing unmet, and the Maps button of a short window (UX review Medium 7)', () => {
    expect(growthTexts.allMet(2, 6)).toBe('Stage 2: all 6 conditions met');
    expect(growthTexts.allMet('big', 7)).toBe('A 2×2 merge: all 7 conditions met');
    expect(growthTexts.allMet('lot', 4)).toBe('A building: all 4 conditions met');
    expect(overlayTexts.menuLabel(null)).toBe('Maps');
    expect(overlayTexts.menuLabel(overlayTexts.names.police)).toBe(`Maps: ${overlayTexts.names.police}`);
    expect(overlayTexts.menuHint).toContain('O');
  });

  it('every overlay has a name, a hint and a label for every legend item and scale, in both views (P2-11)', () => {
    for (const mode of OVERLAY_KINDS) {
      expect(overlayTexts.names[mode]).toBeTruthy();
      expect(overlayTexts.hints[mode]).toBeTruthy();
      for (const view of MAP_VIEWS) {
        for (const section of overlayLegend(mode, view).sections) {
          if (section.kind === 'scale') {
            expect(overlayTexts.scales[section.key].title, `${mode} ${section.key}`).toBeTruthy();
            expect(overlayTexts.scales[section.key].ends).toHaveLength(2);
          } else {
            for (const item of section.items) expect(overlayTexts.categoryLabels(mode)?.[item.key], `${mode} ${item.key}`).toBeTruthy();
          }
        }
      }
    }
  });
});
