// UI bridge (ARCHITECTURE §6, §8): the HUD's single view of the game and its single way to act.
// It builds `UiSnapshot` — at most 10 times a second while the simulation runs, and right away after
// the HUD's commands or a change of a paused world — keeps the log of notifications, and turns HUD
// actions into session calls and commands. DOM-free: main.ts calls `update(now)` every frame.

import type { CityProblem, WasteMassReport } from '../core/contracts.ts';
import type { SimEvent } from '../core/events.ts';
import type { Command, ValidationResult } from '../core/rules/commands.ts';
import { departmentEffect, type DepartmentEffect } from '../core/sim/departments.ts';
import { diagnosticsContext } from '../core/sim/diagnostics.ts';
import type { MapView } from '../core/sim/maps.ts';
import { cityProblems } from '../core/sim/problems.ts';
import { createNewGame } from '../core/state.ts';
import type { Department, MapSize, TileCoord, ZoneKey } from '../core/types.ts';
import { xy } from '../core/world/world.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import type { GraphicsSettings } from '../render/quality.ts';
import { CityAlerts, type Alert } from './city-alerts.ts';
import type { Speed } from './loop.ts';
import type { SaveManager } from './saves.ts';
import type { GameSession, Unsubscribe } from './session.ts';
import type { ToolId, ToolStateStore } from './tools/index.ts';
import { buildUiSnapshot, type UiNotification, type UiSnapshot } from './ui-snapshot.ts';

export type { DepartmentEffect } from '../core/sim/departments.ts';
export type { BuildingDetails, DesirabilityBreakdown, TileDetails, TileGrowth, UtilityOutput } from './tile-details.ts';
export type * from './ui-management.ts';
export {
  buildUiSnapshot,
  type IssueSummary,
  type ResourceBalance,
  type UiNotification,
  type UiNotificationKey,
  type UiSnapshot,
} from './ui-snapshot.ts';

/** Windows and panels whose data the snapshot carries only while they are open (P2-10, P2-11). */
export type ManagementWindow = 'budget' | 'services' | 'issues';

/** Minimum time between snapshots driven by the simulation (10 Hz). */
export const SNAPSHOT_INTERVAL_MS = 100;
/** Notifications kept for the log. */
export const NOTIFICATION_LOG_SIZE = 50;
/** Seeds offered for new cities: short enough to read out and type. */
export const RANDOM_SEED_MAX = 999_999;

export interface NewCityOptions {
  name: string;
  seed: number;
  size: MapSize;
  /** Local fires (GAME_DESIGN proto-2 §3.4), kept in the city's options; on when omitted. */
  localFires?: boolean;
}

/** A random seed for a new city (the core stays deterministic: the seed is chosen outside it). */
export function randomSeed(random: () => number = Math.random): number {
  return 1 + Math.floor(random() * RANDOM_SEED_MAX);
}

/**
 * The data overlays of the map (the renderer's `OverlayLayer`, T15): the mode and the view of the service
 * maps (P2-11) with a store contract (`run` follows both).
 */
export interface OverlayControl {
  readonly mode: OverlayMode;
  readonly view: MapView;
  setMode(mode: OverlayMode): void;
  setView(view: MapView): void;
  subscribe(run: (mode: OverlayMode) => void): Unsubscribe;
}

/** Graphics settings of this browser (the renderer's `GraphicsControl`, T18) with a store contract. */
export interface GraphicsSettingsControl {
  readonly settings: GraphicsSettings;
  set(patch: Partial<GraphicsSettings>): void;
  subscribe(run: (settings: GraphicsSettings) => void): Unsubscribe;
}

export interface UiBridgeOptions {
  /** The tool controller (absent without the renderer); `flush` redraws its selection outline at once. */
  tools?: (ToolStateStore & { flush?(): void }) | null;
  /** Centres the camera on a tile (notification clicks); absent without the renderer. */
  focusTile?: (tile: TileCoord) => void;
  /** Creation time of new cities (ISO); outside the core because the core has no clock. */
  now?: () => string;
  /** Saves, loads, export and import (T14): the Save / Load dialog uses it. */
  saves?: SaveManager | null;
  /** Data overlays (T15); absent without the renderer. */
  overlays?: OverlayControl | null;
  /** Graphics quality and tilt-shift (T18); absent without the renderer. */
  graphics?: GraphicsSettingsControl | null;
  intervalMs?: number;
}

export class UiBridge {
  readonly #session: GameSession;
  readonly #options: UiBridgeOptions;
  readonly #listeners = new Set<(snapshot: UiSnapshot) => void>();
  readonly #offs: Unsubscribe[] = [];
  #snapshot: UiSnapshot;
  #notifications: UiNotification[] = [];
  #nextId = 1;
  #tool: ToolId | null = null;
  #dirty = false;
  #lastUpdate = Number.NEGATIVE_INFINITY;
  #seen = '';
  #resumeSpeed: Speed;
  /** Open windows by kind (a count: a window may be mounted twice during a transition). */
  readonly #watching: Record<ManagementWindow, number> = { budget: 0, services: 0, issues: 0 };
  /** The mass report of the last month close (the state does not keep it, P2-D21). */
  #wasteReport: WasteMassReport | null = null;
  /** Alerts about changes of the city at month closes (P2-11); their memory is the session's. */
  readonly #alerts = new CityAlerts();
  /**
   * The city summary as of the last look (the summary button's count): ranked again after a month close,
   * a load, a HUD command or a paused change; every snapshot while the panel is open.
   */
  #problems: CityProblem[] | null = null;

