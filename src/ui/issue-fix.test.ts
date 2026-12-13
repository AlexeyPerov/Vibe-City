import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import type { CityProblem } from '../core/contracts.ts';
import { diagnosticsContext } from '../core/sim/diagnostics.ts';
import { civic, troubleTown } from '../core/sim/diagnostics-fixtures.ts';
import { causeKey, cityProblems } from '../core/sim/problems.ts';
import type { GameState } from '../core/state.ts';
import { causeIn, fixProgress, forCity, groupOf, issuesStep, ISSUES_CLOSED, resolvedAt, startFix, type IssueFix, type IssuesView } from './issue-fix.ts';
import { en } from './i18n/en.ts';

const t = en.issues;
const rank = (state: GameState): CityProblem[] => cityProblems(state, diagnosticsContext(state));
const byCode = (list: readonly CityProblem[], code: CityProblem['code'], service: CityProblem['service'] = null): CityProblem =>
  list.find((p) => p.code === code && p.service === service)!;

describe('City issues follows a fix (UX review Low 1)', () => {
  it('the bar finds its cause in later rankings by the core key, with the numbers the core gives it then', () => {
    const { state, far, hospital } = troubleTown();
    // P5-02: SC4 lot capacities (AP-47) — the town's small houses stay below the penalty ramp and fit the clinic's
    // 50 places: its population record goes to the end of the ramp (service gaps are district causes, not notes) and
    // the clinic to 1 % (5 places, short of its patients).
    state.stats.population = BALANCE.desirability.shortageRamp.to;
    hospital.funding = 1;
    const before = rank(state);
    const missing = byCode(before, 'service_missing', 'fire');
    const fix = startFix(missing, before, 120, 3);
    expect(fix).toMatchObject({ cityKey: 3, key: causeKey(missing), group: 'districts', scroll: 120, before: missing });
    expect(fix.index).toBe(before.filter((p) => groupOf(p) === 'districts').indexOf(missing));
    expect(causeIn(null, fix.key)).toBeUndefined();
    expect(causeIn(before, fix.key)).toBe(missing);
    expect(fixProgress(missing, causeIn(null, fix.key))).toEqual({ kind: 'same' });
    expect(fixProgress(missing, missing)).toEqual({ kind: 'same' });

    // A fire station being built in the north-east corner: "no fire station yet" is now "out of reach"
    // for fewer people — the same cause, re-ranked; the bar compares the core's counts.
    civic(state, 'fire_station', 31, 0).state = 'construction';
    const after = rank(state);
    const now = causeIn(after, fix.key)!;
    expect(now.code).toBe('service_out_of_range');
    expect(now).toBe(byCode(after, 'service_out_of_range', 'fire'));
    expect(fixProgress(missing, now)).toEqual({ kind: 'changed', metric: 'affected', before: missing.affected, now: now.affected });
    expect(now.affected).toBeLessThan(missing.affected);

    // Another cause of the same service is another key: the clinic overload never stands for its reach.
    const over = byCode(after, 'service_over_capacity', 'health');
    expect(causeIn(after, causeKey(over))).toBe(over);
    expect(causeKey(over)).not.toBe(causeKey(byCode(after, 'service_out_of_range', 'health')));

    // Street waste cleared and the landfills emptied: the waste cause is gone — resolved, by people.
    const full = byCode(after, 'waste_landfill_full');
    const waste = startFix(full, after, 0, 3);
    for (const b of far) b.waste = 0;
    state.waste.landfill = state.waste.landfill.map((c) => ({ ...c, stored: 0 }));
    const clean = rank(state);
    expect(causeIn(clean, waste.key)).toBeNull();
    expect(fixProgress(full, null)).toEqual({ kind: 'resolved', metric: 'affected', before: full.affected, now: 0 });
    expect(t.was(full, 'affected')).toBe(`was ${full.affected.toLocaleString('en-US')} residents and jobs`);
  });

  it('a cause that counts no people compares what it counts; its text names it', () => {
    const tiles: CityProblem = {
      code: 'landfill_filling',
      severity: 'info',
      cityWide: false,
      service: null,
      reason: null,
      affected: 0,
      count: 4,
      amount: 20,
      exampleTile: null,
      actions: [{ kind: 'build', target: 'landfill' }],
      detail: { months: 3 },
    };
    expect(fixProgress(tiles, { ...tiles, count: 6, detail: { months: 9 } })).toEqual({ kind: 'changed', metric: 'count', before: 4, now: 6 });
    expect(fixProgress(tiles, { ...tiles })).toEqual({ kind: 'same' });
    expect(fixProgress(tiles, null)).toEqual({ kind: 'resolved', metric: 'count', before: 4, now: 0 });
    expect(t.was(tiles, 'count')).toBe('was 4 landfill tiles');
    const plants: CityProblem = { ...tiles, code: 'utility_not_working', reason: 'no_road', count: 1 };
    expect(t.was(plants, 'count')).toBe('was 1 building');
    // People in one ranking and none in the other: people are what is compared.
    expect(fixProgress({ ...plants, affected: 0 }, { ...plants, affected: 300 })).toEqual({ kind: 'changed', metric: 'affected', before: 0, now: 300 });
  });

  it('groups and places: service notes apart, a resolved cause is marked where it stood or at the end', () => {
    const { state } = troubleTown();
    state.stats.population = 900; // below the penalty ramp: service gaps are notes
    const list = rank(state);
    const note = byCode(list, 'service_missing', 'fire');
    expect(groupOf(note)).toBe('notes');
    const fix = startFix(note, list, 0, 1);
    expect(fix.group).toBe('notes');
    expect(fix.index).toBe(list.filter((p) => groupOf(p) === 'notes').indexOf(note));
    expect(groupOf({ cityWide: true, code: 'funds_negative', severity: 'critical' })).toBe('city');
    expect(resolvedAt({ index: 2 }, 5)).toBe(2);
    expect(resolvedAt({ index: 4 }, 3)).toBe(3);
  });

  it('the bar while the player builds, the list back on Inspect, Back or the top bar; closing ends the fix', () => {
    const { state } = troubleTown();
    const list = rank(state);
    const fix: IssueFix = startFix(list.find((p) => !p.cityWide)!, list, 40, 1);
    const open: IssuesView = issuesStep(ISSUES_CLOSED, { type: 'toggle' });
    expect(open).toEqual({ open: true, fix: null });
    // A build fix: the bar.
    const bar = issuesStep(open, { type: 'fix', fix });
    expect(bar).toEqual({ open: false, fix });
    // Other tools — a road to the new station, the bulldozer — keep the bar.
    for (const tool of ['place-fire_station', 'road', 'bulldoze', 'zone-r'] as const) expect(issuesStep(bar, { type: 'tool', tool })).toBe(bar);
    // Back to Inspect (Esc, right click, Q): the list with the fix marked.
    const back = issuesStep(bar, { type: 'tool', tool: 'inspect' });
    expect(back).toEqual({ open: true, fix });
    expect(issuesStep(back, { type: 'tool', tool: 'inspect' })).toBe(back);
    expect(issuesStep(back, { type: 'tool', tool: 'road' })).toBe(back); // the open list stays as it is
    expect(issuesStep(bar, { type: 'back' })).toEqual({ open: true, fix });
    expect(issuesStep(bar, { type: 'toggle' })).toEqual({ open: true, fix });
    expect(issuesStep(back, { type: 'back' })).toBe(back);
    // Another fix from the list replaces it.
    const other = { ...fix, key: 'other' };
    expect(issuesStep(back, { type: 'fix', fix: other })).toEqual({ open: false, fix: other });
    // Closing the list or the bar, or the log taking their place, ends the fix.
    expect(issuesStep(back, { type: 'close' })).toBe(ISSUES_CLOSED);
    expect(issuesStep(back, { type: 'toggle' })).toBe(ISSUES_CLOSED);
    expect(issuesStep(bar, { type: 'close' })).toBe(ISSUES_CLOSED);
    expect(issuesStep(ISSUES_CLOSED, { type: 'close' })).toBe(ISSUES_CLOSED);
    expect(issuesStep(ISSUES_CLOSED, { type: 'tool', tool: 'inspect' })).toBe(ISSUES_CLOSED);
    expect(issuesStep(ISSUES_CLOSED, { type: 'back' })).toBe(ISSUES_CLOSED);
    // A new city or a load: the fix of the old one is no fix — no bar, and Inspect does not bring the list.
    expect(forCity(bar, 1)).toBe(bar);
    expect(forCity(open, 2)).toBe(open);
    const stale = forCity(bar, 2);
    expect(stale).toEqual(ISSUES_CLOSED);
    expect(issuesStep(stale, { type: 'tool', tool: 'inspect' })).toBe(stale);
    expect(forCity(back, 2)).toEqual({ open: true, fix: null });
  });
});
