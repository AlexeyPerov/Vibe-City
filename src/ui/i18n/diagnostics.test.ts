import { describe, expect, it } from 'vitest';
import { CITY_PROBLEM_CODES, type CityProblem } from '../../core/contracts.ts';
import { diagnosticsContext } from '../../core/sim/diagnostics.ts';
import { troubleTown } from '../../core/sim/diagnostics-fixtures.ts';
import { cityProblems } from '../../core/sim/problems.ts';
import { ALERTS } from '../../game/city-alerts.ts';
import { NOTIFICATIONS } from '../../core/sim/notifications.ts';
import { en } from './en.ts';

const t = en.issues;

describe('diagnostics texts (P2-11)', () => {
  it('every notification and alert key has a text that survives missing params', () => {
    for (const key of [...Object.keys(NOTIFICATIONS), ...Object.keys(ALERTS)] as (keyof typeof en.notifications.texts)[]) {
      const text = en.notifications.texts[key]({});
      expect(text.title, key).toBeTruthy();
      expect(text.body, key).not.toContain('undefined');
    }
  });

  it('every problem of the trouble town has a title, a body, an affected line and labelled actions', () => {
    const { state } = troubleTown();
    const problems = cityProblems(state, diagnosticsContext(state));
    expect(new Set(problems.map((p) => p.code)).size).toBeGreaterThanOrEqual(4);
    for (const p of problems) {
      for (const text of [t.problemTitle(p), t.problemBody(p), t.affected(p), ...p.actions.map(t.actionLabel)]) {
        expect(text, p.code).toBeTruthy();
        expect(text, p.code).not.toMatch(/undefined|NaN/);
      }
    }
  });

  it('each code has its own title (different causes read differently)', () => {
    const base: CityProblem = {
      code: 'funds_negative',
      severity: 'warning',
      cityWide: false,
      service: 'police',
      reason: 'no_power',
      affected: 10,
      count: 2,
      amount: 30,
      exampleTile: 0,
      actions: [],
      detail: { months: 3, month: 4, monthsLeft: 5, scale: 0.5, funds: -10, tiles: 2, capacity: 10, generation: 20, low: 1, medium: 1 },
    };
    const titles = CITY_PROBLEM_CODES.map((code) => t.problemTitle({ ...base, code }));
    expect(new Set(titles).size).toBe(CITY_PROBLEM_CODES.length);
    for (const code of CITY_PROBLEM_CODES) expect(t.problemBody({ ...base, code })).not.toMatch(/undefined|NaN/);
  });

  it('recoveries name what came back', () => {
    const text = en.notifications.texts.recovered({ items: 'overload:police,stopped:no_power,street_waste,landfill,risk:fire,forecast' });
    expect(text.body).toBe('Resolved: police places, power for civic buildings, waste collection, landfill room, fire risk, the budget forecast.');
  });

  it('the breakdown names the shortage factor with the transition', () => {
    expect(en.inspect.shortage({ factor: 0.125, ramp: 0.5, adaptation: 0.25 })).toBe(
      'Shortage penalties at 13%: 50% by population (0 below 1,000, full from 5,000) × 25% while the city adapts to the new rules',
    );
    expect(t.shortage({ factor: 1, ramp: 1, adaptation: 1 })).toBeNull();
  });
});
