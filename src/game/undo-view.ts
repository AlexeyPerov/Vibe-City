// What the HUD's Undo button shows (DECISIONS P2-D52): the action the next undo reverses, whether it can
// and why not, the refund and until when. Built from the session's undo target and the core's own
// validation of the `undo` command, so the button never promises what the command would refuse.

import { undoAnchor, undoDeadline, undoRefund, zonedDensity } from '../core/rules/cmd-undo.ts';
import type { IssueCode, UndoableCommand } from '../core/rules/commands.ts';
import type { PlaceableKind, TileCoord, ZoneDensity, ZoneKey } from '../core/types.ts';
import type { GameSession } from './session.ts';

export type UndoActionType = 'road' | 'line' | 'pipe' | 'zone' | 'landfill' | 'density' | 'building';

/** A build action as the HUD names it. */
export interface UndoActionView {
  type: UndoActionType;
  /** Tiles it changed (a building: its footprint). */
  tiles: number;
  /** Zoning: the zone; zoning and the density brush: the density it set. */
  zone: ZoneKey | null;
  density: ZoneDensity | null;
  building: PlaceableKind | null;
  /** Where it is: its first tile, or the building's top-left. */
  at: TileCoord;
}

export interface UndoView {
  action: UndoActionView;
  /** Still waiting for its tick (the clock runs): undo withdraws it, nothing was charged. */
  queued: boolean;
  /** Money the undo gives back (0 for a queued one). */
  refund: number;
  /** Why it cannot be undone now (`undo_expired`, `undo_changed`, `undo_built`…); `null` when it can. */
  blocked: IssueCode | null;
  /** First tick at which it can no longer be undone (the next month's first day); `null` when queued. */
  until: number | null;
  /** Further presses of Undo after this one. */
  more: number;
}

const TYPES: Record<UndoableCommand['type'], UndoActionType> = {
  buildRoad: 'road',
  buildPowerLine: 'line',
  buildPipe: 'pipe',
  zone: 'zone',
  zoneLandfill: 'landfill',
  setZoneDensity: 'density',
  placeBuilding: 'building',
};

/** The HUD's view of a build command that changed `tiles` on a map `width` tiles wide. */
export function undoActionOf(width: number, cmd: UndoableCommand, tiles: readonly number[]): UndoActionView {
  const first = tiles[0] ?? 0;
  return {
    type: TYPES[cmd.type],
    tiles: tiles.length,
    zone: cmd.type === 'zone' ? cmd.zone : null,
    density: cmd.type === 'zone' ? zonedDensity(cmd) : cmd.type === 'setZoneDensity' ? cmd.density : null,
    building: cmd.type === 'placeBuilding' ? cmd.kind : null,
    at: cmd.type === 'placeBuilding' ? { x: cmd.x, y: cmd.y } : { x: first % width, y: Math.floor(first / width) },
  };
}

/** The Undo button's view of the session now; `null` when there is nothing to undo. */
export function undoView(session: GameSession): UndoView | null {
  const target = session.undoTarget();
  if (!target) return null;
  const { world } = session.state;
  const more = Math.max(0, session.undoSteps - 1);
  if (target.kind === 'queued') {
    return { action: undoActionOf(world.width, target.cmd, target.tiles), queued: true, refund: 0, blocked: null, until: null, more };
  }
  const { record } = target;
  const check = session.preview({ type: 'undo', action: record });
  const action = undoActionOf(world.width, record.cmd, record.tiles);
  action.at = undoAnchor(world, record);
  return {
    action,
    queued: false,
    refund: undoRefund(session.state, record),
    blocked: check.ok ? null : (check.issues[0]?.code ?? 'invalid_value'),
    until: undoDeadline(record),
    more: check.ok ? more : 0,
  };
}
