// Notifications (GAME_DESIGN §11): keys, severities, cooldowns and the monthly economy checks.
// Every system emits through `emitNotification`, which enforces once-only milestones (`state.flags`)
// and cooldowns (`state.cooldowns`); UI texts live in src/ui/i18n/en.ts, keyed by `key`.

import { BALANCE } from '../config/balance.ts';
import type { NotificationSeverity } from '../events.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isRciZone, ZONE_KEYS, type TileIndex } from '../types.ts';
import type { World } from '../world/world.ts';
import { monthIndexOf } from './clock.ts';
import { demandTaxRates } from './taxes.ts';
import type { SimSystem } from './tick.ts';

export interface NotificationDef {
  severity: NotificationSeverity;
  /** Fires once per game (per scope), e.g. milestones; otherwise at most once per cooldown. */
  once?: true;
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
 * - `buildings_abandoned` { count } (T08).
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
 * per game (flag in `state.flags`), the rest at most once per cooldown in months (`state.cooldowns`
 * remembers the month it last fired). Returns whether the notification was emitted.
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
  } else {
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

/**
 * The monthly checks of the economy (ARCHITECTURE §5, 3.4), right after the budget closed. Resource
 * and growth notifications are emitted by their systems (T06, T08) through `emitNotification`.
 */
export function notificationsMonthly(state: GameState, ctx: ApplyContext): void {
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
  const rates = demandTaxRates(economy, state.tick);
  const taxed = ZONE_KEYS.filter((z) => rates[z] > N.highTaxRate);
  if (taxed.length > 0) {
    const rate = Math.max(...taxed.map((z) => rates[z]));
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
