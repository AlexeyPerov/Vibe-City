// City alerts (GAME_DESIGN proto-2 §7, P2-11): notifications about changes of the city's state at a
// month close — a service out of places, facilities stopped, street waste, landfills filling, high risk,
// a coming deficit — and their recovery, plus the month's local fires and cash back above zero (a loan
// repaid is the core's notification since P3-11). One alert per cause (never one per building), raised when a
// condition starts and summed up when it ends; a cause that comes back within the cooldown stays quiet,
// one that is on is announced again only when it doubles (a second facility without power, twice the
// unserved residents).
//
// The conditions are the city summary's (`cityProblems`) with thresholds and hysteresis, so a building
// slipping in and out of service does not toast every month. The memory — which causes are on, when
// each last fired — lives in the page session, not in the GameState: the alerts change nothing in the
// simulation, so saves and hashes stay as they are (P2-D27). After a load or a new city the current
// state is the silent baseline: only changes from there are announced.
//
// Fire hotspots (P3-14): the core's `fire_hotspot` repeats on its cooldown while a hotspot lasts — it has no
// memory of last month (P3-D23). The session announces a hotspot when it appears instead (`hotspot_appeared`):
// one whose centre is not within the hotspot radius of one seen in the last `cooldownMonths` months; a hotspot
// that comes and goes in one place stays quiet. The bridge drops the core's notice (one cause, one toast).

import { BALANCE } from '../core/config/balance.ts';
import { footprintStrength, strengthAt } from '../core/sim/coverage-field.ts';
import { hotspotBuildings, type Hotspot } from '../core/sim/fires.ts';
import type { CityProblem, LocalFireReport } from '../core/contracts.ts';
import type { NotificationSeverity } from '../core/events.ts';
import { monthIndexOf } from '../core/sim/clock.ts';
import { peopleOf, type DiagnosticsContext } from '../core/sim/diagnostics.ts';
import { cityProblems } from '../core/sim/problems.ts';
import type { GameState } from '../core/state.ts';
import { isAllocatedService, type TileIndex } from '../core/types.ts';

/** Severity of each alert (keys next to the core's `NotificationKey`s; texts in ui/i18n/notifications.ts). */
export const ALERTS = {
  service_overloaded: { severity: 'warning' },
  facilities_stopped: { severity: 'warning' },
  street_waste: { severity: 'warning' },
  landfill_filling: { severity: 'warning' },
  high_risk: { severity: 'warning' },
  forecast_deficit: { severity: 'warning' },
  recovered: { severity: 'info' },
  fire_damaged: { severity: 'warning' },
  fire_extinguished: { severity: 'info' },
  funds_recovered: { severity: 'info' },
  hotspot_appeared: { severity: 'warning' },
} as const satisfies Record<string, { severity: NotificationSeverity }>;

export type AlertKey = keyof typeof ALERTS;

/**
 * Thresholds (diagnostic, not game rules: they decide what is worth a toast). A cause is raised at the
 * first number and stays on down to the second, so it does not flicker around one value.
 */
export const ALERT_RULES = {
  /** Unserved units of a service short of places: at least this many and this share of its demand. */
  overload: { raiseUnits: 25, raiseShare: 0.05, holdUnits: 10, holdShare: 0.02 },
  /** Buildings with street waste over the harmless backlog for a waste cause. */
  streetWaste: { raise: 3, hold: 1 },
  /** Months of landfill room left at the current flow. */
  landfillMonths: { raise: 6, hold: 12 },
  /** Share of residents and jobs in buildings at or above `level` crime or fire risk, from `minPeople`. */
  risk: { level: 40, raise: 0.25, hold: 0.15, minPeople: 1000 },
  /** The forecast's first month below zero (1..12). */
  forecastMonths: 6,
  /** Months before the same cause may toast again (the core's notification cooldown). */
  cooldownMonths: BALANCE.notifications.cooldownMonths,
} as const;

/** An alert to log: the bridge turns it into a `UiNotification`. */
export interface Alert {
  key: AlertKey;
  severity: NotificationSeverity;
  params: Record<string, string | number>;
  tile: TileIndex | null;
}

/** A cause present this month: whether it is strong enough to raise and what its alert says. */
export interface Condition {
  slot: string;
  raise: boolean;
  /** How big it is (facilities, units, buildings; 0: no measure): a cause on that doubles is news again. */
  measure: number;
  key: AlertKey;
  params: Record<string, string | number>;
  tile: TileIndex | null;
}

interface Watched {
  /** Announced this time (a cause found on at the baseline, or within the cooldown, was not). */
  announced: boolean;
  /** `measure` when it was last announced, or found. */
  measure: number;
}

function riskShares(state: GameState, ctx: DiagnosticsContext): { people: number; crime: number; fire: number } {
  let people = 0;
  let crime = 0;
  let fire = 0;
  const { level } = ALERT_RULES.risk;
  for (const b of state.buildings) {
    const p = peopleOf(b);
    const r = ctx.risks.get(b.id);
    if (p === 0 || !r) continue;
    people += p;
    if (r.crime >= level) crime += p;
    if (r.fireRisk >= level) fire += p;
  }
  return { people, crime: people > 0 ? crime / people : 0, fire: people > 0 ? fire / people : 0 };
}

