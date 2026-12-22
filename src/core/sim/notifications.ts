// Notifications (GAME_DESIGN §11, proto-3 §16): keys, severities, cooldowns, the monthly economy checks and
// the news of the month close (step 9, ARCHITECTURE proto-3 §5, P3-11): strikes, hotspots, loans repaid.
// Every system emits through `emitNotification`, which enforces once-only milestones (`state.flags`)
// and cooldowns (`state.cooldowns`); UI texts live in src/ui/i18n/en.ts, keyed by `key`.

import { BALANCE } from '../config/balance.ts';
import type { LoanState } from '../contracts.ts';
import type { NotificationSeverity } from '../events.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isRciZone, ZONE_KEYS, type TileIndex, type ZoneKey } from '../types.ts';
import type { World } from '../world/world.ts';
import { monthIndexOf } from './clock.ts';
import type { Hotspot } from './fires.ts';
import type { StrikeChange } from './strikes.ts';
import { demandTaxRates, percentOf, zoneTypes } from './taxes.ts';
import type { MonthClose, SimSystem } from './tick.ts';

export interface NotificationDef {
  severity: NotificationSeverity;
  /** Fires once per game (per scope), e.g. milestones; otherwise at most once per cooldown. */
  once?: true;
  /**
   * News of a one-off change (a strike started or ended, a loan repaid): fires every time it happens, with no
   * cooldown and no slot in `state.cooldowns` — the change itself cannot repeat month after month.
   */
  event?: true;
}

/**
 * Every notification of the game. Params by key (all optional for the UI to show):
 * - `milestone_population` { population } — scope: the milestone;
 * - `first_building` { zone } — scope: zone (T08);
 * - `funds_low`, `funds_negative` { funds };
 * - `deficit_streak` { months };
 * - `power_needed`, `water_needed` { count } (T08);
 * - `power_shortage` { supply, demand } — power short without any working plant (T06, P3-10);
 * - `rolling_blackout` { supply, demand, buildings, cut } — power short with a working plant: the month's dark part
 *   of the city, its buildings and what they would draw (P3-10, BALANCE §14 P);
 * - `water_shortage` { supply, demand } (T06): the farthest go dry;
 * - `no_access` { count } + tile;
 * - `high_unemployment` { percent }; `worker_shortage` { percent };
 * - `high_taxes` { zones: 'R, I', rate };
 * - `buildings_abandoned` { count } (T08);
 * - `strike_started` { service, months } — event: a department went on strike at this close (P3-02, P3-11);
 * - `strike_ended` { service, reason: recovered | expired | no_buildings } — event;
 * - `fire_hotspot` { hotspots, tiles, chance } + tile — the city has hotspots (P3-06, P3-11): how many, the hot
 *   tiles and the monthly fire chance (percent) of the largest, its centre as the tile; on the cooldown;
 * - `loan_repaid` { count, amount } — event: this close paid off `count` loans of `amount` together (P3-03, P3-11);
 * - `plant_exploded` { kind } + tile — event: a power plant (or the waste-to-energy plant) reached the end of its life
 *   and exploded into a ruin (P4-03, AP-30);
 * - `utility_worn_out` { kind } + tile — event: the wind turbine or a water building reached the end of its life and
 *   stopped (P4-03);
 * - `utility_aging` { kind, condition } + tile — event: its condition fell to `condition` % (25, 10: `wear.warnConditions`);
 * - `power_line_spark` { sparks, outcome, funding } + tile — event: power lines sparked at this close (power funding
 *   below 50 %, P4-05); `outcome` of the fire a spark lit (`none`, `extinguished`, `damaged`), the tile its building's;
 * - `pipe_burst` { tiles, wrecked, funding } + tile — event: pipes burst (water funding below 50 %) and their sinkholes
 *   wrecked `wrecked` buildings;
 * - `pipes_repaired` { tiles } — event: water funding above 90 % repaired every broken pipe.
 */
