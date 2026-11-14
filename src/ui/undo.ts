// The Undo button's texts and when a key press is the HUD's Undo (DECISIONS P2-D52). Pure functions: the
// component (`UndoButton.svelte`) only draws what they return.

import { dateOf } from '../core/sim/clock.ts';
import type { UndoOutcome, UndoTarget } from '../game/session.ts';
import { undoActionOf, type UndoView } from '../game/undo-view.ts';
import { formatGameDate, formatMoneyDelta } from './format.ts';
import { en } from './i18n/en.ts';

const t = en.undo;

/** How long a press's result stays above the button, ms (real time). */
export const UNDO_FLASH_MS = 2500;

export interface UndoButtonModel {
  /** The second line: what the press reverses, or "can't". */
  short: string;
  /** The refund on the button (`+$5,000`); empty when refused or nothing was paid yet. */
  amount: string;
  blocked: boolean;
  /** The tooltip: what, where, the refund, until when, what comes next — or why not. */
  tip: string;
}

/** The button for `view` at `tick`; `mac` picks the shortcut's name (⌘Z or Ctrl+Z). */
export function undoButtonModel(view: UndoView, tick: number, mac: boolean): UndoButtonModel {
  const key = t.shortcut(mac);
  const { action } = view;
  if (view.blocked) {
    const reason = t.blocked(view.blocked, action, en.tools.issues[view.blocked]);
    return { short: t.cannot, amount: '', blocked: true, tip: t.blockedTip(action, reason) };
  }
  const tip = t.tip(action, {
    refund: view.refund,
    queued: view.queued,
    daysLeft: view.until === null ? null : view.until - tick,
    until: view.until === null ? null : formatGameDate(dateOf(view.until)),
    more: view.more,
    key,
  });
  return { short: t.short(action), amount: view.queued ? '' : formatMoneyDelta(view.refund), blocked: false, tip };
}

export interface UndoFlash {
  text: string;
  /** The second line: the refund, or why not. */
  detail: string;
  ok: boolean;
}

/** What a press did, for the note above the button (`width`: the map's, to place the action). */
export function undoFlash(width: number, outcome: UndoOutcome): UndoFlash {
  const { target, result } = outcome;
  if (!target) return { text: t.nothing, detail: '', ok: false };
  if (!result.ok) {
    const code = result.issues[0]?.code ?? 'invalid_value';
    return { text: t.refused, detail: t.refusedDetail(code, en.tools.issues[code].toLowerCase()), ok: false };
  }
  const queued = target.kind === 'queued';
  return { text: t.done(actionOf(width, target)), detail: t.doneDetail(result.refund ?? 0, queued), ok: true };
}

function actionOf(width: number, target: UndoTarget) {
  return target.kind === 'queued' ? undoActionOf(width, target.cmd, target.tiles) : undoActionOf(width, target.record.cmd, target.record.tiles);
}

/** Whether this platform names the shortcut ⌘Z. */
export function isMacPlatform(nav: { platform?: string; userAgent?: string } | undefined): boolean {
  const name = nav?.platform || nav?.userAgent || '';
  return /Mac|iPhone|iPad/.test(name);
}
