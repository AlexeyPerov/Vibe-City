// What a tool preview shows for a validation result (D-16: the same `validateCommand` as the
// dispatch): green tiles that will change, red tiles where the action is impossible, a yellow
// footprint outline, and the one reason the tooltip names. Pure: unit-tested without a renderer.

import type { Command, IssueCode, ValidationResult } from '../../core/rules/commands.ts';
import type { TileIndex, TileRect } from '../../core/types.ts';
import { pathTileIndices, rectTileIndices } from './geometry.ts';
import type { PreviewInfo, ToolId, ToolTarget, ToolWarning } from './types.ts';

/**
 * Codes that only explain tiles skipped for free (D-31): never red, never a failure by themselves. A
 * lot already at the chosen density is such a free repeat too (proto-2 §1, P2-09).
 */
const BENIGN: ReadonlySet<IssueCode> = new Set<IssueCode>(['same_zone', 'same_density', 'nothing_to_do']);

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
  /** More yellow outlines: whole footprints of buildings the density brush covers only in part (P2-09). */
  outlines: TileRect[];
  /** What the building being placed would reach (dashed frame), `null` without a radius. */
  reach: TileRect | null;
  /** The reason the tooltip shows; `null` when there is nothing to explain. */
  issue: IssueCode | null;
  /**
   * Every distinct reason for red tiles, `issue` first (P2-09): a drag over a road and part of a 2×2
   * explains both. Empty when `issue` is null or benign.
   */
  reasons: IssueCode[];
  /** Warnings about what the command would build (the tooltip lists them; empty when nothing would change). */
  warnings: ToolWarning[];
  /** Upkeep, capacity and effects for the tooltip (P2-09), from the core; `null` for the older tools. */
  info: PreviewInfo | null;
  severity: PreviewSeverity;
}

/** What the renderer draws: tile indices are decoded with `width`. */
export interface PreviewTiles {
  width: number;
  height: number;
  ok: readonly TileIndex[];
  bad: readonly TileIndex[];
  outline: TileRect | null;
  /** What the building being placed would reach (render `effectArea`, P2-08), filled by the placement tools. */
  area?: TileRect | null;
  /** More footprint outlines (`ToolPreview.outlines`). */
  outlines?: readonly TileRect[];
}

export function describePreview(
  world: { width: number; height: number },
  tool: ToolId,
  phase: ToolPreview['phase'],
  target: ToolTarget & { cmd: Command },
  result: ValidationResult,
  info: PreviewInfo | null = null,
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
  const reasons = errors.length > 0 && issue ? [...new Set([issue, ...errors.map((e) => e.code)])] : [];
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
    outlines: info?.type === 'density' ? info.change.partial : [],
    reach: target.reach ?? null,
    issue,
    reasons,
    // Only for something that would be built: also when just the money is short (the core keeps `affected`).
    warnings: result.affected.length > 0 ? [...(target.warnings ?? [])] : [],
    info,
    severity,
  };
}

/** What the renderer draws for a preview. */
export function previewTiles(world: { width: number; height: number }, preview: ToolPreview): PreviewTiles {
  return {
    width: world.width,
    height: world.height,
    ok: preview.okTiles,
    bad: preview.badTiles,
    outline: preview.outline,
    outlines: preview.outlines,
    area: preview.reach,
  };
}

function gestureTiles(world: { width: number; height: number }, target: ToolTarget): TileIndex[] {
  return target.cells
    ? pathTileIndices(world.width, world.height, target.cells)
    : rectTileIndices(world.width, world.height, target.area);
}
