// The city summary (GAME_DESIGN proto-2 §7, P2-11): the causes that hold districts back, one entry per
// cause, ranked by the residents and jobs they touch, with the worst place and what fixes it. Built from
// the same derived data the month close uses — the service allocation and its `CoverageGap`s, facility
// statuses, street backlogs over `freePerBuilding`, the waste capacities, the density rule, the forecast
// — and nothing else, so its counts are the ones the maps and the inspector show. Pure, never saved.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec, serviceBuildingKind } from '../config/civic.ts';
import type { CityProblem, CityProblemCode, ProblemAction, StoppedReason } from '../contracts.ts';
import type { GameState } from '../state.ts';
import { isCivicKind, isZoneKey, SERVICE_KINDS, type CivicKind, type Department, type ServiceKind, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { adaptationActive, adaptationMonthsLeft, adaptationScale } from './adaptation.ts';
import { peopleOf, type DiagnosticsContext } from './diagnostics.ts';
import { forecast } from './forecast.ts';
import { densityBlock, hasRoadAccess } from './growth-rules.ts';
import { footprintsDistance } from './service-allocation.ts';
import { facilityStatus } from './services.ts';
import { shortageFactor } from './social-field.ts';
import { cityGenerationMilli, wasteCapacities, wastePlants } from './waste.ts';

const FREE = BALANCE.waste.street.freePerBuilding;
/** `landfill_filling` when the landfills have room for fewer months of the current flow than this. */
export const LANDFILL_WARN_MONTHS = 12;
/** Stopped reasons in the order of `facilityStatus`. */
export const STOPPED_REASONS: readonly StoppedReason[] = ['no_road', 'no_power', 'no_water', 'unfunded'];

/** Collects buildings for one cause: people, count, an amount and the worst case. */
class Tally {
  affected = 0;
  count = 0;
  amount = 0;
  #worst = -1;
  #worstId = 0;
  example: TileIndex | null = null;
  readonly #seen = new Set<number>();

  /** Adds a building once (by id); `weight` picks the example (largest, then lowest id). */
  add(state: GameState, b: Building, amount: number, weight: number): void {
    this.amount += amount;
    if (this.#seen.has(b.id)) return;
    this.#seen.add(b.id);
    this.affected += peopleOf(b);
    this.count += 1;
    if (weight > this.#worst || (weight === this.#worst && b.id < this.#worstId)) {
      this.#worst = weight;
      this.#worstId = b.id;
      this.example = b.y * state.world.width + b.x;
    }
  }
}

interface Entry {
  code: CityProblemCode;
  severity: CityProblem['severity'];
  service?: ServiceKind;
  reason?: StoppedReason;
  tally?: Tally;
  actions: ProblemAction[];
  detail?: Record<string, number>;
  amount?: number;
  count?: number;
}

function problem(e: Entry, cityWide = false): CityProblem {
  const t = e.tally;
  return {
    code: e.code,
    severity: e.severity,
    cityWide,
    service: e.service ?? null,
    reason: e.reason ?? null,
    affected: t?.affected ?? 0,
    count: e.count ?? t?.count ?? 0,
    amount: e.amount ?? t?.amount ?? 0,
    exampleTile: t?.example ?? null,
    actions: e.actions,
    detail: e.detail ?? {},
  };
}

/** Money and the v1 transition: whole-city entries, listed first. */
function cityWideProblems(state: GameState): CityProblem[] {
  const out: CityProblem[] = [];
  const { funds } = state.economy;
  if (funds < 0) {
    out.push(problem({ code: 'funds_negative', severity: 'critical', actions: [{ kind: 'budget', tab: 'overview' }], detail: { funds } }, true));
  } else {
    const f = forecast(state);
    if (f.firstNegative !== null) {
      const month = f.months[f.firstNegative]!;
      out.push(
        problem(
          { code: 'forecast_deficit', severity: 'warning', actions: [{ kind: 'budget', tab: 'forecast' }], detail: { month: f.firstNegative + 1, funds: month.closingFunds } },
          true,
        ),
      );
    }
  }
  if (adaptationActive(state)) {
    out.push(
      problem(
        { code: 'adaptation', severity: 'info', actions: [], detail: { monthsLeft: adaptationMonthsLeft(state), scale: adaptationScale(state) } },
        true,
      ),
    );
  }
  return out;
}

/** A civic building that does not work and why. */
interface Stopped {
  f: Building;
  kind: CivicKind;
  reason: StoppedReason;
}

/** The status of the nearest stopped facility of `service` that reaches `b` (distance, then id). */
function stoppedReasonFor(state: GameState, service: ServiceKind, b: Building, stopped: readonly Stopped[]): StoppedReason | null {
  const radius = placeableSpec(serviceBuildingKind(service)).radius;
  let best: { d: number; id: number; reason: StoppedReason } | null = null;
  for (const { f, reason } of stopped) {
    if (f.kind !== serviceBuildingKind(service)) continue;
    const d = footprintsDistance(f, b);
    if (d > radius) continue;
    if (!best || d < best.d || (d === best.d && f.id < best.id)) best = { d, id: f.id, reason };
  }
  return best?.reason ?? null;
}

function serviceProblems(state: GameState, ctx: DiagnosticsContext, stopped: readonly Stopped[], byReason: Map<StoppedReason, Tally>): CityProblem[] {
  const out: CityProblem[] = [];
  // A town below the population ramp (or at the start of the v1 transition) pays no shortage penalty
  // yet (GAME_DESIGN §3.3: no services needed before the first 1 000 residents): a note, not a warning.
  const severity: CityProblem['severity'] = shortageFactor(state) > 0 ? 'warning' : 'info';
  for (const service of SERVICE_KINDS) {
    const a = ctx.services[service];
    const over = new Tally();
    const range = new Tally();
    for (const c of a.consumers) {
      if (c.gap === 'none' || c.gap === 'no_road') continue;
      const b = state.buildingIndex.get(c.id);
      if (!b) continue;
      const unserved = c.demand - c.served;
      if (c.gap === 'over_capacity') over.add(state, b, unserved, unserved);
      else if (c.gap === 'out_of_range') range.add(state, b, unserved, unserved);
      else {
        const reason = stoppedReasonFor(state, service, b, stopped);
        if (reason) byReason.get(reason)!.add(state, b, unserved, 0);
      }
    }
    const kind = serviceBuildingKind(service);
    if (over.count > 0) {
      const fund: ProblemAction[] = state.economy.funding[service] < 100 ? [{ kind: 'funding', department: service }] : [];
      out.push(problem({ code: 'service_over_capacity', severity, service, tally: over, actions: [...fund, { kind: 'build', target: kind }] }));
    }
    if (range.count > 0) out.push(problem({ code: 'service_out_of_range', severity, service, tally: range, actions: [{ kind: 'build', target: kind }] }));
  }
  return out;
}

function stoppedProblems(state: GameState, stopped: readonly Stopped[], byReason: Map<StoppedReason, Tally>): CityProblem[] {
  const out: CityProblem[] = [];
  for (const reason of STOPPED_REASONS) {
    const facilities = stopped.filter((s) => s.reason === reason);
    if (facilities.length === 0) continue;
    const people = byReason.get(reason)!;
    // The facilities are the count; the people they left without service are the ranking key.
    const tally = new Tally();
    tally.affected = people.affected;
    tally.amount = people.amount;
    tally.count = facilities.length;
    const first = facilities[0]!.f;
    tally.example = people.example ?? first.y * state.world.width + first.x;
    const departments = [...new Set(facilities.map((s) => placeableSpec(s.kind).department))].filter((d): d is Department => d !== null);
    const actions: ProblemAction[] =
      reason === 'unfunded' ? departments.map((department) => ({ kind: 'funding', department }))
      : reason === 'no_road' ? [{ kind: 'build', target: 'road' }]
      : reason === 'no_power' ? [{ kind: 'build', target: 'power_plant' }]
      : [{ kind: 'build', target: 'water_pump' }];
    out.push(problem({ code: 'facility_not_working', severity: 'warning', reason, tally, actions, detail: { buildings: people.count } }));
  }
  return out;
}

function wasteProblems(state: GameState): CityProblem[] {
  const caps = wasteCapacities(state);
  const generation = cityGenerationMilli(state, adaptationScale(state)) / BALANCE.waste.fixedPoint;
  const recycling = Math.min(caps.recycling, Math.floor(BALANCE.waste.recycling.maxShare * generation));
  const capacity = caps.intake + caps.incineration + recycling;
  const plantsWorking = wastePlants(state).some((p) => p.working);
  const street = new Tally();
  for (const b of state.buildings) {
    if (!isZoneKey(b.kind) || b.waste <= FREE || !hasRoadAccess(state, b)) continue;
    street.add(state, b, b.waste, b.waste);
  }
  for (const pile of state.waste.street) if (pile.amount > FREE && state.world.access[pile.tile] === 1) street.amount += pile.amount;
  const detail = { capacity, generation: Math.round(generation), tiles: caps.landfillTiles, free: caps.landfillFree };
  const out: CityProblem[] = [];
  if (street.count > 0 || street.amount > 0) {
    const landfill: ProblemAction = { kind: 'build', target: 'landfill' };
    const burn: ProblemAction = { kind: 'build', target: 'incinerator' };
    const recycle: ProblemAction = { kind: 'build', target: 'recycling_center' };
    const funding = state.economy.funding.waste;
    let code: CityProblemCode;
    let actions: ProblemAction[];
    if (funding === 0) {
      code = 'waste_unfunded';
      actions = [{ kind: 'funding', department: 'waste' }];
    } else if (caps.landfillTiles === 0 && !plantsWorking) {
      code = 'waste_no_handling';
      actions = [landfill, recycle, burn];
    } else if (caps.landfillTiles > 0 && caps.landfillFree === 0) {
      code = 'waste_landfill_full';
      actions = [landfill, burn];
    } else {
      code = 'waste_capacity';
      actions = [...(funding < 100 ? [{ kind: 'funding', department: 'waste' } as const] : []), landfill, burn, recycle];
    }
    out.push(problem({ code, severity: 'warning', tally: street, actions, detail }));
  } else if (caps.landfillTiles > 0) {
    // Room for fewer months than the warning horizon at what the landfills take now.
    const intoLandfills = Math.max(0, generation - caps.incineration - recycling);
    const months = intoLandfills > 0 ? Math.floor(caps.landfillFree / intoLandfills) : Infinity;
    if (months < LANDFILL_WARN_MONTHS) {
      const actions: ProblemAction[] = [{ kind: 'build', target: 'landfill' }];
      out.push(problem({ code: 'landfill_filling', severity: 'info', actions, amount: caps.landfillFree, count: caps.landfillTiles, detail: { ...detail, months } }));
    }
  }
  return out;
}

/** Active 1×1 R/C/I at the top stage their density allows while their zone has demand to grow. */
function densityProblem(state: GameState): CityProblem | null {
  const tally = new Tally();
  let low = 0;
  let medium = 0;
  const min = BALANCE.growth.upgradeMinDemand;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || b.w > 1 || b.level >= 3) continue;
    if (state.economy.demand[b.kind] < min) continue;
    const block = densityBlock(state.world, b, b.level === 1 ? 2 : 3);
    if (!block) continue;
    tally.add(state, b, 1, 0);
    if (b.level === 1) low += 1;
    else medium += 1;
  }
  if (tally.count === 0) return null;
  return problem({ code: 'density_limit', severity: 'info', tally, actions: [{ kind: 'build', target: 'density' }], detail: { low, medium } });
}