  constructor(session: GameSession, options: UiBridgeOptions = {}) {
    this.#session = session;
    this.#options = options;
    this.#resumeSpeed = session.speed === 0 ? 1 : session.speed;
    this.#alerts.reset(session.state, diagnosticsContext(session.state));
    this.#offs.push(
      session.onChange((change) => {
        if (change.full) {
          // New city or load: the old log and waste report are about another city; show the new game at once.
          // Its problems as they are are the alerts' silent baseline.
          this.#notifications = [];
          this.#wasteReport = null;
          this.#problems = null;
          this.#alerts.reset(session.state, diagnosticsContext(session.state));
          this.refresh();
        } else {
          if (session.speed === 0) this.#problems = null;
          this.#changed();
        }
      }),
      session.onEvents((events) => {
        this.#collect(events);
        this.#changed();
      }),
    );
    if (options.tools) {
      this.#offs.push(
        options.tools.subscribe((ui) => {
          if (ui.tool === this.#tool) return;
          const first = this.#tool === null;
          this.#tool = ui.tool;
          // The selection belongs to the inspect tool: a build tool drops it (the outline is gone too).
          if (ui.tool !== 'inspect') session.selectTile(null);
          if (!first) this.refresh();
        }),
      );
    }
    if (options.overlays) {
      let first = true;
      // A mode change (HUD button or the O key) shows at once; the first call is the subscription itself.
      this.#offs.push(
        options.overlays.subscribe(() => {
          if (first) first = false;
          else this.refresh();
        }),
      );
    }
    this.#snapshot = this.#build();
    this.#seen = this.#signature();
  }

  get snapshot(): UiSnapshot {
    return this.#snapshot;
  }

  /** Save / Load (T14); `null` when the page has no storage wired. */
  get saves(): SaveManager | null {
    return this.#options.saves ?? null;
  }

  /** The notification log (oldest first). */
  get notifications(): readonly UiNotification[] {
    return this.#notifications;
  }

  /** The waste mass report of the last month close in this session; `null` until one (or after a load). */
  get lastWasteReport(): WasteMassReport | null {
    return this.#wasteReport;
  }

  /**
   * A window that shows management data (P2-10) is open: from now on every snapshot carries its part,
   * starting with one published right away. Call the returned function when the window closes.
   */
  watch(kind: ManagementWindow): Unsubscribe {
    this.#watching[kind] += 1;
    this.refresh();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.#watching[kind] -= 1;
    };
  }

  /** Svelte store contract: `run` is called right away and with every new snapshot. */
  subscribe(run: (snapshot: UiSnapshot) => void): Unsubscribe {
    this.#listeners.add(run);
    run(this.#snapshot);
    return () => this.#listeners.delete(run);
  }

  /**
   * Called every frame: publishes a new snapshot when something changed and the last one is at least
   * `intervalMs` old. Returns whether it published.
   */
  update(nowMs: number): boolean {
    if (this.#session.speed !== 0) this.#resumeSpeed = this.#session.speed;
    if (nowMs - this.#lastUpdate < (this.#options.intervalMs ?? SNAPSHOT_INTERVAL_MS)) return false;
    if (!this.#dirty && this.#signature() === this.#seen) return false;
    this.#lastUpdate = nowMs;
    this.refresh();
    return true;
  }

  /** Publishes a snapshot now. */
  refresh(): void {
    this.#dirty = false;
    this.#snapshot = this.#build();
    this.#seen = this.#signature();
    for (const listener of this.#listeners) listener(this.#snapshot);
  }

  /** A command from the HUD; the snapshot follows right away. */
  dispatch(cmd: Command): ValidationResult {
    const result = this.#session.dispatch(cmd);
    this.#problems = null;
    this.refresh();
    return result;
  }

  setTaxRate(zone: ZoneKey, rate: number): ValidationResult {
    return this.dispatch({ type: 'setTaxRate', zone, rate });
  }

  setCityName(name: string): ValidationResult {
    return this.dispatch({ type: 'setCityName', name });
  }

  /** Department funding (P2-03 `setFunding`): free, so it works with negative funds too. */
  setFunding(department: Department, level: number): ValidationResult {
    return this.dispatch({ type: 'setFunding', department, level });
  }

  /** The one loan (P2-03 `takeLoan`); rejected with `loan_outstanding` while one is repaid. */
  takeLoan(): ValidationResult {
    return this.dispatch({ type: 'takeLoan' });
  }

  /**
   * What `department` would cost and do at `level` (a funding slider being moved): the same functions
   * the city uses after `setFunding`, on the current state, which stays untouched.
   */
  fundingPreview(department: Department, level: number): DepartmentEffect {
    return departmentEffect(this.#session.state, department, level);
  }

  setSpeed(speed: Speed): void {
    if (speed !== 0) this.#resumeSpeed = speed;
    this.#session.setSpeed(speed);
    this.refresh();
  }

  /** Pause, or resume at the last running speed. */
  togglePause(): void {
    this.setSpeed(this.#session.speed === 0 ? this.#resumeSpeed : 0);
  }

  /** Graphics settings (T18); `null` without the renderer. Not part of the snapshot: a client setting. */
  get graphics(): GraphicsSettingsControl | null {
    return this.#options.graphics ?? null;
  }

  /** The info panel's close button: the selection outline goes too. */
  clearSelection(): void {
    this.#session.selectTile(null);
    this.#options.tools?.flush?.();
    this.refresh();
  }

  focusTile(tile: TileCoord): void {
    this.#options.focusTile?.(tile);
  }

  /**
   * The city summary's "show": the camera goes to the tile and the inspector opens on it. The HUD selects
   * the inspect tool first (a build tool drops the selection).
   */
  inspectTile(tile: TileCoord): void {
    this.#options.focusTile?.(tile);
    this.#session.selectTile(tile);
    this.#options.tools?.flush?.();
    this.refresh();
  }

  /** Shows a data overlay (`none` hides it); the snapshot follows through the subscription. */
  setOverlay(mode: OverlayMode): void {
    this.#options.overlays?.setMode(mode);
  }

  /** The service maps' view: actual coverage or the indicator (P2-11); the snapshot follows. */
  setOverlayView(view: MapView): void {
    this.#options.overlays?.setView(view);
  }

  /**
   * Replaces the game with a new city (ARCHITECTURE §6: the renderer rebuilds everything). Like a load,
   * the full world change publishes the snapshot at once.
   */
  newCity(options: NewCityOptions): void {
    const createdAt = this.#options.now?.() ?? '';
    this.#session.replaceState(createNewGame({ ...options, createdAt }));
  }

  dispose(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  #build(): UiSnapshot {
    const { state } = this.#session;
    if (this.#watching.issues > 0 || this.#problems === null) this.#problems = cityProblems(state, diagnosticsContext(state));
    return buildUiSnapshot(this.#session, this.#tool, this.#notifications, this.#options.overlays?.mode ?? 'none', {
      budget: this.#watching.budget > 0,
      services: this.#watching.services > 0,
      issues: this.#watching.issues > 0,
      problems: this.#problems,
      wasteReport: this.#wasteReport,
      overlayView: this.#options.overlays?.view ?? 'coverage',
    });
  }

  /** A cheap fingerprint of what the HUD shows and can change without a world change or an event. */
  #signature(): string {
    const { state, speed, selectedTile, pendingCommands } = this.#session;
    const { economy, meta, tick } = state;
    const t = economy.taxRates;
    const f = economy.funding;
    const sel = selectedTile ? `${selectedTile.x},${selectedTile.y}` : '-';
    const money = `${economy.funds}|${t.R},${t.C},${t.I}|${f.police},${f.fire},${f.education},${f.health},${f.parks},${f.waste}|${economy.loan?.outstanding ?? '-'}`;
    return `${tick}|${speed}|${money}|${meta.name}|${sel}|${pendingCommands.length}`;
  }

  /** A paused world changes only through commands: show them now. Running, the 10 Hz throttle applies. */
  #changed(): void {
    if (this.#session.speed === 0) this.refresh();
    else this.#dirty = true;
  }

  #collect(events: readonly SimEvent[]): void {
    const { state } = this.#session;
    const { world, tick } = state;
    const alerts: Alert[] = [];
    let monthClosed = false;
    for (const e of events) {
      if (e.kind === 'wasteReport') this.#wasteReport = { ...e.report };
      else if (e.kind === 'monthStarted') monthClosed = true;
      else if (e.kind === 'localFire') alerts.push(this.#alerts.fire(state, e.fire));
      if (e.kind !== 'notification') continue;
      this.#notifications.push({
        id: this.#nextId++,
        key: e.key,
        severity: e.severity,
        params: { ...e.params },
        tile: e.tile === undefined ? null : xy(world, e.tile),
        tick,
      });
    }
    if (monthClosed) {
      // Several months in one batch (`step`): the alerts compare the city at its end with the last look.
      this.#problems = null;
      alerts.push(...this.#alerts.monthClosed(state, diagnosticsContext(state)));
    }
    for (const a of alerts) {
      this.#notifications.push({
        id: this.#nextId++,
        key: a.key,
        severity: a.severity,
        params: { ...a.params },
        tile: a.tile === null ? null : xy(world, a.tile),
        tick,
      });
    }
    const extra = this.#notifications.length - NOTIFICATION_LOG_SIZE;
    if (extra > 0) this.#notifications.splice(0, extra);
  }
}
