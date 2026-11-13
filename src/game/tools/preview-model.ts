// What a tool preview shows for a validation result (D-16: the same `validateCommand` as the
// dispatch): green tiles that will change, red tiles where the action is impossible, a yellow
// footprint outline, and the one reason the tooltip names. Pure: unit-tested without a renderer.

import type { Command, IssueCode, ValidationResult } from '../../core/rules/commands.ts';
import type { TileIndex, TileRect } from '../../core/types.ts';
import { pathTileIndices, rectTileIndices } from './geometry.ts';
import type { ToolId, ToolTarget, ToolWarning } from './types.ts';

/** Codes that only explain tiles skipped for free (D-31): never red, never a failure by themselves. */
const BENIGN: ReadonlySet<IssueCode> = new Set<IssueCode>(['same_zone', 'nothing_to_do']);

export function isBenignIssue(code: IssueCode): boolean {
  return BENIGN.has(code);
}

/**
 * - `ok`: applies fully;
 * - `partial`: applies, but some tiles are skipped (red);
 * - `blocked`: nothing applies (not enough money, a building in the way everywhere, …);
 * - `idle`: nothing would change and nothing is wrong (already zoned, an existing road).
 */
export type PreviewSeverity = 'ok' | 'partial' | 'blocked' | 'idle';

export interface ToolPreview {
  tool: ToolId;
  /** `hover`: what a click here would do; `drag`: the gesture in progress. */
  phase: 'hover' | 'drag';
  cmd: Command;
  result: ValidationResult;
  /** Tiles drawn green: they change on release. */
  okTiles: TileIndex[];
  /** Tiles drawn red: the action cannot touch them. */
  badTiles: TileIndex[];
  /** Footprint outline (yellow). */
  outline: TileRect | null;
  /** The reason the tooltip shows; `null` when there is nothing to explain. */
  issue: IssueCode | null;
  /** A warning about a command that applies (the tooltip shows it when there is no `issue`). */
  warning: ToolWarning | null;
  severity: PreviewSeverity;
}

/** What the renderer draws: tile indices are decoded with `width`. */
export interface PreviewTiles {
  width: number;
  height: number;
  ok: readonly TileIndex[];
  bad: readonly TileIndex[];
  outline: TileRect | null;
  /** What the building being placed would reach (render `effectArea`, P2-08); P2-09 fills it. */
  area?: TileRect | null;
}

export function describePreview(
  world: { width: number; height: number },
  tool: ToolId,
  phase: ToolPreview['phase'],
  target: ToolTarget & { cmd: Command },
  result: ValidationResult,
): ToolPreview {
  const errors = result.issues.filter((issue) => !BENIGN.has(issue.code));
  const bad = new Set<TileIndex>();
  for (const issue of errors) for (const i of issue.tiles ?? []) bad.add(i);
  // A rejection without tiles of its own (not enough money, not implemented) blocks the whole
  // gesture: what would have changed, or else every tile the gesture covers, turns red.
  if (!result.ok && errors.some((issue) => !issue.tiles?.length)) {
    const gesture = result.affected.length > 0 ? result.affected : gestureTiles(world, target);
    for (const i of gesture) bad.add(i);
  }
  const funds = errors.find((issue) => issue.code === 'insufficient_funds');
  const issue = funds?.code ?? errors[0]?.code ?? (result.ok ? null : (result.issues[0]?.code ?? null));
  const severity: PreviewSeverity = result.ok
    ? errors.length > 0
      ? 'partial'
      : 'ok'
    : errors.length > 0
      ? 'blocked'
      : 'idle';
  return {
    tool,
    phase,
    cmd: target.cmd,
    result,
    okTiles: result.ok ? result.affected : [],
    badTiles: [...bad],
    outline: target.outline,
    issue,
    warning: result.ok ? (target.warning ?? null) : null,
    severity,
  };
}

function gestureTiles(world: { width: number; height: number }, target: ToolTarget): TileIndex[] {
  return target.cells
    ? pathTileIndices(world.width, world.height, target.cells)
    : rectTileIndices(world.width, world.height, target.area);
}