export const NOTIFICATIONS = {
  milestone_population: { severity: 'info', once: true },
  first_building: { severity: 'info', once: true },
  funds_low: { severity: 'warning' },
  funds_negative: { severity: 'critical' },
  deficit_streak: { severity: 'warning' },
  power_needed: { severity: 'hint' },
  water_needed: { severity: 'hint' },
  power_shortage: { severity: 'warning' },
  rolling_blackout: { severity: 'warning' },
  water_shortage: { severity: 'warning' },
  no_access: { severity: 'hint' },
  high_unemployment: { severity: 'warning' },
  worker_shortage: { severity: 'warning' },
  high_taxes: { severity: 'warning' },
  buildings_abandoned: { severity: 'warning' },
  strike_started: { severity: 'warning', event: true },
  strike_ended: { severity: 'info', event: true },
  fire_hotspot: { severity: 'warning' },
  loan_repaid: { severity: 'info', event: true },
  plant_exploded: { severity: 'critical', event: true },
  utility_worn_out: { severity: 'warning', event: true },
  utility_aging: { severity: 'warning', event: true },
  power_line_spark: { severity: 'warning', event: true },
  pipe_burst: { severity: 'critical', event: true },
  pipes_repaired: { severity: 'info', event: true },
} as const satisfies Record<string, NotificationDef>;

export type NotificationKey = keyof typeof NOTIFICATIONS;

export type NotificationParams = Record<string, string | number>;

export interface EmitOptions {
  /** Tile to focus the camera on. */
  tile?: TileIndex;
  /** Separate once/cooldown slot for a variant of the key (a zone, a milestone). */
  scope?: string | number;
  /** Overrides `BALANCE.notifications.cooldownMonths` (ignored for once-only keys). */
  cooldownMonths?: number;
}

/** Key of the flag / cooldown entry of a notification slot. */
export function notificationSlot(key: NotificationKey, scope?: string | number): string {
  return scope === undefined ? key : `${key}:${scope}`;
}

/**
 * Emits a notification into `ctx.events` unless its slot is muted: once-only keys fire a single time
 * per game (flag in `state.flags`), events every time, the rest at most once per cooldown in months
 * (`state.cooldowns` remembers the month it last fired). Returns whether the notification was emitted.
 */
export function emitNotification(
  state: GameState,
  ctx: ApplyContext,
  key: NotificationKey,
  params: NotificationParams = {},
  options: EmitOptions = {},
): boolean {
  const def: NotificationDef = NOTIFICATIONS[key];
  const slot = notificationSlot(key, options.scope);
  if (def.once) {
    if (state.flags[slot]) return false;
    state.flags[slot] = true;
  } else if (!def.event) {
    const month = monthIndexOf(state.tick);
    const last = state.cooldowns[slot];
    const cooldown = options.cooldownMonths ?? BALANCE.notifications.cooldownMonths;
    if (last !== undefined && month - last < cooldown) return false;
    state.cooldowns[slot] = month;
  }
  ctx.events.push({
    kind: 'notification',
    key,
    severity: def.severity,
    params: { ...params },
    ...(options.tile === undefined ? {} : { tile: options.tile }),
  });
  return true;
}

export interface NoAccessSummary {
  count: number;
  /** First such tile in index order (camera focus), `null` when there is none. */
  first: TileIndex | null;
}

/** R/C/I tiles without road access (GAME_DESIGN §3); a landfill without access is another problem (P2-05). */
export function zonedWithoutAccess(world: World): NoAccessSummary {
  let count = 0;
  let first: TileIndex | null = null;
  for (let i = 0; i < world.zone.length; i++) {
    if (!isRciZone(world.zone[i] ?? 0) || world.access[i] !== 0) continue;
    count += 1;
    first ??= i;
  }
  return { count, first };
}

/** Population milestones: only the highest one reached this month is announced, lower ones are marked. */
function checkMilestones(state: GameState, ctx: ApplyContext): void {
  const reached = BALANCE.notifications.populationMilestones.filter(
    (m) => state.stats.population >= m && !state.flags[notificationSlot('milestone_population', m)],
  );
  const highest = reached.at(-1);
  if (highest === undefined) return;
  for (const m of reached) if (m !== highest) state.flags[notificationSlot('milestone_population', m)] = true;
  emitNotification(state, ctx, 'milestone_population', { population: highest }, { scope: highest });
}

