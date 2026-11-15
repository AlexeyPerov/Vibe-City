// City issues follows a fix (UX review Low 1): a build fix folds the list into a small bar under the top
// bar that follows its cause through the core's re-rankings, and the list comes back where the player
// left it — when they leave the tool, or press "Back to City issues" — with the cause marked: its numbers
// before the fix, or "Resolved" where it stood. Pure rules: which cause the bar follows (the core's
// `causeKey`), what changed (the core's own counts, before and now) and what the HUD shows when.

import type { CityProblem } from '../core/contracts.ts';
import { causeKey, isServiceNote } from '../core/sim/problems.ts';
import type { ToolId } from '../game/tools/index.ts';

/** The parts of the list: city-wide entries, district causes, service gaps that cost nothing yet. */
export type IssueGroup = 'city' | 'districts' | 'notes';

export function groupOf(p: Pick<CityProblem, 'cityWide' | 'code' | 'severity'>): IssueGroup {
  if (p.cityWide) return 'city';
  return isServiceNote(p) ? 'notes' : 'districts';
}

/** A cause the player picked a build fix for. */
export interface IssueFix {
  /** The city it belongs to (`UiSnapshot.cityKey`): a new city or a load ends it. */
  cityKey: number;
  /** `causeKey` of the cause: the same cause in later rankings. */
  key: string;
  /** The cause as the core ranked it when the fix was picked (the snapshot's own copy). */
  before: CityProblem;
  /** Its part of the list and place in it then: a resolved cause is marked there. */
  group: IssueGroup;
  index: number;
  /** How far the list was scrolled then. */
  scroll: number;
}

/** The fix of cause `p` picked in the ranking `list` with the list scrolled by `scroll` px. */
export function startFix(p: CityProblem, list: readonly CityProblem[], scroll: number, cityKey: number): IssueFix {
  const key = causeKey(p);
  const group = groupOf(p);
  const index = list.filter((q) => groupOf(q) === group).findIndex((q) => causeKey(q) === key);
  return { cityKey, key, before: p, group, index: Math.max(0, index), scroll: Math.max(0, scroll) };
}

/** The cause in a ranking: `undefined` while there is none to look at (the snapshot has no issues), `null` once it is gone. */
export function causeIn(problems: readonly CityProblem[] | null, key: string): CityProblem | null | undefined {
  if (problems === null) return undefined;
  return problems.find((p) => causeKey(p) === key) ?? null;
}

/** What is compared: residents and jobs (the ranking key), or buildings when neither ranking counts people. */
export type FixMetric = 'affected' | 'count';

/**
 * What became of the cause since the fix was picked, by the core's counts: gone from the ranking
 * (`resolved`), other numbers (`changed`), or the same (also while there is no ranking to look at).
 */
export type FixProgress = { kind: 'same' } | { kind: 'changed' | 'resolved'; metric: FixMetric; before: number; now: number };

export function fixProgress(before: CityProblem, now: CityProblem | null | undefined): FixProgress {
  if (now === undefined) return { kind: 'same' };
  const metric: FixMetric = before.affected > 0 || (now !== null && now.affected > 0) ? 'affected' : 'count';
  if (now === null) return { kind: 'resolved', metric, before: before[metric], now: 0 };
  return before[metric] === now[metric] ? { kind: 'same' } : { kind: 'changed', metric, before: before[metric], now: now[metric] };
}

/** Where a resolved cause is marked in its part of the list, which now has `length` entries. */
export function resolvedAt(fix: Pick<IssueFix, 'index'>, length: number): number {
  return Math.min(fix.index, length);
}

/** City issues in the HUD: the list open, and the fix it follows (in the bar while the list is closed). */
export interface IssuesView {
  open: boolean;
  fix: IssueFix | null;
}

export const ISSUES_CLOSED: IssuesView = { open: false, fix: null };

export type IssuesEvent =
  /** The top bar's City issues button. */
  | { type: 'toggle' }
  /** The list's × or Esc, the bar's ×, the log or the first steps taking the column's top. */
  | { type: 'close' }
  /** A build fix in the list: its tool is picked, the list folds into the bar. */
  | { type: 'fix'; fix: IssueFix }
  /** The bar's "Back to City issues". */
  | { type: 'back' }
  /** The tool controller's tool now. */
  | { type: 'tool'; tool: ToolId };

/**
 * The next state of City issues: the bar follows a fix while the player builds — through other build
 * tools too — and the list comes back with the fix marked when they go back to Inspect (Esc, right click,
 * Q, the toolbar), press "Back to City issues" or the top bar button. Closing the list ends the fix. The
 * same object when nothing changes.
 */
export function issuesStep(view: IssuesView, event: IssuesEvent): IssuesView {
  switch (event.type) {
    case 'toggle':
      return view.open ? ISSUES_CLOSED : { open: true, fix: view.fix };
    case 'close':
      return view.open || view.fix !== null ? ISSUES_CLOSED : view;
    case 'fix':
      return { open: false, fix: event.fix };
    case 'back':
      return !view.open && view.fix !== null ? { open: true, fix: view.fix } : view;
    case 'tool':
      return !view.open && view.fix !== null && event.tool === 'inspect' ? { open: true, fix: view.fix } : view;
  }
}

/** City issues for the city in play: the fix of another city (a new city or a load since) is no fix. */
export function forCity(view: IssuesView, cityKey: number): IssuesView {
  return view.fix !== null && view.fix.cityKey !== cityKey ? { open: view.open, fix: null } : view;
}
