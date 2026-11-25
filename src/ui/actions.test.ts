import { describe, expect, it } from 'vitest';
import { CITY_PROBLEM_CODES, type CityProblem, type ProblemAction } from '../core/contracts.ts';
import { isMapKind, mapViewsOf } from '../core/sim/maps.ts';
import { isToolId } from '../game/tools/index.ts';
import { isOverlayMode } from '../render/overlay-modes.ts';
import { BUILD_TOOL, CONTEXT_MAP, issueFix } from './actions.ts';
import { BUDGET_TABS } from './i18n/management.ts';

const cause = (code: CityProblem['code'], service: CityProblem['service'] = null): Pick<CityProblem, 'code' | 'service'> => ({ code, service });

describe('issueFix: the cause → action mapping of City issues (P3-14)', () => {
  it('a strike: police and fire open the Funding tab; schools build one with their coverage map', () => {
    expect(issueFix(cause('department_strike', 'police'), { kind: 'funding', department: 'police' })).toEqual({ kind: 'budget', tab: 'funding' });
    expect(issueFix(cause('department_strike', 'education'), { kind: 'build', target: 'primary_school' })).toEqual({
      kind: 'tool',
      tool: 'place-primary_school',
      map: 'education',
      view: 'coverage',
    });
  });

  it('a hotspot without fire cover: the fire station on the fire map, Hazard view', () => {
    expect(issueFix(cause('fire_hotspot'), { kind: 'build', target: 'fire_station' })).toEqual({ kind: 'tool', tool: 'place-fire_station', map: 'fire', view: 'hazard' });
  });

  it('homes without police: a station with the police coverage, or the police funding', () => {
    expect(issueFix(cause('service_out_of_range', 'police'), { kind: 'build', target: 'police_station' })).toEqual({
      kind: 'tool',
      tool: 'place-police_station',
      map: 'police',
      view: 'coverage',
    });
    expect(issueFix(cause('service_out_of_range', 'police'), { kind: 'funding', department: 'police' })).toEqual({ kind: 'budget', tab: 'funding' });
  });

  it('a rolling blackout: a power plant on the power map; full landfills: landfill on the waste map; loans: the Loans tab', () => {
    expect(issueFix(cause('power_shortage'), { kind: 'build', target: 'coal_plant' })).toEqual({ kind: 'tool', tool: 'place-coal_plant', map: 'power', view: null });
    expect(issueFix(cause('waste_landfill_full'), { kind: 'build', target: 'landfill' })).toEqual({ kind: 'tool', tool: 'landfill', map: 'waste', view: null });
    expect(issueFix(cause('landfill_filling'), { kind: 'build', target: 'landfill' })).toMatchObject({ tool: 'landfill', map: 'waste' });
    expect(issueFix(cause('loan_unaffordable'), { kind: 'budget', tab: 'loan' })).toEqual({ kind: 'budget', tab: 'loan' });
    expect(issueFix(cause('service_over_capacity', 'health'), { kind: 'build', target: 'clinic' })).toMatchObject({ tool: 'place-clinic', map: 'health', view: 'coverage' });
  });

  it('every action of every cause leads somewhere that exists: a tool, a map and a view it has, or a budget tab', () => {
    const targets = Object.keys(BUILD_TOOL) as (keyof typeof BUILD_TOOL)[];
    const actions: ProblemAction[] = [
      ...targets.map((target) => ({ kind: 'build' as const, target })),
      { kind: 'funding', department: 'police' },
      { kind: 'budget', tab: 'overview' },
      { kind: 'budget', tab: 'forecast' },
      { kind: 'budget', tab: 'loan' },
    ];
    for (const code of CITY_PROBLEM_CODES) {
      for (const service of [null, 'police', 'fire', 'education', 'health'] as const) {
        for (const a of actions) {
          const f = issueFix(cause(code, service), a);
          if (f.kind === 'budget') {
            expect(BUDGET_TABS).toContain(f.tab);
            continue;
          }
          expect(isToolId(f.tool)).toBe(true);
          if (f.map !== null) expect(isOverlayMode(f.map)).toBe(true);
          if (f.view !== null) {
            expect(f.map !== null && isMapKind(f.map) && mapViewsOf(f.map).includes(f.view)).toBe(true);
          }
        }
      }
    }
    // A build fix whose tool has a context map shows that map (or a more specific one of its cause).
    expect(CONTEXT_MAP[BUILD_TOOL.fire_station]).toBe('fire');
  });
});
