// UI bridge (ARCHITECTURE §6, §8): the HUD's single view of the game and its single way to act.
// It builds `UiSnapshot` — at most 10 times a second while the simulation runs, and right away after
// the HUD's commands or a change of a paused world — keeps the log of notifications, and turns HUD
// actions into session calls and commands. DOM-free: main.ts calls `update(now)` every frame.

import { networkGap } from './first-steps.ts';
import type { CityProblem, WasteMassReport } from '../core/contracts.ts';
import type { SimEvent } from '../core/events.ts';
import type { Command, ValidationResult } from '../core/rules/commands.ts';
import { buildingFundingEffect, departmentEffect, type BuildingFundingEffect, type DepartmentEffect } from '../core/sim/departments.ts';
import type { DiagnosticsContext } from '../core/sim/diagnostics.ts';
import { fundingKey } from '../core/sim/funding.ts';
import type { MapView } from '../core/sim/maps.ts';
import { cityProblems } from '../core/sim/problems.ts';
import { createNewGame } from '../core/state.ts';
import type { Department, MapPreset, MapSize, OrdinanceId, TileCoord, ZoneKey } from '../core/types.ts';
import { xy } from '../core/world/world.ts';
import type { SaveMeta } from '../persistence/slots.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import type { GraphicsSettings } from '../render/quality.ts';
import { CityAlerts, type Alert } from './city-alerts.ts';
import type { Speed } from './loop.ts';
import type { ReplaceOptions, SaveManager } from './saves.ts';
import type { GameSession, UndoOutcome, Unsubscribe } from './session.ts';
import type { ToolId, ToolStateStore } from './tools/index.ts';
import { buildUiSnapshot, snapshotDetails, type SnapshotDetails, type SnapshotViews, type UiNotification, type UiSnapshot } from './ui-snapshot.ts';

export type { BuildingFundingEffect, DepartmentEffect } from '../core/sim/departments.ts';
export type { OrdinancePreview } from '../core/sim/ordinances.ts';
export type { BuildingDetails, DesirabilityBreakdown, TileDetails, TileGrowth, UtilityOutput } from './tile-details.ts';
export type * from './ui-management.ts';
export type { UndoOutcome } from './session.ts';
export type { UndoActionView, UndoView } from './undo-view.ts';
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
/**
 * While the simulation runs, the costly parts of the snapshot — open windows, the city summary, the
 * inspector (`SnapshotDetails`, a service allocation each: ~10 ms on 128×128) — are rebuilt at most this
 * often; snapshots in between reuse them. A HUD action, a month close, a load, a paused change, another
 * selection, window, tool, map view or funding level rebuilds them at once (P2-13, DECISIONS P2-D34),
 * like the maps (`MAP_DATA_INTERVAL_MS`) and the facility markers.
 */
export const DETAILS_INTERVAL_MS = 500;
/** Notifications kept for the log. */
export const NOTIFICATION_LOG_SIZE = 50;
/** Seeds offered for new cities: short enough to read out and type. */
export const RANDOM_SEED_MAX = 999_999;

export interface NewCityOptions {
  name: string;
  seed: number;
  size: MapSize;
  /** Local fires (GAME_DESIGN proto-3 §11), kept in the city's options; on when omitted. */
  localFires?: boolean;
  /** Terrain preset (proto-5 §1, P5-01); flat when omitted. */
  preset?: MapPreset;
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
  /** System dialogs holding the clock (`holdClock`), and the speed it had when the first one opened. */
  #holds = 0;
  #heldSpeed: Speed = 0;
  /** Open windows by kind (a count: a window may be mounted twice during a transition). */
  readonly #watching: Record<ManagementWindow, number> = { budget: 0, services: 0, issues: 0 };
  /** The mass report of the last month close (the state does not keep it, P2-D21). */
  #wasteReport: WasteMassReport | null = null;
  /** Alerts about changes of the city at month closes (P2-11); their memory is the session's. */
  readonly #alerts = new CityAlerts();
  /**
   * The city summary as of the last look (the summary button's count): ranked again after a month close,
   * a load or a HUD command; every snapshot while the panel is open. A paused change (a tool's edit)
   * makes it stale: ranked again by `update` at most every `DETAILS_INTERVAL_MS` (P2-13), so an edit's
   * frame does not pay for a service allocation (~5 ms on 128×128) and a drag of edits pays for two a second.
   */
  #problems: CityProblem[] | null = null;
  #problemsStale = false;
  #rankedAt = Number.NEGATIVE_INFINITY;
  /** The costly parts of the last snapshot, what they were built for and when (`DETAILS_INTERVAL_MS`). */
  #details: SnapshotDetails | null = null;
  #detailsKey = '';
  #detailsAt = Number.NEGATIVE_INFINITY;
  /** Time of the last `update`; snapshots published from it may reuse `#details`. */
  #now = 0;
  #throttled = false;
  /** Inside `dispatch`: the paused session's reports wait for its one snapshot. */
  #dispatching = false;