/** Every cause of this moment with its raise / hold decision (`hold` causes only; the rest are off). */
export function alertConditions(state: GameState, ctx: DiagnosticsContext, problems: readonly CityProblem[] = cityProblems(state, ctx)): Condition[] {
  const out: Condition[] = [];
  const R = ALERT_RULES;
  for (const p of problems) {
    // Police and fire have no places (P3-05, P3-06): only the allocated services run out of them.
    if (p.code === 'service_over_capacity' && isAllocatedService(p.service)) {
      const demand = ctx.services[p.service].demand;
      const o = R.overload;
      if (p.amount < Math.max(o.holdUnits, o.holdShare * demand)) continue;
      out.push({
        slot: `overload:${p.service}`,
        raise: p.amount >= Math.max(o.raiseUnits, o.raiseShare * demand),
        measure: p.amount,
        key: 'service_overloaded',
        params: { service: p.service, units: p.amount, buildings: p.count, people: p.affected },
        tile: p.exampleTile,
      });
    } else if ((p.code === 'facility_not_working' || (p.code === 'utility_not_working' && p.reason === 'polluted')) && p.reason) {
      // Pumps stopped by polluted water (P4-04, P4-07) are announced like civic buildings that stop.
      out.push({
        slot: `stopped:${p.reason}`,
        raise: true,
        measure: p.count,
        key: 'facilities_stopped',
        params: { reason: p.reason, count: p.count, people: p.affected },
        tile: p.exampleTile,
      });
    } else if (p.code === 'waste_unfunded' || p.code === 'waste_no_handling' || p.code === 'waste_landfill_full' || p.code === 'waste_capacity') {
      if (p.count < R.streetWaste.hold) continue;
      out.push({
        slot: 'street_waste',
        raise: p.count >= R.streetWaste.raise,
        measure: p.count,
        key: 'street_waste',
        params: { cause: p.code, buildings: p.count, units: p.amount },
        tile: p.exampleTile,
      });
    } else if (p.code === 'landfill_filling') {
      const months = p.detail.months ?? 0;
      if (months >= R.landfillMonths.hold) continue;
      out.push({ slot: 'landfill', raise: months < R.landfillMonths.raise, measure: 0, key: 'landfill_filling', params: { months, tiles: p.count }, tile: null });
    } else if (p.code === 'forecast_deficit' || p.code === 'loan_unaffordable') {
      // One cause in two phases (`causeKey`): `loans` tells the toast the payments are what take funds below zero.
      const month = p.detail.month ?? 12;
      const params = { month, funds: p.detail.funds ?? 0, loans: p.code === 'loan_unaffordable' ? (p.detail.loans ?? 0) : 0 };
      out.push({ slot: 'forecast', raise: month <= R.forecastMonths, measure: 0, key: 'forecast_deficit', params, tile: null });
    }
  }
  // A full landfill with waste on the street is the same cause as one filling up: it stays on.
  if (problems.some((p) => p.code === 'waste_landfill_full') && !out.some((c) => c.slot === 'landfill')) {
    out.push({ slot: 'landfill', raise: true, measure: 0, key: 'landfill_filling', params: { months: 0, tiles: 0 }, tile: null });
  }
  const risk = riskShares(state, ctx);
  if (risk.people >= R.risk.minPeople) {
    for (const [what, share] of [['crime', risk.crime], ['fire', risk.fire]] as const) {
      if (share < R.risk.hold) continue;
      out.push({ slot: `risk:${what}`, raise: share >= R.risk.raise, measure: 0, key: 'high_risk', params: { risk: what, percent: Math.round(share * 100) }, tile: null });
    }
  }
  return out;
}

/** Watches the city from month to month and says what changed (see the header). */
export class CityAlerts {
  readonly #watched = new Map<string, Watched>();
  /** Month index each slot last toasted, and last was on (it ended in that month's close). */
  readonly #lastFired = new Map<string, number>();
  readonly #lastOn = new Map<string, number>();
  /** Centre tile of every hotspot seen in the last `cooldownMonths` months → the month it was last seen. */
  readonly #hotspots = new Map<number, number>();
  #funds = 0;

  /** The silent baseline: what is on now is not announced, only what changes from here. */
  reset(state: GameState, ctx: DiagnosticsContext): void {
    this.#watched.clear();
    this.#lastFired.clear();
    this.#lastOn.clear();
    for (const c of alertConditions(state, ctx)) this.#watched.set(c.slot, { announced: false, measure: c.measure });
    this.#hotspots.clear();
    this.#newHotspots(state, ctx, monthIndexOf(state.tick));
    this.#remember(state);
  }

