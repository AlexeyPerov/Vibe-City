// UiSnapshot (ARCHITECTURE §6, §8): everything the HUD shows, as plain data copied out of the
// session. Built by the UI bridge (≤ 10 Hz) and by `__city.getSnapshot()` (fresh, T13).

import type { CityProblem, ProblemSeverity, WasteMassReport } from '../core/contracts.ts';
import type { NotificationSeverity } from '../core/events.ts';
import { diagnosticsContext, shortageView, type DiagnosticsContext, type ShortageView } from '../core/sim/diagnostics.ts';
import type { MapView } from '../core/sim/maps.ts';
import { cityProblems } from '../core/sim/problems.ts';
import { dateOf, formatDate, type GameDate } from '../core/sim/clock.ts';
import { computeStats, explainDemand, monthNet, type DemandWhy } from '../core/sim/economy.ts';
import type { NotificationKey } from '../core/sim/notifications.ts';
import type { CityStats, FundingLevels, MonthReport, PerZone } from '../core/state.ts';
import type { PerType, TileCoord } from '../core/types.ts';
import { percentOf, zoneTaxRate } from '../core/sim/taxes.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import type { AlertKey } from './city-alerts.ts';
import { firstStepsProgress, type FirstStepsProgress } from './first-steps.ts';
import type { Speed } from './loop.ts';
import type { GameSession } from './session.ts';
import { describeTile, type TileDetails } from './tile-details.ts';
import type { ToolId } from './tools/index.ts';
import { undoView, type UndoView } from './undo-view.ts';
import { budgetView, servicesView, type BudgetView, type ServicesView } from './ui-management.ts';

/** A notification of the simulation (core) or an alert of the session about a change of the city (P2-11). */
export type UiNotificationKey = NotificationKey | AlertKey;

export interface UiNotification {
  /** Grows with every notification of the session (toasts track what they have shown). */
  id: number;
  key: UiNotificationKey;
  severity: NotificationSeverity;
  params: Record<string, string | number>;
  /** Tile to focus the camera on. */
  tile: TileCoord | null;
  /** Game tick when it arrived. */
  tick: number;
}

/** What the city summary's button shows without the panel open: how many problems, the worst first. */
export interface IssueSummary {
  /** Problems other than `info` ones. */
  count: number;
  worst: ProblemSeverity | null;
}

export interface ResourceBalance {
  supply: number;
  demand: number;
}