  constructor(session: GameSession, options: UiBridgeOptions = {}) {
    this.#session = session;
    this.#options = options;
    this.#resumeSpeed = session.speed === 0 ? 1 : session.speed;
    this.#alerts.reset(session.state, session.diagnostics());
    this.#offs.push(
      session.onChange((change) => {
        if (change.full) {
          // New city or load: the old log and waste report are about another city; show the new game at once.
          // Its problems as they are are the alerts' silent baseline.
          this.#notifications = [];
          this.#wasteReport = null;
          this.#problems = null;
          this.#alerts.reset(session.state, session.diagnostics());
          this.refresh();
        } else {
          // A paused change (a tool's command, a debug step) changes the city at the same tick.
          if (session.speed === 0) this.#problemsStale = true;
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
    this.#now = nowMs;
    this.#throttled = true;
    try {
      this.refresh();
    } finally {
      this.#throttled = false;
    }
    return true;
  }

  /** Publishes a snapshot now. */
  refresh(): void {
    this.#dirty = false;
    this.#snapshot = this.#build();
    this.#seen = this.#signature();
    // A stale summary waits for a later `update` (see `#problems`).
    if (this.#problemsStale) this.#dirty = true;
    for (const listener of this.#listeners) listener(this.#snapshot);
  }

  /** A command from the HUD; the snapshot follows right away. */
  dispatch(cmd: Command): ValidationResult {
    // A paused session applies the command at once and reports the change and its events: one snapshot
    // after all of them, not one per report (P2-13: each one ranked the city's problems again).
    this.#dispatching = true;
    let result: ValidationResult;
    try {
      result = this.#session.dispatch(cmd);
    } finally {
      this.#dispatching = false;
    }
    this.#problems = null;
    this.refresh();
    return result;
  }

  /**
   * The HUD's Undo (button or Ctrl+Z, P2-D52): the session reverses the latest build action — at once while
   * paused, at the next tick while running — or withdraws one still in the queue. The snapshot follows.
   */
  undo(): UndoOutcome {
    this.#dispatching = true;
    let outcome: UndoOutcome;
    try {
      outcome = this.#session.undo();
    } finally {
      this.#dispatching = false;
    }
    this.#problems = null;
    this.refresh();
    return outcome;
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

  /**
   * A loan of `amount` (P3-03 `takeLoan`): 5 000–200 000 in steps of 5 000, up to 10 loans and 2 000 000
   * owed; free, so it works with negative funds too.
   */
  takeLoan(amount: number): ValidationResult {
    return this.dispatch({ type: 'takeLoan', amount });
  }

  /**
   * One building's own funding (P3-02 `setBuildingFunding`, the building window P3-13): staff and, for schools
   * and health, buses or ambulances, 0–120 % in steps of 5; it holds until the department's slider moves.
   * Free, so it works with negative funds too.
   */
  setBuildingFunding(id: number, funding: { funding?: number; fleetFunding?: number }): ValidationResult {
    return this.dispatch({ type: 'setBuildingFunding', id, ...funding });
  }

  /**
   * What building `id` would cost and give with that funding (the building window's slider being moved):
   * the command's own validation and the functions the systems run, on the current state, untouched.
   */
  buildingFundingPreview(id: number, funding: { funding?: number; fleetFunding?: number }): BuildingFundingEffect | ValidationResult {
    return buildingFundingEffect(this.#session.state, { type: 'setBuildingFunding', id, ...funding });
  }

  /** Enacts an ordinance (P3-04 `enactOrdinance`): its one-off price now, its monthly price from this month's close. */
  enactOrdinance(id: OrdinanceId): ValidationResult {
    return this.dispatch({ type: 'enactOrdinance', id });
  }

  /** Repeals an ordinance (P3-04 `repealOrdinance`): its one-off repeal price now; no monthly price from this close. */
  repealOrdinance(id: OrdinanceId): ValidationResult {
    return this.dispatch({ type: 'repealOrdinance', id });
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

  /**
   * A system dialog that replaces or keeps the city is open (New City, Save / Load, P2-D44): the clock
   * stops until the returned function is called, then runs again at the speed it had — after a cancel and
   * after a new or loaded city alike (a new city has always started at the speed of the one it replaces).
   * A speed set while the dialog was open (the debug API) is left as it is. Management windows (budget,
   * services, city issues) do not hold the clock: the player watches funding changes take effect.
   */
  holdClock(): Unsubscribe {
    if (this.#holds === 0) {
      this.#heldSpeed = this.#session.speed;
      if (this.#heldSpeed !== 0) this.setSpeed(0);
    }
    this.#holds += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#holds -= 1;
      if (this.#holds === 0 && this.#session.speed === 0 && this.#heldSpeed !== 0) this.setSpeed(this.#heldSpeed);
    };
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

  /** First steps' Line and Pipes (P4-07): the camera to where they would connect the zones (`networkGap`). */
  aimNetworkGap(resource: 'power' | 'water'): void {
    const tile = networkGap(this.#session.state, resource);
    if (tile) this.focusTile(tile);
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

  /** The overlay on screen now (the snapshot's `overlay` may be up to one publish behind). */
  get overlay(): OverlayMode {
    return this.#options.overlays?.mode ?? 'none';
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
   * the full world change publishes the snapshot at once. With saves, a current city with unsaved
   * progress is kept as a previous city first (P2-D57): the promise resolves with its slot once the new
   * city is in play, or rejects with `KeepError` and leaves the current one; with nothing to keep the
   * new city is in play before this returns.
   */
  newCity(options: NewCityOptions, replace: ReplaceOptions = {}): Promise<SaveMeta | null> {
    const createdAt = this.#options.now?.() ?? '';
    const state = createNewGame({ ...options, createdAt });
    const { saves } = this.#options;
    if (saves) return saves.newCity(state, replace);
    this.#session.replaceState(state);
    return Promise.resolve(null);
  }

  dispose(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#listeners.clear();
  }

  #build(): UiSnapshot {
    const { state } = this.#session;
    const overlayView = this.#options.overlays?.view ?? 'coverage';
    const key = this.#detailsKeyOf(overlayView);
    const reuse =
      this.#throttled &&
      this.#session.speed !== 0 &&
      this.#details !== null &&
      this.#problems !== null &&
      key === this.#detailsKey &&
      this.#now - this.#detailsAt < DETAILS_INTERVAL_MS;
    const views: SnapshotViews = {
      budget: this.#watching.budget > 0,
      services: this.#watching.services > 0,
      issues: this.#watching.issues > 0,
      wasteReport: this.#wasteReport,
      overlayView,
    };
    if (!reuse || this.#details === null) {
      const diagnostics = (): DiagnosticsContext => this.#session.diagnostics();
      const due = this.#problemsStale && this.#throttled && this.#now - this.#rankedAt >= DETAILS_INTERVAL_MS;
      if (this.#watching.issues > 0 || this.#problems === null || due) {
        this.#problems = cityProblems(state, diagnostics());
        this.#problemsStale = false;
        this.#rankedAt = this.#now;
      }
      this.#details = snapshotDetails(this.#session, { ...views, problems: this.#problems, diagnostics });
      this.#detailsKey = key;
      this.#detailsAt = this.#now;
    }
    return buildUiSnapshot(this.#session, this.#tool, this.#notifications, this.#options.overlays?.mode ?? 'none', views, this.#details);
  }

  /** What the details were built for, besides the moment: selection, windows, tool, map view, money settings. */
  #detailsKeyOf(overlayView: MapView): string {
    const { selectedTile, state } = this.#session;
    const w = this.#watching;
    const sel = selectedTile ? `${selectedTile.x},${selectedTile.y}` : '-';
    const t = state.economy.taxRates;
    const e = state.economy;
    return `${sel}|${w.budget},${w.services},${w.issues}|${this.#tool}|${overlayView}|${fundingKey(state)}|${Object.values(t).join(',')}|${e.loans.map((l) => l.outstanding).join(',')}|${e.ordinances.join(',')}`;
  }

  /** A cheap fingerprint of what the HUD shows and can change without a world change or an event. */
  #signature(): string {
    const { state, speed, selectedTile, pendingCommands } = this.#session;
    const { economy, meta, tick } = state;
    const t = economy.taxRates;
    const sel = selectedTile ? `${selectedTile.x},${selectedTile.y}` : '-';
    const money = `${economy.funds}|${Object.values(t).join(',')}|${fundingKey(state)}|${economy.loans.map((l) => l.outstanding).join(',')}|${economy.ordinances.join(',')}`;
    return `${tick}|${speed}|${money}|${meta.name}|${sel}|${pendingCommands.length}`;
  }

  /** A paused world changes only through commands: show them now. Running, the 10 Hz throttle applies. */
  #changed(): void {
    if (this.#session.speed !== 0) this.#dirty = true;
    else if (!this.#dispatching) this.refresh();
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
      // The core repeats `fire_hotspot` on its cooldown while a hotspot lasts; the session announces a hotspot
      // when it appears (`hotspot_appeared`, city-alerts.ts, P3-14): one cause, one toast.
      if (e.key === 'fire_hotspot') continue;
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
      alerts.push(...this.#alerts.monthClosed(state, this.#session.diagnostics()));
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
