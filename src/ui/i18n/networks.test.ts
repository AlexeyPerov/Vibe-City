import { describe, expect, it } from 'vitest';
import type { NetworkDiagnosis } from '../../core/sim/network-diagnosis.ts';
import { sameCause, notificationFix } from '../notification-actions.ts';
import { en } from './en.ts';
import { networkCauseText } from './growth.ts';

const d = (cause: NetworkDiagnosis['cause'], extra: Partial<NetworkDiagnosis> = {}): NetworkDiagnosis => ({
  cause,
  distance: null,
  reach: cause.includes('pipe') || cause.includes('water') || cause.includes('pump') ? 6 : 4,
  share: null,
  target: null,
  supply: 0,
  demand: 0,
  ...extra,
});

describe('network texts (P4-07)', () => {
  it('every cause says what is wrong with its numbers', () => {
    expect(networkCauseText(d('no_power_reach', { distance: 7 }))).toBe('no powered grid within 4 tiles: a power line of 7 tiles would connect it');
    expect(networkCauseText(d('no_pipe_reach', { distance: 8 }))).toBe('8 tiles from the nearest pipe (water reaches 6)');
    expect(networkCauseText(d('water_radius_shrunk', { distance: 5, share: 0.884 }))).toContain('the pumps cover 88% of use');
    expect(networkCauseText(d('rolling_blackout', { supply: 6000, demand: 6500 }))).toBe('dark this month: a rolling blackout in its grid (6,500 MWh used, 6,000 made)');
    expect(networkCauseText(d('pump_polluted'))).toContain('above 512');
    expect(en.info.cause(d('pipe_broken'))).toBe('A broken pipe cuts it off from the pumps');
  });

  it('the budget names the risks of the networks and the chance of a strike', () => {
    expect(en.budget.networkRisk('power', 40)).toBe('Below 50%: power lines spark and start fires');
    expect(en.budget.networkRisk('water', 40)).toContain('pipes burst');
    expect(en.budget.networkRisk('water', 95)).toBe("Above 90%: broken pipes are repaired at the month's end");
    expect(en.budget.strikeChance('power', 50)).toBe('Strike chance: 10% a month');
    expect(en.budget.strikeChance('education', 50)).toBeNull();
    expect(en.budget.strikeChance('water', 100)).toBeNull();
  });

  it('one toast per cause: a repair replaces the burst, a later spark the earlier; aging by kind', () => {
    const n = (key: string, params: Record<string, string | number> = {}) => ({ key, params }) as Parameters<typeof sameCause>[0];
    expect(sameCause(n('pipe_burst'), n('pipes_repaired'))).toBe(true);
    expect(sameCause(n('power_line_spark'), n('power_line_spark'))).toBe(true);
    expect(sameCause(n('utility_aging', { kind: 'coal_plant' }), n('utility_aging', { kind: 'coal_plant', condition: 10 }))).toBe(true);
    expect(sameCause(n('utility_aging', { kind: 'coal_plant' }), n('utility_aging', { kind: 'water_pump' }))).toBe(false);
    expect(sameCause(n('plant_exploded'), n('plant_exploded'))).toBe(false);
    expect(notificationFix(n('pipe_burst'))).toMatchObject({ kind: 'budget', tab: 'funding' });
  });
});

describe('station window texts (P4-09 playtest)', () => {
  it('a plant funded apart from its department says the risks keep the department`s own level', () => {
    const t = en.buildingFunding;
    expect(t.departmentRisks('power', 100)).toBe("Power line sparks and strikes go by the department's own level, 100%, not by plant funding");
    expect(t.departmentRisks('waste', 40)).toBe("Strikes go by the department's own level, 40%, not by plant funding");
  });
});