export interface UiSnapshot {
  /** Which city of the session is in play (`GameSession.cityKey`): changes with every new city or load. */
  cityKey: number;
  name: string;
  seed: number;
  mapSize: number;
  tick: number;
  date: GameDate;
  /** Developer-facing date (`Mar 5, 2001`); the HUD formats `date` through i18n. */
  dateLabel: string;
  speed: Speed;
  funds: number;
  /**
   * Operating result of the last closed month — taxes − operating expenses (interest included; loan
   * draws, principal and one-off spending not) — `null` before the first one.
   */
  monthNet: number | null;
  /** Full change of funds in the last closed month (its cash flow); `null` before one. */
  fundsChange: number | null;
  /** Live figures from the buildings standing now (`stats` is the monthly record the economy uses). */
  population: number;
  /** Jobs of active C and I buildings (live). */
  jobs: number;
  jobsC: number;
  jobsI: number;
  workforce: number;
  employed: number;
  /** 0..1, live. */
  unemployment: number;
  jobFill: number;
  /** City stats as of the last monthly update (economy) and the last utilities recompute. */
  stats: CityStats;
  /** −100..100: set at the last month close (the HUD's bars). */
  demand: PerZone<number>;
  /**
   * Why each zone's demand is what it is (the demand panel, UX review Medium 5): the target the next
   * close would compute from the city now, split into the terms of the formula, and the main driver.
   * Built with the live stats every snapshot (~10–40 µs on top of them on 64–128 maps).
   */
  demandWhy: DemandWhy;
  /**
   * The rate each zone's slider shows, whole percent (income follows them): the slider sets every developer type of its
   * zone (the bridge of P5-D17 until P5-06's twelve rates). What demand reads — the set rate or a higher one
   * remembered for 90 days (P3-03) — is `demandWhy.zones[z].demandRate` and `memoryUntil`.
   */
  taxRates: PerZone<number>;
  /** Smoothed demand of the twelve developer types, ±1 000 (P5-03). */
  typeDemand: PerType<number>;
  /** Budget of the last closed month, `null` before the first one. */
  lastMonth: MonthReport | null;
  /** Up to `finance.historyMonths` (120) closed months, oldest first. */
  history: MonthReport[];
  /** Department funding, percent (P2-03). */
  funding: FundingLevels;
  /** The budget window's data (P2-10) while it is open; `null` otherwise. */
  budget: BudgetView | null;
  /** The services window's data (P2-10) while it is open; `null` otherwise. */
  services: ServicesView | null;
  deficitStreak: number;
  power: ResourceBalance;
  water: ResourceBalance;
  pendingCommands: number;
  /** Active tool; `null` without the renderer. */
  tool: ToolId | null;
  /** Data overlay on the map (T15); `none` without the renderer. */
  overlay: OverlayMode;
  /** View of the service maps (P2-11): actual coverage or the indicator; `coverage` without the renderer. */
  overlayView: MapView;
  /** The city summary (P2-11) while its panel is open: problems ranked, city-wide first; `null` otherwise. */
  issues: CityProblem[] | null;
  /** Count and worst severity of the summary's problems (as of the bridge's last look). */
  issueSummary: IssueSummary;
  /** Share of the service shortage penalties now: population ramp × v1 transition (P2-11). */
  shortage: ShortageView;
  /** Tile picked with the inspect tool. */
  selectedTile: TileCoord | null;
  /** What the info panel shows about `selectedTile`. */
  selected: TileDetails | null;
  /** The latest notifications (up to `NOTIFICATION_LOG_SIZE`), oldest first. */
  notifications: UiNotification[];
  /** The first steps done now (the HUD's checklist for a new city, P2-D49). */
  firstSteps: FirstStepsProgress;
  /** What the Undo button would reverse now and whether it can (P2-D52); `null` with nothing to undo. */
  undo: UndoView | null;
}

/** Deep copy of plain JSON data: the snapshot never hands out live state objects. */
function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Which window data to build (P2-10): only what an open window shows. */
export interface SnapshotViews {
  budget?: boolean;
  services?: boolean;
  /** The city summary panel is open (P2-11): the snapshot carries the ranked problems. */
  issues?: boolean;
  /**
   * Problems the bridge already ranked for this moment (its cache for the summary button, fresh while the
   * panel is open); ranked here when absent.
   */
  problems?: CityProblem[] | null;
  /** The last month's waste mass report the bridge saw (not kept in the state). */
  wasteReport?: WasteMassReport | null;
  overlayView?: MapView;
  /**
   * The service allocation and risks of this moment when the caller shares one (made on first use):
   * the inspector, the summary and the services window then allocate once together (P2-13).
   */
  diagnostics?: () => DiagnosticsContext;
}

/**
 * The parts of a snapshot that need the service allocation or the budget forecast — the open windows,
 * the summary and the inspector — and so cost the most on a big city (~10 ms each on 128×128 before
 * P2-13). The bridge may hand the same details to several snapshots in a row (`DETAILS_INTERVAL_MS`).
 */
export interface SnapshotDetails {
  budget: BudgetView | null;
  services: ServicesView | null;
  issues: CityProblem[] | null;
  issueSummary: IssueSummary;
  selected: TileDetails | null;
}