  /** A month closed (`state` is at the start of the next one): the alerts of what changed. */
  monthClosed(state: GameState, ctx: DiagnosticsContext): Alert[] {
    const month = monthIndexOf(state.tick);
    const out: Alert[] = [];
    const conditions = alertConditions(state, ctx);
    const present = new Set(conditions.map((c) => c.slot));
    const recovered: string[] = [];
    for (const [slot, w] of this.#watched) {
      if (present.has(slot)) continue;
      this.#watched.delete(slot);
      this.#lastOn.set(slot, month);
      if (w.announced) recovered.push(slot);
    }
    for (const c of conditions) {
      const on = this.#watched.get(c.slot);
      if (on) {
        // Still on: news again only when it has (at least) doubled since it was last announced or found.
        if (c.raise && c.measure > 0 && c.measure >= 2 * on.measure) {
          on.announced = true;
          on.measure = c.measure;
          this.#lastFired.set(c.slot, month);
          out.push(alert(c.key, c.params, c.tile));
        }
        continue;
      }
      if (!c.raise) continue;
      // Quiet when it fired, or was on, less than the cooldown ago: a cause that flickers (or that another
      // one hid for a while, like an overload behind a funding cut) is not news again.
      const last = Math.max(this.#lastFired.get(c.slot) ?? -Infinity, this.#lastOn.get(c.slot) ?? -Infinity);
      const announce = month - last >= ALERT_RULES.cooldownMonths;
      this.#watched.set(c.slot, { announced: announce, measure: c.measure });
      if (!announce) continue;
      this.#lastFired.set(c.slot, month);
      out.push(alert(c.key, c.params, c.tile));
    }
    // Recoveries of one month go in one summary: `items` lists their slots (`overload:police`, `street_waste`, …).
    if (recovered.length > 0) out.push(alert('recovered', { items: recovered.join(',') }, null));

    const hot = this.#hotspotAlert(state, ctx, month);
    if (hot) out.push(hot);

    const { funds } = state.economy;
    if (this.#funds < 0 && funds >= 0) out.push(alert('funds_recovered', { funds }, null));
    this.#remember(state);
    return out;
  }

  /**
   * The hotspots of now that appeared (none seen near them within the cooldown), and every hotspot of now
   * remembered as seen this month; with local fires off there are none (nothing can burn).
   */
  #newHotspots(state: GameState, ctx: DiagnosticsContext, month: number): Hotspot[] {
    const cooldown = ALERT_RULES.cooldownMonths;
    for (const [tile, seen] of this.#hotspots) if (month - seen >= cooldown) this.#hotspots.delete(tile);
    if (!state.options.localFires) return [];
    const { width } = state.world;
    const r2 = BALANCE.fire.hotspot.radius * BALANCE.fire.hotspot.radius;
    const known = [...this.#hotspots.keys()].map((tile) => ({ x: tile % width, y: Math.floor(tile / width) }));
    const fresh = ctx.hazard.hotspots.filter((h) => !known.some((k) => (k.x - h.x) ** 2 + (k.y - h.y) ** 2 <= r2));
    for (const h of ctx.hazard.hotspots) this.#hotspots.set(h.tile, month);
    return fresh;
  }

  /** One alert for the hotspots that appeared at this close: the most dangerous of them, how many, and its cover. */
  #hotspotAlert(state: GameState, ctx: DiagnosticsContext, month: number): Alert | null {
    const fresh = this.#newHotspots(state, ctx, month);
    const h = fresh.reduce<Hotspot | null>((best, x) => (!best || x.chance > best.chance || (x.chance === best.chance && x.tiles > best.tiles) ? x : best), null);
    if (!h) return null;
    // Uncovered: a building of its disc no fire station reaches — a fire there burns it out (the summary's rule).
    const buildings = hotspotBuildings(state, h);
    const uncovered = buildings.length === 0 ? strengthAt(ctx.fire, h.x, h.y) <= 0 : buildings.some((b) => footprintStrength(ctx.fire, b) <= 0);
    const params = { hotspots: fresh.length, tiles: h.tiles, chance: Math.round(h.chance * 100), covered: uncovered ? 0 : 1 };
    return alert('hotspot_appeared', params, h.tile);
  }

  /** One local fire of the month (at most `fire.maxPerMonth` a month, P3-06: no cooldown needed). */
  fire(state: GameState, report: LocalFireReport): Alert {
    const b = state.buildingIndex.get(report.buildingId);
    return alert(report.outcome === 'damaged' ? 'fire_damaged' : 'fire_extinguished', { kind: b?.kind ?? '' }, report.tile);
  }

  /** Causes on now (tests, debugging): slot → announced. */
  get watched(): ReadonlyMap<string, boolean> {
    return new Map([...this.#watched].map(([slot, w]) => [slot, w.announced]));
  }

  #remember(state: GameState): void {
    this.#funds = state.economy.funds;
  }
}

function alert(key: AlertKey, params: Record<string, string | number>, tile: TileIndex | null): Alert {
  return { key, severity: ALERTS[key].severity, params, tile };
}

