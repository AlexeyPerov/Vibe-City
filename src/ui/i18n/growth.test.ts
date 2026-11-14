import { describe, expect, it } from 'vitest';
import type { Blocker, BlockerCode } from '../../core/sim/blockers.ts';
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
    expect(r({ code: 'power_shortage', value: 1, required: 2, stage: 2 })).toBe('Spare power 1 / 2 needed for stage 2');
    expect(r({ code: 'under_construction', value: 1 })).toBe('Under construction: ready in 1 day');
    expect(r({ code: 'road_not_connected' })).toBe('The road nearby is not connected to the highway');
    expect(r({ code: 'density_limit', value: 1, required: 2, stage: 2 })).toBe('Low density: stage 2 needs medium or high density');
    expect(r({ code: 'density_limit', value: 2, required: 3, stage: 3 })).toBe('Medium density: stage 3 needs high density');
    expect(r({ code: 'density_limit', value: 2, required: 3, stage: 'big' })).toBe(
      'Medium density: a 2×2 merge needs high density on all four lots',
    );
    for (const code of ALL) expect(r({ code, value: 1, required: 2, stage: 2 }, null).length).toBeGreaterThan(10);
    expect(growthTexts.drags([{ term: 'pollution', value: -21 }, { term: 'highwayNoise', value: -10 }])).toBe(
      'Pulled down by pollution -21, highway noise -10',
    );
    expect(growthTexts.chance(0.004)).toBe('~1% chance each month');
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