/** The costly parts of a snapshot of the session now; one allocation serves all of them. */
export function snapshotDetails(session: GameSession, views: SnapshotViews = {}): SnapshotDetails {
  const { state } = session;
  const selectedTile = session.selectedTile;
  let ctx: DiagnosticsContext | null = null;
  const diagnostics = (): DiagnosticsContext => (ctx ??= views.diagnostics?.() ?? diagnosticsContext(state));
  const problems = views.problems ?? cityProblems(state, diagnostics());
  return {
    budget: views.budget ? budgetView(state) : null,
    services: views.services ? servicesView(state, views.wasteReport ?? null, diagnostics().services) : null,
    issues: views.issues ? copyJson(problems) : null,
    issueSummary: issueSummary(problems),
    selected: selectedTile
      ? describeTile(state, selectedTile.x, selectedTile.y, { diagnostics, wasteReport: views.wasteReport ?? null })
      : null,
  };
}

/** Count and worst severity of a problem list (info notes do not count). */
export function issueSummary(problems: readonly CityProblem[]): IssueSummary {
  let count = 0;
  let worst: ProblemSeverity | null = null;
  for (const p of problems) {
    if (p.severity === 'info') continue;
    count += 1;
    if (worst !== 'critical') worst = p.severity;
  }
  return { count, worst };
}

/**
 * A snapshot of the session (also what `__city.getSnapshot()` returns, with both windows). `details`:
 * the costly parts when the caller already has them for this moment (the bridge's reuse), else built now.
 */
export function buildUiSnapshot(
  session: GameSession,
  tool: ToolId | null = null,
  notifications: readonly UiNotification[] = [],
  overlay: OverlayMode = 'none',
  views: SnapshotViews = {},
  details: SnapshotDetails = snapshotDetails(session, views),
): UiSnapshot {
  const { state } = session;
  const { economy, stats } = state;
  const live = computeStats(state);
  const selectedTile = session.selectedTile;
  return {
    cityKey: session.cityKey,
    name: state.meta.name,
    seed: state.meta.seed,
    mapSize: state.world.width,
    tick: state.tick,
    date: dateOf(state.tick),
    dateLabel: formatDate(state.tick),
    speed: session.speed,
    funds: economy.funds,
    monthNet: economy.lastMonth ? monthNet(economy.lastMonth) : null,
    fundsChange: economy.lastMonth?.cashflow ? economy.lastMonth.cashflow.closingFunds - economy.lastMonth.cashflow.openingFunds : null,
    population: live.population,
    jobs: live.jobsC + live.jobsI,
    jobsC: live.jobsC,
    jobsI: live.jobsI,
    workforce: live.workforce,
    employed: live.employed,
    unemployment: live.unemployment,
    jobFill: live.jobFill,
    stats: copyJson(stats),
    demand: { ...economy.demand },
    demandWhy: explainDemand(state, live),
    taxRates: { R: percentOf(zoneTaxRate(economy.taxRates, 'R')), C: percentOf(zoneTaxRate(economy.taxRates, 'C')), I: percentOf(zoneTaxRate(economy.taxRates, 'I')) },
    typeDemand: { ...economy.typeDemand },
    lastMonth: economy.lastMonth ? copyJson(economy.lastMonth) : null,
    history: copyJson(economy.history),
    funding: { ...economy.funding },
    budget: details.budget,
    services: details.services,
    deficitStreak: economy.deficitStreak,
    power: { supply: stats.powerSupply, demand: stats.powerDemand },
    water: { supply: stats.waterSupply, demand: stats.waterDemand },
    pendingCommands: session.pendingCommands.length,
    tool,
    overlay,
    overlayView: views.overlayView ?? 'coverage',
    issues: details.issues,
    issueSummary: details.issueSummary,
    shortage: shortageView(state),
    selectedTile: selectedTile ? { ...selectedTile } : null,
    selected: details.selected,
    notifications: notifications.map((n) => ({ ...n, params: { ...n.params }, tile: n.tile && { ...n.tile } })),
    firstSteps: firstStepsProgress(state, session.speed),
    undo: undoView(session),
  };
}