/** Active R/C/I without a road to the highway: no service, no waste collection. */
function noRoadProblem(state: GameState): CityProblem | null {
  const tally = new Tally();
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || hasRoadAccess(state, b)) continue;
    tally.add(state, b, b.waste, peopleOf(b));
  }
  return tally.count > 0 ? problem({ code: 'no_road_access', severity: 'warning', tally, actions: [{ kind: 'build', target: 'road' }] }) : null;
}

/** Order of codes for equal people and counts (and of city-wide entries). */
function codeRank(code: CityProblemCode): number {
  const order: readonly CityProblemCode[] = [
    'funds_negative',
    'forecast_deficit',
    'adaptation',
    'facility_not_working',
    'service_over_capacity',
    'service_out_of_range',
    'no_road_access',
    'waste_unfunded',
    'waste_no_handling',
    'waste_landfill_full',
    'waste_capacity',
    'landfill_filling',
    'density_limit',
  ];
  return order.indexOf(code);
}

/**
 * Every current problem of the city: city-wide first (funds, forecast, transition), then the district
 * causes by residents and jobs affected, then by buildings, then by a fixed code order and service.
 */
export function cityProblems(state: GameState, ctx: DiagnosticsContext): CityProblem[] {
  const stopped: Stopped[] = [];
  for (const f of state.buildings) {
    if (!isCivicKind(f.kind)) continue;
    const status = facilityStatus(state, f);
    if (status !== 'working' && status !== 'construction') stopped.push({ f, kind: f.kind, reason: status });
  }
  const byReason = new Map<StoppedReason, Tally>(STOPPED_REASONS.map((r) => [r, new Tally()]));
  const districts = [
    ...serviceProblems(state, ctx, stopped, byReason),
    ...stoppedProblems(state, stopped, byReason),
    ...wasteProblems(state),
  ];
  const density = densityProblem(state);
  if (density) districts.push(density);
  const road = noRoadProblem(state);
  if (road) districts.push(road);
  districts.sort(
    (a, b) =>
      b.affected - a.affected ||
      b.count - a.count ||
      codeRank(a.code) - codeRank(b.code) ||
      SERVICE_KINDS.indexOf(a.service ?? 'police') - SERVICE_KINDS.indexOf(b.service ?? 'police'),
  );
  return [...cityWideProblems(state), ...districts];
}
