// What a notification lets the player do about it (a fix button on its toast and in the log), and
// which notifications are the same cause (a newer one replaces the older toast instead of stacking).
// Pure: no DOM, unit-tested.

import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf } from '../core/config/civic.ts';
import type { BuildTarget, StoppedReason } from '../core/contracts.ts';
import type { ServiceKind } from '../core/types.ts';
import type { ToolId } from '../game/tools/index.ts';
import type { UiNotification } from '../game/ui-snapshot.ts';
import type { OverlayMode } from '../render/overlay-modes.ts';
import { BUILD_TOOL, CONTEXT_MAP } from './actions.ts';
import { en } from './i18n/en.ts';
import type { BudgetTab } from './i18n/management.ts';

export type NotificationFix =
  | { kind: 'tool'; tool: ToolId; map: OverlayMode | null; label: string }
  | { kind: 'budget'; tab: BudgetTab; label: string };

/** Params that tell one cause of a key from another (a service, a stop reason, a waste cause, …). */
const SUBJECT_PARAMS = ['service', 'reason', 'cause', 'risk', 'zone', 'items'] as const;
/** One-off events: two of them are two pieces of news, never one cause. */
const EVENT_KEYS: ReadonlySet<UiNotification['key']> = new Set(['fire_damaged', 'fire_extinguished']);

/** The same cause: a newer notification about it (it doubled, the deficit went on) replaces the older toast. */
export function sameCause(a: Pick<UiNotification, 'key' | 'params'>, b: Pick<UiNotification, 'key' | 'params'>): boolean {
  if (a.key !== b.key || EVENT_KEYS.has(a.key)) return false;
  return SUBJECT_PARAMS.every((k) => String(a.params[k] ?? '') === String(b.params[k] ?? ''));
}

const t = en.notifications.fixes;

function build(target: BuildTarget): NotificationFix {
  const tool = BUILD_TOOL[target];
  return { kind: 'tool', tool, map: CONTEXT_MAP[tool] ?? null, label: en.issues.actionLabel({ kind: 'build', target }) };
}

function budget(tab: 'overview' | 'forecast' | 'funding'): NotificationFix {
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
      return budget('forecast');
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
      return { kind: 'tool', tool: 'bulldoze', map: null, label: t.bulldoze };
    case 'strike_started':
      // Police and fire strike over funding; schools and clinics over a shortage of places (P3-02).
      return p.service === 'education' || p.service === 'health' ? build(defaultKindOf(p.service)) : budget('funding');
    case 'fire_hotspot':
      return build('fire_station');
    default:
      return null;
  }
}
