// ToolController (T04): the active tool, routing of the input's tile events, previews and dispatch.
//
// Pointer events only update the gesture and mark the preview dirty; `session.preview(cmd)` runs at
// most once per frame (before the simulation step) and again when the world or the funds change
// under it. Releasing LMB dispatches the same command the preview validated (D-16).
// The controller is a Svelte-compatible store of `ToolUiState` (`subscribe`) and has no DOM or
// Babylon code: the renderer side comes in through `ToolView` (render-view.ts builds it).

import type { Command, IssueCode, ValidationResult } from '../../core/rules/commands.ts';
import { isZoneDensity, ZONE_DENSITIES, type TileCoord, type TileRect, type ZoneDensity } from '../../core/types.ts';
import type { GameInput, TilePointerEvent } from '../input-events.ts';
import type { GameSession, Unsubscribe } from '../session.ts';
import { tileRect } from './geometry.ts';
import { selectionOutline } from './inspect.ts';
import { openMonthNet } from '../ui-management.ts';
import { describePreview, previewTiles, type PreviewTiles, type ToolPreview } from './preview-model.ts';
import {
  DENSITY_DOWN_CODES,
  DENSITY_UP_CODES,
  ESCAPE_CODE,
  familyDef,
  familyOf,
  isToolFamily,
  TOOL_DEFS,
  TOOL_FAMILIES,
  TOOLS,
  usesZoneDensity,
  type ToolFamily,
} from './registry.ts';
import { DEFAULT_TOOL_OPTIONS, isToolId, type PreviewMemo, type ToolGesture, type ToolId, type ToolOptions } from './types.ts';

export type { PreviewSeverity, PreviewTiles, ToolPreview } from './preview-model.ts';
export {
  familyOf,
  TOOL_DEFS,
  TOOL_FAMILIES,
  TOOL_FAMILY_IDS,
  TOOLS,
  usesZoneDensity,
  type ToolDef,
  type ToolFamily,
  type ToolFamilyDef,
} from './registry.ts';
export {
  DEFAULT_TOOL_OPTIONS,
  isToolId,
  kindOfTool,
  placeToolOf,
  TOOL_IDS,
  type DensityChange,
  type PreviewInfo,
  type PlaceToolId,
  type PreviewMemo,
  type Tool,
  type ToolId,
  type ToolOptions,
  type ToolWarning,
} from './types.ts';

/** How long the reason of a failed action stays next to the cursor. */
export const NOTICE_MS = 1500;

/**
 * While the clock runs, what the tools derived from one moment of the city (a service's allocation, the
 * effect of a placement at an anchor) is kept this long before the next tick replaces it (P2-D55), as the
 * HUD's details are (P2-D34): the city changes every tick, the figures need not follow every one.
 */
export const MEMO_MAX_AGE_MS = 500;

/** Most results one moment keeps (an effect per hovered anchor); past it the memo starts afresh. */
const MEMO_MAX_ENTRIES = 256;

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Why the last released action did nothing; shown for `NOTICE_MS`. */
export interface ToolNotice {
  /** Grows with every notice (a repeated failure restarts the tooltip). */
  id: number;
  issue: IssueCode;
  /** Canvas CSS pixels where LMB was released. */
  at: ScreenPoint;
}

export interface ToolUiState {
  tool: ToolId;
  /** Density the zone tools zone at and the density brush paints (P2-09); kept while other tools are in use. */
  zoneDensity: ZoneDensity;
  /** The tool each family's toolbar button picks: the last one used, at first the family's `first` (P2-09). */
  families: Readonly<Record<ToolFamily, ToolId>>;
  /** An LMB gesture is in progress. */
  dragging: boolean;
  /** Validation of what a click here (hover) or a release now (drag) would do; `null` for inspect. */
  preview: ToolPreview | null;
  /** Pointer in canvas CSS pixels; `null` when it is off the map and not dragging. */
  cursor: ScreenPoint | null;
  notice: ToolNotice | null;
}

/** Svelte store contract: `run` is called right away and on every change. */
export interface ToolStateStore {
  subscribe(run: (state: ToolUiState) => void): Unsubscribe;
}

/** Renderer hooks the controller drives (render-view.ts adapts the Babylon renderer). */
export interface ToolView {
  onBeforeFrame(cb: (dtMs: number) => void): Unsubscribe;
  setGridForced(forced: boolean): void;
  /** Cursor frame over a tile or an area; `null` hides it. */
  setHoverFrame(rect: TileRect | null): void;
  /** Green, amber and red tiles and the footprint outline; `null` clears them. */
  showPreview(tiles: PreviewTiles | null): void;
  /** The zoning view (P2-08: density of every zoned tile, lighter than the density map) while a zone tool is in use. */
  setZoningView?(on: boolean): void;
}

