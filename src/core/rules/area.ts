// Shared parts of the map commands (ARCHITECTURE §4): argument checks, per-code issue lists and the
// "ok when at least one tile changes" result. Commands may come from the debug console as raw JSON.

import type { TileCoord, TileIndex, TileRect } from '../types.ts';
import { clipRect, type World } from '../world/world.ts';
import { rejected, type Issue, type IssueCode, type ValidationResult } from './commands.ts';

/** Issues of one validation: one entry per code, tiles in the order they were found. */
export class IssueList {
  readonly #byCode = new Map<IssueCode, Issue>();

  /** Marks `tile` with `code` (red in the tool preview). */
  tile(code: IssueCode, tile: TileIndex): void {
    const issue = this.#byCode.get(code);
    if (!issue) this.#byCode.set(code, { code, tiles: [tile] });
    else (issue.tiles ??= []).push(tile);
  }

  /** An issue without tiles (e.g. part of the area is off the map). */
  note(code: IssueCode, detail: string): void {
    if (!this.#byCode.has(code)) this.#byCode.set(code, { code, detail });
  }

  toArray(): Issue[] {
    return [...this.#byCode.values()];
  }
}

/**
 * Result of a map command: ok when at least one tile changes. Nothing to change → `ok: false` with
 * the reasons found, or `nothing_to_do` when every tile was skipped silently.
 */
export function mapResult(affected: TileIndex[], cost: number, issues: IssueList): ValidationResult {
  const list = issues.toArray();
  if (affected.length > 0) return { ok: true, cost, affected, issues: list };
  return { ok: false, cost: 0, affected, issues: list.length > 0 ? list : [{ code: 'nothing_to_do' }] };
}

export function isTileCoord(value: unknown): value is TileCoord {
  const v = value as Partial<TileCoord> | null;
  return typeof v === 'object' && v !== null && Number.isInteger(v.x) && Number.isInteger(v.y);
}

function isTileRect(value: unknown): value is TileRect {
  if (!isTileCoord(value)) return false;
  const { w, h } = value as Partial<TileRect>;
  return Number.isInteger(w) && Number.isInteger(h) && (w ?? 0) >= 1 && (h ?? 0) >= 1;
}

export type RectCheck = { ok: true; rect: TileRect } | { ok: false; result: ValidationResult };

/** The in-bounds part of a command's rect; a partly off-map rect is clipped with an `out_of_bounds` note. */
export function checkRect(world: World, value: unknown, issues: IssueList): RectCheck {
  if (!isTileRect(value)) {
    return { ok: false, result: rejected('invalid_value', 'rect needs integer x, y and w, h ≥ 1') };
  }
  const rect = clipRect(world, value);
  if (!rect) return { ok: false, result: rejected('out_of_bounds', 'rect is outside the map') };
  if (rect.w !== value.w || rect.h !== value.h) issues.note('out_of_bounds', 'rect is clipped to the map');
  return { ok: true, rect };
}

/** Bounding rectangle of non-empty `tiles`. */
export function tileBounds(world: World, tiles: readonly TileIndex[]): TileRect {
  let x0 = world.width;
  let y0 = world.height;
  let x1 = -1;
  let y1 = -1;
  for (const i of tiles) {
    const x = i % world.width;
    const y = (i - x) / world.width;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return x1 < 0 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
