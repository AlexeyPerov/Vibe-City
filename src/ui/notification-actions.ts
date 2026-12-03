// What a notification lets the player do about it (a fix button on its toast and in the log), and
// which notifications are the same cause (a newer one replaces the older toast instead of stacking).
// Pure: no DOM, unit-tested.

import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf } from '../core/config/civic.ts';
import type { BuildTarget, StoppedReason } from '../core/contracts.ts';
import type { ServiceKind } from '../core/types.ts';
import type { ToolId } from '../game/tools/index.ts';
import type { UiNotification } from '../game/ui-snapshot.ts';
import type { MapView, OverlayMode } from '../render/overlay-modes.ts';
import { BUILD_TOOL, CONTEXT_MAP } from './actions.ts';
import { en } from './i18n/en.ts';
import type { BudgetTab } from './i18n/management.ts';

/**
 * A tool with the map that shows what it fixes — on `view` when the map has several (the fire hazard for a hotspot,
 * P3-14; `null`: the map's default) — or the budget on a tab.
 */
export type NotificationFix =
  | { kind: 'tool'; tool: ToolId; map: OverlayMode | null; view?: MapView; label: string }
  | { kind: 'budget'; tab: BudgetTab; label: string };

/** Params that tell one cause of a key from another (a service, a stop reason, a waste cause, …). */
const SUBJECT_PARAMS = ['service', 'reason', 'cause', 'risk', 'zone', 'items'] as const;
/** One-off events: two of them are two pieces of news, never one cause. */
const EVENT_KEYS: ReadonlySet<UiNotification['key']> = new Set([
  'fire_damaged',
  'fire_extinguished',
  'loan_repaid',
  'plant_exploded',
  'utility_worn_out',
]);

/**
 * Keys that are phases of one cause (P3-14): a strike that started and the same department back at work; the power
 * hint, the missing plant and the rolling blackout; water likewise; the core's hotspot and the one that appeared.
 * A newer notice of the family replaces the older toast; the subject (`service` of a strike) still tells them apart.
 */
const FAMILIES: Partial<Record<UiNotification['key'], { family: string; subject: readonly string[] }>> = {
  strike_started: { family: 'strike', subject: ['service'] },
  strike_ended: { family: 'strike', subject: ['service'] },
  power_needed: { family: 'power', subject: [] },
  power_shortage: { family: 'power', subject: [] },
  rolling_blackout: { family: 'power', subject: [] },
  water_needed: { family: 'water', subject: [] },
  water_shortage: { family: 'water', subject: [] },
  fire_hotspot: { family: 'hotspot', subject: [] },
  hotspot_appeared: { family: 'hotspot', subject: [] },
  // Proto-4 (P4-07): one toast per cause — the latest sparks, the pipes (a repair replaces the burst it ends), the age
  // of each kind of plant (10 % replaces 25 %).
  power_line_spark: { family: 'sparks', subject: [] },
  pipe_burst: { family: 'pipes', subject: [] },
  pipes_repaired: { family: 'pipes', subject: [] },
  utility_aging: { family: 'aging', subject: ['kind'] },
};

/** The cause a notification is about (`null`: an event of its own), from its key or family and its subject params. */
export function notificationCause(n: Pick<UiNotification, 'key' | 'params'>): string | null {
  if (EVENT_KEYS.has(n.key)) return null;
  const family = FAMILIES[n.key];
  const subject = family ? family.subject : SUBJECT_PARAMS;
  return `${family?.family ?? n.key}|${subject.map((k) => String(n.params[k] ?? '')).join('|')}`;
}

/** The same cause: a newer notification about it (it doubled, the deficit went on, the strike ended) replaces the older toast. */
export function sameCause(a: Pick<UiNotification, 'key' | 'params'>, b: Pick<UiNotification, 'key' | 'params'>): boolean {
  const cause = notificationCause(a);
  return cause !== null && cause === notificationCause(b);
}

const t = en.notifications.fixes;

function build(target: BuildTarget, view?: MapView): NotificationFix {
  const tool = BUILD_TOOL[target];
  const fix: NotificationFix = { kind: 'tool', tool, map: CONTEXT_MAP[tool] ?? null, label: en.issues.actionLabel({ kind: 'build', target }) };
  return view ? { ...fix, view } : fix;
}

function budget(tab: 'overview' | 'forecast' | 'funding' | 'loan'): NotificationFix {
  return { kind: 'budget', tab, label: t[tab] };
}

function serviceOf(value: string | number | undefined): ServiceKind | null {
  return value === 'police' || value === 'fire' || value === 'education' || value === 'health' ? value : null;
}

const STOPPED_FIX: Record<StoppedReason, () => NotificationFix> = {
  no_road: () => build('road'),
  no_power: () => build(DEFAULT_POWER_KIND),
  no_water: () => build(DEFAULT_WATER_KIND),
  unfunded: () => budget('funding'),
  worn_out: () => ({ kind: 'tool', tool: 'bulldoze', map: null, label: t.bulldoze }),
  polluted: () => build('water_treatment'),
};

/** The most direct fix of a notification, `null` for news that asks for nothing. */
export function notificationFix(n: Pick<UiNotification, 'key' | 'params'>): NotificationFix | null {
  const p = n.params;
  switch (n.key) {
    case 'funds_low':
    case 'funds_negative':
    case 'deficit_streak':
    case 'high_taxes':
      return budget('overview');
    case 'forecast_deficit':
      // The loan payments are what take funds below zero (P3-14): the loans tab shows them and when they end.
      return Number(p.loans ?? 0) > 0 ? budget('loan') : budget('forecast');
    case 'power_needed':
    case 'power_shortage':
    case 'rolling_blackout':
      return build(DEFAULT_POWER_KIND);
    case 'water_needed':
    case 'water_shortage':
      return build(DEFAULT_WATER_KIND);
    case 'no_access':
      return build('road');
    case 'worker_shortage':
      return { kind: 'tool', tool: 'zone-r', map: null, label: t.housing };
    case 'service_overloaded': {
      const service = serviceOf(p.service);
      return service ? build(defaultKindOf(service)) : null;
    }
    case 'facilities_stopped': {
      const reason = String(p.reason ?? '') as StoppedReason;
      return STOPPED_FIX[reason]?.() ?? null;
    }
    case 'street_waste':
      return p.cause === 'waste_unfunded' ? budget('funding') : build('landfill');
    case 'landfill_filling':
      return build('landfill');
    case 'high_risk':
      return build(p.risk === 'fire' ? 'fire_station' : 'police_station');
    case 'fire_damaged':
    case 'plant_exploded':
    case 'utility_worn_out':
      // A ruin or a stopped plant is replaced by hand (P4-03, В2 «б»): bulldoze it, then build a new one.
      return { kind: 'tool', tool: 'bulldoze', map: null, label: t.bulldoze };
    case 'power_line_spark':
    case 'pipe_burst':
      // Both follow the department's level (P4-05): the fix is the funding tab.
      return budget('funding');
    case 'utility_aging':
      // Plan its replacement (P4-03): the bulldozer, then a new one.
      return { kind: 'tool', tool: 'bulldoze', map: null, label: t.bulldoze };
    case 'strike_started':
      // Police and fire strike over funding; schools and clinics over a shortage of places (P3-02).
      return p.service === 'education' || p.service === 'health' ? build(defaultKindOf(p.service)) : budget('funding');
    case 'fire_hotspot':
    case 'hotspot_appeared':
      // A fire station, with the fire map on its hazard view: the hotspots striped over flammability (P3-14).
      return build('fire_station', 'hazard');
    default:
      return null;
  }
}