/** Strikes that started or ended at this close (`MonthClose.strikes`), one event each, in service order. */
export function notifyStrikes(state: GameState, ctx: ApplyContext, changes: readonly StrikeChange[]): void {
  for (const c of changes) {
    if (c.change === 'started') {
      const months = Math.round((c.untilTick - (state.tick + 1)) / BALANCE.time.daysPerMonth);
      emitNotification(state, ctx, 'strike_started', { service: c.service, months }, { scope: c.service });
    } else {
      emitNotification(state, ctx, 'strike_ended', { service: c.service, reason: c.reason }, { scope: c.service });
    }
  }
}

/**
 * The hotspots of the month's fires (`MonthClose.hotspots`, largest first): while the city has any, on the
 * cooldown — like a power shortage, the hazard stays until the player thins or covers the hot district.
 */
export function notifyHotspots(state: GameState, ctx: ApplyContext, hotspots: readonly Hotspot[]): void {
  const largest = hotspots[0];
  if (!largest) return;
  const params = { hotspots: hotspots.length, tiles: largest.tiles, chance: Math.round(largest.chance * 100) };
  emitNotification(state, ctx, 'fire_hotspot', params, { tile: largest.tile });
}

/** Loans this close paid off (`MonthClose.repaidLoans`): one event for all of them. */
export function notifyRepaidLoans(state: GameState, ctx: ApplyContext, repaid: readonly LoanState[]): void {
  if (repaid.length === 0) return;
  let amount = 0;
  for (const loan of repaid) amount += loan.principal;
  emitNotification(state, ctx, 'loan_repaid', { count: repaid.length, amount });
}

/**
 * Step 9 of the month close (ARCHITECTURE proto-3 §5), right after the budget closed: what the close changed —
 * strikes (step 3b), hotspots (step 6), loans repaid (step 8), from `month` (nothing without it: a direct call) —
 * then the monthly checks of the economy. Resource and growth notifications are emitted by their systems (T06,
 * T08, the rolling blackout of step 2) through `emitNotification`.
 */
export function notificationsMonthly(state: GameState, ctx: ApplyContext, month?: MonthClose): void {
  if (month) {
    notifyStrikes(state, ctx, month.strikes);
    notifyHotspots(state, ctx, month.hotspots);
    notifyRepaidLoans(state, ctx, month.repaidLoans);
  }

  const N = BALANCE.notifications;
  const { stats, economy } = state;

  checkMilestones(state, ctx);

  const funds = Math.round(economy.funds);
  if (economy.funds < 0) emitNotification(state, ctx, 'funds_negative', { funds });
  else if (economy.funds < N.fundsLow) emitNotification(state, ctx, 'funds_low', { funds });

  if (economy.deficitStreak >= N.deficitStreakMonths) {
    emitNotification(state, ctx, 'deficit_streak', { months: economy.deficitStreak });
  }

  // The rates demand reads (a raise at once, a cut after the 90-day memory, GAME_DESIGN proto-3 §5).
  // A zone counts when any of its types reads a rate above the bound (P5-03: rates by type, in tenths).
  const rates = demandTaxRates(economy, state.tick);
  const zoneRate = (z: ZoneKey): number => Math.max(...zoneTypes(z).map((t) => percentOf(rates[t])));
  const taxed = ZONE_KEYS.filter((z) => zoneRate(z) > N.highTaxRate);
  if (taxed.length > 0) {
    const rate = Math.max(...taxed.map(zoneRate));
    emitNotification(state, ctx, 'high_taxes', { zones: taxed.join(', '), rate: Math.round(rate) });
  }

  if (stats.workforce >= N.laborMinCount && stats.unemployment > N.highUnemployment) {
    emitNotification(state, ctx, 'high_unemployment', { percent: Math.round(stats.unemployment * 100) });
  }
  if (stats.jobsC + stats.jobsI >= N.laborMinCount && stats.jobFill < N.workerShortageJobFill) {
    emitNotification(state, ctx, 'worker_shortage', { percent: Math.round(stats.jobFill * 100) });
  }

  const noAccess = zonedWithoutAccess(state.world);
  if (noAccess.count >= N.noAccessTiles && noAccess.first !== null) {
    emitNotification(state, ctx, 'no_access', { count: noAccess.count }, { tile: noAccess.first });
  }
}

export const notificationsSystem: SimSystem = { name: 'notifications', monthly: notificationsMonthly };
