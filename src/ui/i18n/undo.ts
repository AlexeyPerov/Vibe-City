// Texts of the Undo button and its shortcut (DECISIONS P2-D52). Numbers come from BALANCE.

import { BALANCE } from '../../core/config/balance.ts';
import type { IssueCode } from '../../core/rules/commands.ts';
import type { PlaceableKind, ZoneDensity, ZoneKey } from '../../core/types.ts';
import type { UndoActionType, UndoActionView } from '../../game/undo-view.ts';
import { formatCount, formatMoney } from '../format.ts';
import { byKind, kindName } from './kinds.ts';

const { accessRadius } = BALANCE.roads;
const lineReach = BALANCE.networks.powerLine.reach;
const pipeReach = BALANCE.networks.pipe.reach;

const tiles = (n: number): string => (n === 1 ? '1 tile' : `${formatCount(n)} tiles`);
const days = (n: number): string => (n === 1 ? '1 day' : `${formatCount(n)} days`);

const ZONES: Record<ZoneKey, string> = { R: 'residential', C: 'commercial', I: 'industrial' };
const DENSITIES: Record<ZoneDensity, string> = { low: 'low', medium: 'medium', high: 'high' };
const BUILDINGS: Record<PlaceableKind, string> = byKind(kindName);

/** What the action was, as an object of "Undo …": "the power plant", "the road (5 tiles)". */
function what(a: UndoActionView): string {
  switch (a.type) {
    case 'road':
      return `the road (${tiles(a.tiles)})`;
    case 'line':
      return `the power line (${tiles(a.tiles)})`;
    case 'pipe':
      return `the pipes (${tiles(a.tiles)})`;
    case 'zone':
      return `the ${ZONES[a.zone ?? 'R']} zoning (${tiles(a.tiles)}, ${DENSITIES[a.density ?? 'low']})`;
    case 'landfill':
      return `the landfill (${tiles(a.tiles)})`;
    case 'density':
      return `the density change to ${DENSITIES[a.density ?? 'low']} (${tiles(a.tiles)})`;
    case 'building':
      return a.building ? `the ${BUILDINGS[a.building]}` : 'the building';
  }
}

/** The short name on the button's second line. */
const SHORT: Record<UndoActionType, (a: UndoActionView) => string> = {
  road: () => 'road',
  line: () => 'power line',
  pipe: () => 'pipes',
  zone: (a) => `${a.zone ?? ''} zone`,
  landfill: () => 'landfill',
  density: () => 'density',
  building: (a) => (a.building ? BUILDINGS[a.building] : 'building'),
};

/** Why an undo is refused, for this kind of action (`undo_*` codes); other codes use the tools' issue texts. */
const BLOCKED: Partial<Record<IssueCode, Record<UndoActionType, string>>> = {
  undo_expired: {
    road: 'the month it was built in has ended: its upkeep and effects are booked',
    line: 'the month it was built in has ended: its upkeep and effects are booked',
    pipe: 'the month they were laid in has ended: their upkeep and effects are booked',
    zone: 'the month it was zoned in has ended',
    landfill: 'the month it was zoned in has ended',
    density: 'the month it was changed in has ended',
    building: 'the month it was built in has ended: its upkeep and effects are booked',
  },
  undo_changed: {
    road: 'part of it has been bulldozed since',
    line: 'part of it has been bulldozed, zoned or paved over since',
    pipe: 'some of them have been removed or have burst since',
    zone: 'some of the lots have been rezoned, dezoned or cleared since',
    landfill: 'some of its tiles have been dezoned or built over since',
    density: 'some of the lots have changed since',
    building: 'it is not there any more',
  },
  undo_built: {
    road: `a building has appeared within ${accessRadius} tiles of it since`,
    line: `a building has appeared within ${lineReach} tiles of it since`,
    pipe: `a building has appeared within ${pipeReach} tiles of them since`,
    zone: 'a building has started on one of the lots',
    landfill: 'something has been built there since',
    density: 'a building there has appeared or grown since',
    building: 'something has been built there since',
  },
  // Only placements replace buildings (P2-D53); the other kinds never carry this code.
  undo_demolished: {
    road: 'buildings were demolished for it',
    line: 'buildings were demolished for it',
    pipe: 'buildings were demolished for it',
    zone: 'buildings were demolished for it',
    landfill: 'buildings were demolished for it',
    density: 'buildings were demolished for it',
    building: 'buildings were demolished to make room for it, and they cannot be brought back',
  },
};

/** Why an undo was refused, in a few words (the note after a press). */
const SHORT_REASONS: Partial<Record<IssueCode, string>> = {
  undo_expired: 'the month has ended',
  undo_changed: 'it has changed since',
  undo_built: 'built on since',
  undo_demolished: 'buildings were demolished',
};

export const undoTexts = {
  button: 'Undo',
  /** The key on this platform: ⌘Z on a Mac, Ctrl+Z elsewhere. */
  shortcut: (mac: boolean): string => (mac ? '⌘Z' : 'Ctrl+Z'),
  /** The button's second line: what the press reverses, short. */
  short: (a: UndoActionView): string => SHORT[a.type](a),
  what,
  /** Why it cannot be undone, the end of "Can't undo …: ". */
  blocked: (code: IssueCode, a: UndoActionView, fallback: string): string => BLOCKED[code]?.[a.type] ?? fallback.toLowerCase(),
  /** The button's tooltip. */
  tip: (a: UndoActionView, o: { refund: number; queued: boolean; daysLeft: number | null; until: string | null; more: number; key: string }): string => {
    const head = `Undo ${what(a)} at ${a.at.x}, ${a.at.y}`;
    const money = o.queued ? 'It is not built yet: nothing was paid.' : `Refunds ${formatMoney(o.refund)}, all it cost.`;
    const when =
      o.daysLeft === null || o.until === null
        ? ''
        : ` Possible until the month closes (${o.until}, in ${days(o.daysLeft)} of game time).`;
    const more = o.more > 0 ? ` Then ${o.more === 1 ? '1 earlier action' : `${formatCount(o.more)} earlier actions`}, latest first.` : '';
    return `${head}. ${money}${when}${more} (${o.key})`;
  },
  /** The tooltip of a refused undo. */
  blockedTip: (a: UndoActionView, reason: string): string =>
    `Can't undo ${what(a)} at ${a.at.x}, ${a.at.y}: ${reason}. Undo goes back one action at a time, latest first.`,
  /** The button's second line when refused. */
  cannot: "can't",
  /**
   * The note above the button after a press (button or key): two short lines, as narrow as the button (on
   * a 1024 px window the density picker and the maps panel leave no more room); the full story is the tooltip.
   */
  done: (a: UndoActionView): string => `Undone: ${SHORT[a.type](a)}`,
  doneDetail: (refund: number, queued: boolean): string => (queued ? 'before it was built' : `+${formatMoney(refund)}`),
  refused: "Can't undo",
  /** Why not, in a few words (`undo_*` codes; others use the tools' issue texts). */
  refusedDetail: (code: IssueCode, fallback: string): string => SHORT_REASONS[code] ?? fallback,
  nothing: 'Nothing to undo',
  /** The Controls window row. */
  controls: (key: string): readonly [string, string] =>
    [key, 'Undo the last build action (roads, zones, density, buildings) until the month ends; refunds its price'] as const,
};