/** Tools that show the zoning view: R, C and I zoning, the density brush and landfill zoning (P2-09). */
export function showsZoningView(id: ToolId): boolean {
  return usesZoneDensity(id) || id === 'landfill';
}

function firstTools(): Record<ToolFamily, ToolId> {
  return Object.fromEntries(TOOL_FAMILIES.map((f) => [f.id, f.first])) as Record<ToolFamily, ToolId>;
}

export type ToolInput = Pick<GameInput, 'on' | 'bindKey'>;

interface Drag {
  start: TileCoord;
  end: TileCoord;
  shift: boolean;
}

export class ToolController implements ToolStateStore {
  readonly #session: GameSession;
  readonly #view: ToolView;
  readonly #listeners = new Set<(state: ToolUiState) => void>();
  readonly #offs: Unsubscribe[] = [];
  #tool: ToolId = 'inspect';
  #options: Readonly<ToolOptions> = DEFAULT_TOOL_OPTIONS;
  #families: Readonly<Record<ToolFamily, ToolId>> = firstTools();
  #ui: ToolUiState = {
    tool: 'inspect',
    zoneDensity: DEFAULT_TOOL_OPTIONS.zoneDensity,
    families: this.#families,
    dragging: false,
    preview: null,
    cursor: null,
    notice: null,
  };
  #hover: TilePointerEvent | null = null;
  #drag: Drag | null = null;
  #cursor: ScreenPoint | null = null;
  #notice: ToolNotice | null = null;
  #noticeTimer: ReturnType<typeof setTimeout> | null = null;
  #noticeSeq = 0;
  #dirty = true;
  #cursorDirty = false;
  #funds = Number.NaN;
  #lastAction: { cmd: Command; result: ValidationResult } | null = null;
  /** What the tools keep for one moment of the city (`PreviewMemo`): the moment's revision, funding and age. */
  readonly #memo = new Map<string, unknown>();
  #memoRevision = -1;
  #memoKey = '';
  #memoAgeMs = 0;

  constructor(session: GameSession, input: ToolInput, view: ToolView) {
    this.#session = session;
    this.#view = view;
    this.#offs.push(
      input.on('tileHover', (e) => {
        this.#hover = e;
        if (!e && !this.#drag) this.#cursor = null;
        this.#dirty = true;
      }),
      input.on('pointerMove', (e) => {
        this.#cursor = { x: e.screenX, y: e.screenY };
        this.#cursorDirty = true;
      }),
      input.on('tileDown', (e) => this.#down(e)),
      input.on('tileDrag', (e) => this.#move(e)),
      input.on('tileUp', (e) => this.#up(e)),
      input.on('rightClick', () => this.backOut()),
      input.on('dragCancel', () => this.cancel()),
      session.onChange((change) => {
        if (change.full) this.#drag = null; // new game or load: the gesture belongs to the old map
        this.#dirty = true;
      }),
      view.onBeforeFrame((dtMs) => this.#frame(dtMs)),
    );
    for (const def of TOOL_DEFS) {
      for (const code of def.codes) this.#offs.push(input.bindKey(code, () => this.select(def.tool.id)));
    }
    for (const family of TOOL_FAMILIES) {
      for (const code of family.codes) this.#offs.push(input.bindKey(code, () => this.selectFamily(family.id)));
    }
    for (const code of DENSITY_DOWN_CODES) this.#offs.push(input.bindKey(code, () => this.stepZoneDensity(-1)));
    for (const code of DENSITY_UP_CODES) this.#offs.push(input.bindKey(code, () => this.stepZoneDensity(1)));
    this.#offs.push(input.bindKey(ESCAPE_CODE, () => this.escape()));
    this.#recompute();
  }

  get tool(): ToolId {
    return this.#tool;
  }

  get state(): ToolUiState {
    return this.#ui;
  }

  get zoneDensity(): ZoneDensity {
    return this.#options.zoneDensity;
  }

  get underground(): boolean {
    return this.#options.underground;
  }

  /**
   * The Underground view came on or went (P4-02: the HUD follows the map on screen): the bulldozer takes pipes out
   * while it is on. The preview is recomputed at once.
   */
  setUnderground(on: boolean): void {
    if (on === this.#options.underground) return;
    this.#options = { ...this.#options, underground: on };
    this.#recompute();
  }

  /** The tool each family's button picks now (the last one used). */
  get families(): Readonly<Record<ToolFamily, ToolId>> {
    return this.#families;
  }

  /** The last command dispatched on release and its result (debugging, tests). */
  get lastAction(): { cmd: Command; result: ValidationResult } | null {
    return this.#lastAction;
  }

  subscribe(run: (state: ToolUiState) => void): Unsubscribe {
    this.#listeners.add(run);
    run(this.#ui);
    return () => this.#listeners.delete(run);
  }

  /** Switches the tool (drops a gesture in progress). Build tools force the grid on. */
  select(id: ToolId): void {
    if (!isToolId(id)) throw new RangeError(`Unknown tool: ${String(id)}`);
    if (id === this.#tool) return;
    const family = familyOf(id);
    if (family && this.#families[family] !== id) this.#families = { ...this.#families, [family]: id };
    this.#tool = id;
    this.#drag = null;
    this.#clearNotice();
    this.#view.setGridForced(TOOLS[id].build);
    this.#view.setZoningView?.(showsZoningView(id));
    this.#recompute();
  }

  /**
   * A family's toolbar button or hotkey (P2-09): selects the family's last tool; while one of its tools
   * is active, the next one in palette order (round).
   */
  selectFamily(family: ToolFamily): void {
    if (!isToolFamily(family)) throw new RangeError(`Unknown tool family: ${String(family)}`);
    const { tools } = familyDef(family);
    const at = tools.indexOf(this.#tool);
    this.select(at < 0 ? this.#families[family] : tools[(at + 1) % tools.length]!);
  }

  /**
   * The density keys (- and =): one step lower or higher, without wrapping, while a tool that uses the
   * zone density is active (the picker is on screen); otherwise they do nothing.
   */
  stepZoneDensity(direction: -1 | 1): void {
    if (!usesZoneDensity(this.#tool)) return;
    const at = ZONE_DENSITIES.indexOf(this.#options.zoneDensity);
    const next = ZONE_DENSITIES[Math.min(ZONE_DENSITIES.length - 1, Math.max(0, at + direction))]!;
    this.setZoneDensity(next);
  }

  /**
   * Density of what the zone tools zone and the density brush paints from now on (the HUD density
   * picker). The tool stays; its preview is recomputed with the new price at once.
   */
  setZoneDensity(density: ZoneDensity): void {
    if (!isZoneDensity(density)) throw new RangeError(`Unknown zone density: ${String(density)}`);
    if (density === this.#options.zoneDensity) return;
    this.#options = { ...this.#options, zoneDensity: density };
    this.#clearNotice();
    this.#recompute();
  }

  /** Drops the drag in progress without applying it; `false` when there was none. */
  cancel(): boolean {
    if (!this.#drag) return false;
    this.#drag = null;
    this.#dirty = true;
    return true;
  }

  /**
   * A right click (RMB released without panning): cancel the drag; otherwise back to inspect. Unlike Esc
   * it keeps the selection: a short right click may just be a pan that did not start.
   */
  backOut(): void {
    if (this.cancel()) return;
    if (this.#tool !== 'inspect') this.select('inspect');
  }

  /** Esc: cancel the drag; otherwise back to inspect; in inspect, clear the selection. */
  escape(): void {
    if (this.cancel()) return;
    if (this.#tool !== 'inspect') this.select('inspect');
    else if (this.#session.selectedTile) {
      this.#session.selectTile(null);
      this.#dirty = true;
    }
  }

  /** Recomputes the preview now instead of on the next frame. */
  flush(): void {
    this.#recompute();
  }

  dispose(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#clearNotice();
    this.#listeners.clear();
    this.#view.setGridForced(false);
    this.#view.setZoningView?.(false);
    this.#view.showPreview(null);
  }

  #down(e: TilePointerEvent): void {
    this.#cursor = { x: e.screenX, y: e.screenY };
    this.#clearNotice();
    this.#dirty = true;
    if (!TOOLS[this.#tool].build) {
      this.#session.selectTile({ x: e.x, y: e.y });
      return;
    }
    this.#drag = { start: { x: e.x, y: e.y }, end: { x: e.x, y: e.y }, shift: e.shift };
  }

  #move(e: TilePointerEvent): void {
    if (!this.#drag) return;
    this.#drag.end = { x: e.x, y: e.y };
    this.#drag.shift = e.shift;
    this.#cursor = { x: e.screenX, y: e.screenY };
    this.#dirty = true;
  }

  #up(e: TilePointerEvent): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    const at = { x: e.screenX, y: e.screenY };
    this.#cursor = at;
    this.#dirty = true;
    const tool = TOOLS[this.#tool];
    const gesture: ToolGesture = { start: drag.start, end: { x: e.x, y: e.y }, shift: e.shift, dragging: true };
    const target = tool.target(this.#session.state, gesture, this.#options);
    if (!target.cmd) return;
    const cmd = target.cmd;
    const result = this.#session.dispatch(cmd);
    this.#lastAction = { cmd, result };
    // The player's own action shows at once, also while the clock runs: the change it brings ends the moment.
    this.#memoAgeMs = MEMO_MAX_AGE_MS;
    if (result.ok) return;
    const { issue } = describePreview(this.#session.state.world, tool.id, 'drag', { ...target, cmd }, result);
    if (issue) this.#showNotice(issue, at);
  }

  #frame(dtMs = 0): void {
    this.#memoAgeMs += dtMs;
    if (this.#session.state.economy.funds !== this.#funds) this.#dirty = true;
    if (this.#dirty) this.#recompute();
    else if (this.#cursorDirty) {
      this.#cursorDirty = false;
      this.#publish(this.#ui.preview);
    }
  }

  #gesture(): ToolGesture | null {
    if (this.#drag) return { ...this.#drag, dragging: true };
    const h = this.#hover;
    return h ? { start: { x: h.x, y: h.y }, end: { x: h.x, y: h.y }, shift: h.shift, dragging: false } : null;
  }

  #recompute(): void {
    this.#dirty = false;
    this.#cursorDirty = false;
    const { state } = this.#session;
    const { width, height } = state.world;
    this.#funds = state.economy.funds;
    const tool = TOOLS[this.#tool];
    const gesture = this.#gesture();
    let frame: TileRect | null = this.#hover ? tileRect(this.#hover) : null;
    let preview: ToolPreview | null = null;
    let tiles: PreviewTiles | null = null;
    if (!tool.build) {
      const outline = selectionOutline(state, this.#session.selectedTile);
      if (outline) tiles = { width, height, ok: [], bad: [], outline };
    } else if (gesture) {
      const target = tool.target(state, gesture, this.#options);
      if (tool.frame === 'none') frame = null;
      else if (tool.frame === 'area' && gesture.dragging) frame = target.area;
      else frame = tileRect(gesture.end);
      if (target.cmd) {
        const phase = gesture.dragging ? 'drag' : 'hover';
        const withCmd = { ...target, cmd: target.cmd };
        const result = this.#session.preview(withCmd.cmd);
        const memo = this.#memoOfMoment();
        const info = tool.inform?.(state, withCmd, result, memo) ?? null;
        preview = describePreview(state.world, tool.id, phase, withCmd, result, info);
        // The month as it would close now, with this month's builds (the city of this moment, memoised).
        preview.monthNet = memo.get('openMonthNet', () => openMonthNet(state));
        tiles = previewTiles(state.world, preview);
      } else if (target.outline) {
        tiles = { width, height, ok: [], bad: [], outline: target.outline };
      }
    }
    this.#view.setHoverFrame(frame);
    this.#view.showPreview(tiles);
    this.#publish(preview);
  }

  /**
   * The memo of this moment of the city: emptied when another city or another funding is in play, when a
   * change has come while paused, or once it is `MEMO_MAX_AGE_MS` old and a change has come while running.
   */
  #memoOfMoment(): PreviewMemo {
    const session = this.#session;
    const f = session.state.economy.funding;
    const key = `${session.cityKey}|${f.police},${f.fire},${f.education},${f.health},${f.parks},${f.waste}`;
    const changed = session.revision !== this.#memoRevision;
    if (key !== this.#memoKey || (changed && (session.speed === 0 || this.#memoAgeMs >= MEMO_MAX_AGE_MS))) {
      this.#memo.clear();
      this.#memoKey = key;
      this.#memoRevision = session.revision;
      this.#memoAgeMs = 0;
    }
    const memo = this.#memo;
    return {
      get<T>(k: string, make: () => T): T {
        if (memo.has(k)) return memo.get(k) as T;
        if (memo.size >= MEMO_MAX_ENTRIES) memo.clear();
        const value = make();
        memo.set(k, value);
        return value;
      },
    };
  }

  #publish(preview: ToolPreview | null): void {
    this.#ui = {
      tool: this.#tool,
      zoneDensity: this.#options.zoneDensity,
      families: this.#families,
      dragging: this.#drag !== null,
      preview,
      cursor: this.#cursor,
      notice: this.#notice,
    };
    for (const listener of this.#listeners) listener(this.#ui);
  }

  #showNotice(issue: IssueCode, at: ScreenPoint): void {
    this.#clearNotice();
    this.#notice = { id: ++this.#noticeSeq, issue, at };
    this.#noticeTimer = setTimeout(() => {
      this.#noticeTimer = null;
      this.#notice = null;
      this.#publish(this.#ui.preview);
    }, NOTICE_MS);
  }

  #clearNotice(): void {
    if (this.#noticeTimer !== null) clearTimeout(this.#noticeTimer);
    this.#noticeTimer = null;
    this.#notice = null;
  }
}
