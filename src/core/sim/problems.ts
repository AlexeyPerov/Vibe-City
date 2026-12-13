// The city summary (GAME_DESIGN proto-2 §7, P2-11): the causes that hold districts back, one entry per
// cause, ranked by the residents and jobs they touch, with the worst place and what fixes it. Built from
// the same derived data the month close uses — the service allocation and its `CoverageGap`s, facility
// statuses, the power and water layers and the growth rules (`checkRequirements`, `canUpgrade`), street
// backlogs over `freePerBuilding`, the waste capacities, the density rule, the forecast — and nothing
// else, so its counts are the ones the maps, the inspector and the toasts show. Pure, never saved.

import { BALANCE } from '../config/balance.ts';
import { burnsWaste, DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf, placeableSpec, producesFor, serviceOfKind } from '../config/civic.ts';
import type { BuildTarget, CityProblem, CityProblemCode, ProblemAction, StoppedReason } from '../contracts.ts';
import type { GameState } from '../state.ts';
import {
  ALLOCATED_SERVICES,
  FIELD_SERVICES,
  isCivicKind,
  isZoneKey,
  SERVICE_KINDS,
  type CivicKind,
  type Department,
  type FieldService,
  type ServiceKind,
  type BuildingStage,
  type TileIndex,
  DensityCode,
  ZoneType,
} from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { fieldOf, peopleOf, type DiagnosticsContext } from './diagnostics.ts';
import { forecast } from './forecast.ts';
import { departmentLevel } from './funding.ts';
import {
  canSpawn,
  canUpgrade,
  checkRequirements,
  densityBlock,
  extraConsumption,
  hasRoadAccess,
  isZoneBuilding,
  lowestDensity,
  stageRequires,
  upgradeBlocks,
  waitingOnlyFor,
  type GrowthBlockCode,
  type ZoneBuilding,
} from './growth-rules.ts';
import { coverageSource, footprintStrength, sourceBox, sourceStrengthAt, stationFactor, type CoverageSource } from './coverage-field.ts';
import { hotspotBuildings, type Hotspot } from './fires.ts';
import { fundingOf } from './funding.ts';
import { allocationGrade, centreDistance2, withinRadius } from './service-allocation.ts';
import { facilityStatus } from './services.ts';
import { shortageFactor } from './social-field.ts';
import { gridAt, gridSpare } from './power-grid.ts';
import { powerDiagnosis, waterDiagnosis, type NetworkCause, type NetworkDiagnosis } from './network-diagnosis.ts';
import { consumptionFactor, hasResource, producerSupply, spareCapacity, type Resource } from './utilities.ts';
import { wornOut } from './wear.ts';
import { isFarm, topStage } from './stages.ts';
import { pumpPolluted, waterPollutionField } from './water-pollution.ts';
import { cityGenerationMilli, wasteCapacities, wastePlants } from './waste.ts';

const FREE = BALANCE.waste.street.freePerBuilding;
/** `landfill_filling` when the landfills have room for fewer months of the current flow than this. */
export const LANDFILL_WARN_MONTHS = 12;
/** Stopped reasons in the order of `facilityStatus`. */
export const STOPPED_REASONS: readonly StoppedReason[] = ['no_road', 'no_power', 'no_water', 'unfunded', 'worn_out', 'polluted'];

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
      const detail = { month: f.firstNegative + 1, funds: month.closingFunds };
      // The loan payments until that month (interest and principal): without them it would not go below zero —
      // the loans are what the city cannot afford (P3-14). One cause with the deficit: `causeKey` joins them.
      let payments = 0;
      for (let k = 0; k <= f.firstNegative; k++) payments += f.months[k]!.interest + f.months[k]!.principal;
      const loans = state.economy.loans.length;
      if (loans > 0 && payments > 0 && month.closingFunds + payments >= 0) {
        const first = f.months[0]!;
        out.push(
          problem(
            {
              code: 'loan_unaffordable',
              severity: 'warning',
              actions: [
                { kind: 'budget', tab: 'loan' },
                { kind: 'budget', tab: 'forecast' },
              ],
              detail: { ...detail, loans, payment: first.interest + first.principal, payments },
            },
            true,
          ),
        );
      } else {
        out.push(problem({ code: 'forecast_deficit', severity: 'warning', actions: [{ kind: 'budget', tab: 'forecast' }], detail }, true));
      }
    }
  }
  return out;
}

/** A civic building that does not work and why. */
interface Stopped {
  f: Building;
  kind: CivicKind;
  reason: StoppedReason;
}

/**
 * The status of the nearest stopped facility of `service` that reaches `b` at its catalog radius — the reach
 * the allocation gives a facility that does not work (`allocationFacility`) — by distance between the
 * centres, then id.
 */
function stoppedReasonFor(service: ServiceKind, b: Building, stopped: readonly Stopped[]): StoppedReason | null {
  let best: { d: number; id: number; reason: StoppedReason } | null = null;
  for (const { f, kind, reason } of stopped) {
    if (serviceOfKind(kind) !== service || !withinRadius(f, b, placeableSpec(kind).radius)) continue;
    const d = centreDistance2(f, b);
    if (!best || d < best.d || (d === best.d && f.id < best.id)) best = { d, id: f.id, reason };
  }
  return best?.reason ?? null;
}

/**
 * Why `b` has no police (fire) strength when a station of `service` that does not work would reach it at
 * its catalog strength: the stop reason of the first such stopped one (by id), else `construction` when
 * only sites would — their buildings are not counted anywhere, as the allocated services leave consumers
 * of a site (`stoppedReasonFor`); `null` when none would.
 */
function idleStationFor(b: Building, idle: readonly IdleStation[]): StoppedReason | 'construction' | null {
  for (const { source, reason } of idle) {
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (sourceStrengthAt(source, x, y) > 0) return reason;
  }
  return null;
}

/** A station of a field service that does not work, as the source it would be at its catalog strength. */
interface IdleStation {
  source: CoverageSource;
  reason: StoppedReason | 'construction';
}

/** The stations of `service` that do not work — the stopped ones in their order, then the sites — once for every building asked. */
function idleStations(state: GameState, service: FieldService, stopped: readonly Stopped[]): IdleStation[] {
  const out: IdleStation[] = [];
  for (const { f, kind, reason } of stopped) {
    const source = serviceOfKind(kind) === service ? coverageSource(kind, f, 1, f.id) : null;
    if (source) out.push({ source, reason });
  }
  for (const f of state.buildings) {
    if (f.state !== 'construction' || !isCivicKind(f.kind) || serviceOfKind(f.kind) !== service) continue;
    const source = coverageSource(f.kind, f, 1, f.id);
    if (source) out.push({ source, reason: 'construction' });
  }
  return out;
}

/**
 * Police and fire (P3-05, P3-06): no places, so no overload — the active R/C/I with a road the field does
 * not reach at all (strength 0 on their footprint: crime there is not suppressed, a fire burns the building
 * out). Those only a stopped station would reach count under its reason (`facility_not_working`), those a
 * station being built will reach are left out; the rest are `service_out_of_range`, or `service_missing`
 * without any building of the service (built or being built). The amount is their residents and jobs.
 */
function fieldProblems(
  state: GameState,
  ctx: DiagnosticsContext,
  service: FieldService,
  stopped: readonly Stopped[],
  byReason: Map<StoppedReason, Tally>,
  severity: CityProblem['severity'],
): CityProblem[] {
  const range = new Tally();
  const field = fieldOf(ctx, service);
  let idle: IdleStation[] | null = null;
  // Homes among them (P3-14: homes breed crime, so homes without police are the cause), and their residents.
  let homes = 0;
  let residents = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || !hasRoadAccess(state, b)) continue;
    const strength = service === 'police' ? (ctx.crime.strength.get(b.id) ?? footprintStrength(field, b)) : footprintStrength(field, b);
    if (strength > 0) continue;
    const people = peopleOf(b);
    const reason = idleStationFor(b, (idle ??= idleStations(state, service, stopped)));
    if (reason === 'construction') continue;
    if (reason) byReason.get(reason)!.add(state, b, people, 0);
    else {
      range.add(state, b, people, people);
      if (b.kind === 'R') {
        homes += 1;
        residents += people;
      }
    }
  }
  if (range.count === 0) return [];
  const any = state.buildings.some((b) => serviceOfKind(b.kind) === service);
  // Funding below 100 % and a strike shrink every station's radius (P3-05): raising the funding is a fix too,
  // the first one while the department strikes (P3-14).
  const funding = any ? departmentLevel(state, service) : 100;
  const strike = state.economy.strikes[service] ? 1 : 0;
  const fund: ProblemAction[] = any && (funding < 100 || strike === 1) ? [{ kind: 'funding', department: service }] : [];
  const build: ProblemAction = { kind: 'build', target: defaultKindOf(service) };
  return [
    problem({
      code: any ? 'service_out_of_range' : 'service_missing',
      severity,
      service,
      tally: range,
      actions: strike === 1 ? [...fund, build] : [build, ...fund],
      detail: { homes, residents, funding, strike },
    }),
  ];
}

function serviceProblems(state: GameState, ctx: DiagnosticsContext, stopped: readonly Stopped[], byReason: Map<StoppedReason, Tally>): CityProblem[] {
  // A town below the population ramp (or at the start of the v1 transition) pays no shortage penalty
  // yet (GAME_DESIGN §3.3: no services needed before the first 1 000 residents): a note, not a warning.
  const severity: CityProblem['severity'] = shortageFactor(state) > 0 ? 'warning' : 'info';
  const out: CityProblem[] = FIELD_SERVICES.flatMap((service) => fieldProblems(state, ctx, service, stopped, byReason, severity));
  for (const service of ALLOCATED_SERVICES) {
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
        const reason = stoppedReasonFor(service, b, stopped);
        if (reason) byReason.get(reason)!.add(state, b, unserved, 0);
      }
    }
    // The fix builds the kind the services palette places (P3-13 offers every kind of the service).
    const kind = defaultKindOf(service);
    if (over.count > 0) {
      const fund: ProblemAction[] = departmentLevel(state, service) < 100 ? [{ kind: 'funding', department: service }] : [];
      out.push(problem({ code: 'service_over_capacity', severity, service, tally: over, actions: [...fund, { kind: 'build', target: kind }] }));
    }
    if (range.count > 0) {
      // No facility of the service at all (built or being built): "build one", not "build one closer".
      const code: CityProblemCode = a.facilities.length > 0 ? 'service_out_of_range' : 'service_missing';
      out.push(problem({ code, severity, service, tally: range, actions: [{ kind: 'build', target: kind }] }));
    }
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
      : reason === 'no_power' ? [{ kind: 'build', target: DEFAULT_POWER_KIND }]
      : [{ kind: 'build', target: DEFAULT_WATER_KIND }];
    out.push(problem({ code: 'facility_not_working', severity: 'warning', reason, tally, actions, detail: { buildings: people.count } }));
  }
  return out;
}

/**
 * People a police or fire department serves while it strikes: the active R/C/I whose footprint its working
 * stations would reach at their funding without the strike (`stationFactor` with strike 1) — what the strike
 * takes away from them (P3-14).
 */
function fieldDepartmentTally(state: GameState, service: FieldService): Tally {
  const { width, height, building } = state.world;
  const needsRoad = BALANCE.coverage.noRoad[service] !== 1;
  const reached = new Set<number>();
  for (const f of state.buildings) {
    if (f.state !== 'active' || !isCivicKind(f.kind) || serviceOfKind(f.kind) !== service) continue;
    const road = needsRoad ? hasRoadAccess(state, f) : true;
    const source = coverageSource(f.kind, f, stationFactor(f.kind, fundingOf(state, f), 1, road), f.id);
    if (!source) continue;
    const box = sourceBox(source, width, height);
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const id = building[y * width + x] ?? 0;
        if (id !== 0 && !reached.has(id) && sourceStrengthAt(source, x, y) > 0) reached.add(id);
      }
    }
  }
  const tally = new Tally();
  for (const id of [...reached].sort((a, b) => a - b)) {
    const b = state.buildingIndex.get(id);
    if (b && b.state === 'active' && isZoneKey(b.kind)) tally.add(state, b, 0, 0);
  }
  return tally;
}

/**
 * Departments on strike (P3-02, P3-14): one entry a striking department, its finished buildings the count and
 * the first of them the place to look (its building window shows the strike and its funding). Police and fire
 * strike over funding below 100 %: the Funding tab fixes it. Schools and health strike over too few places: more
 * of them, or more staff funding.
 */
function strikeProblems(state: GameState, ctx: DiagnosticsContext): CityProblem[] {
  const out: CityProblem[] = [];
  const nextTick = state.tick + 1;
  for (const service of SERVICE_KINDS) {
    const strike = state.economy.strikes[service];
    if (!strike) continue;
    const own = state.buildings.filter((b) => b.state === 'active' && isCivicKind(b.kind) && serviceOfKind(b.kind) === service);
    if (own.length === 0) continue;
    let tally: Tally;
    const detail: Record<string, number> = {
      months: Math.max(0, Math.ceil((strike.untilTick - nextTick) / BALANCE.time.daysPerMonth)),
      funding: Math.round(own.reduce((sum, b) => sum + fundingOf(state, b), 0) / own.length),
    };
    let actions: ProblemAction[];
    if (service === 'police' || service === 'fire') {
      tally = fieldDepartmentTally(state, service);
      actions = [{ kind: 'funding', department: service }];
    } else {
      tally = new Tally();
      for (const c of ctx.services[service].consumers) {
        const b = state.buildingIndex.get(c.id);
        if (b && c.demand > 0) tally.add(state, b, 0, 0);
      }
      detail.grade = Math.floor(allocationGrade(ctx.services[service]).grade * 10);
      actions = [
        { kind: 'build', target: defaultKindOf(service) },
        { kind: 'funding', department: service },
      ];
    }
    const first = own[0]!;
    const entry = new Tally();
    entry.affected = tally.affected;
    entry.example = first.y * state.world.width + first.x;
    out.push(problem({ code: 'department_strike', severity: 'warning', service, tally: entry, count: own.length, actions, detail }));
  }
  return out;
}

/**
 * Fire hotspots with buildings no fire station reaches (P3-06, P3-14): a fire there burns the building out.
 * The active R/C/I of each hotspot's disc with fire strength 0 on their footprint, those a station being built
 * will reach left out (as `fieldProblems`); the example is the most flammable of them in the most dangerous
 * hotspot. Nothing with local fires off.
 */
function hotspotProblem(state: GameState, ctx: DiagnosticsContext): CityProblem | null {
  const { hotspots } = ctx.hazard;
  if (!state.options.localFires || hotspots.length === 0) return null;
  const tally = new Tally();
  let idle: IdleStation[] | null = null;
  let uncovered = 0;
  let worst: Hotspot | null = null;
  for (const h of hotspots) {
    let any = false;
    for (const b of hotspotBuildings(state, h)) {
      if (footprintStrength(ctx.fire, b) > 0) continue;
      if (idleStationFor(b, (idle ??= idleStations(state, 'fire', []))) === 'construction') continue;
      any = true;
      tally.add(state, b, 0, h.chance * 1000 + (ctx.hazard.flammability.get(b.id) ?? 0) / 1000);
    }
    if (!any) continue;
    uncovered += 1;
    if (!worst || h.chance > worst.chance || (h.chance === worst.chance && h.tiles > worst.tiles)) worst = h;
  }
  if (!worst) return null;
  return problem({
    code: 'fire_hotspot',
    severity: 'warning',
    tally,
    amount: uncovered,
    actions: [{ kind: 'build', target: defaultKindOf('fire') }],
    detail: { hotspots: hotspots.length, chance: Math.round(worst.chance * 100), tiles: worst.tiles },
  });
}

/** The resource a growth block is about, if any. */
function resourceOfBlock(code: GrowthBlockCode): Resource | null {
  if (code === 'no_power' || code === 'power_shortage') return 'power';
  if (code === 'no_water' || code === 'water_shortage') return 'water';
  return null;
}

/**
 * Whether a building may wait for power or water for its next stage: a resource that stage needs is missing on its
 * tile, or the network has less to spare than the stage adds in place — the two checks of `canUpgrade` that give the
 * blocks `waitingOnlyFor` looks for. Cheap, so `canUpgrade` runs only for these (P2-13: ~2 ms on 128×128).
 */
function nextStageLacks(state: GameState, b: Building): boolean {
  const next = b.stage + 1;
  return RESOURCES.some((r) => stageRequires({ ...b, stage: next as BuildingStage }, r) && lacksFor(state, b, next, r));
}

/** The resource is missing on the tile of `b`, or its network (power: its grid) has less to spare than stage `next` adds. */
function lacksFor(state: GameState, b: Building, next: number, r: Resource): boolean {
  if (state.world[r][b.y * state.world.width + b.x] !== 1) return true;
  return spareCapacity(state, r, b) < extraConsumption([b], { ...b, stage: next as BuildingStage }, r, consumptionFactor(state, r));
}

/**
 * The resources stage `next` of a 1×1 with road access lacks by the rule (`upgradeBlocks`: the stage's
 * requirements and spare capacity for what it adds), the density aside. The cheap `lacksFor` filter first,
 * so the rule runs only for buildings that may lack one.
 */
function resourcesForNext(state: GameState, b: ZoneBuilding, next: number): Resource[] {
  if (!RESOURCES.some((r) => stageRequires({ ...b, stage: next as BuildingStage }, r) && lacksFor(state, b, next, r))) return [];
  const out: Resource[] = [];
  for (const block of upgradeBlocks(state, b, next)) {
    const r = resourceOfBlock(block.code);
    if (r && !out.includes(r)) out.push(r);
  }
  return out;
}

const RESOURCES: readonly Resource[] = ['power', 'water'];
const PRODUCER: Record<Resource, BuildTarget> = { power: DEFAULT_POWER_KIND, water: DEFAULT_WATER_KIND };

/** Buildings held back by power, water or their density, by what holds them (one pass, P2-D43, P2-D51). */
interface GrowthHolds {
  /** On the road network without the resource their own stage needs: they lose the stage (`checkRequirements`). */
  without: Record<Resource, Tally>;
  /** The same buildings, for their cause in the networks (P4-07). */
  withoutList: Record<Resource, ZoneBuilding[]>;
  /** 1×1 whose next stage waits for the resource alone (`waitingOnlyFor`: the monthly "Buildings need power"). */
  waiting: Record<Resource, Tally>;
  /**
   * Zoned empty lots with road access whose first building waits for the resource alone (`canSpawn`, proto-3
   * §7: no building without power), and the first of them (tile order).
   */
  lots: Record<Resource, { count: number; example: TileIndex | null }>;
  /** 1×1 at the top stage of their density whose next stage also lacks the resource: denser zoning alone cannot help. */
  denser: Record<Resource, Tally>;
  /** 1×1 at the top stage of their density with demand to grow and the power and water their next stage needs. */
  density: Tally;
  low: number;
  medium: number;
}

/**
 * Sorts the active R/C/I on the road network (buildings without a road are `no_road_access`):
 * - without the power or water of their own stage (stage 1 needs neither);
 * - 1×1 at stage 1–2 whose density does not allow the next stage, while their zone has demand to grow
 *   (`upgradeMinDemand`): `denser` for each resource the next stage lacks by the rule (one its own stage
 *   lacks already counts as `without`), else `density` — then raising the density is what they need;
 * - 1×1 whose density allows the next stage and that wait for nothing but a resource: `waiting`.
 */
function growthHolds(state: GameState): GrowthHolds {
  const tallies = (): Record<Resource, Tally> => ({ power: new Tally(), water: new Tally() });
  const holds: GrowthHolds = {
    without: tallies(),
    withoutList: { power: [], water: [] },
    waiting: tallies(),
    lots: { power: { count: 0, example: null }, water: { count: 0, example: null } },
    denser: tallies(),
    density: new Tally(),
    low: 0,
    medium: 0,
  };
  const min = BALANCE.growth.upgradeMinDemand;
  waitingLots(state, holds.lots);
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneBuilding(b) || !hasRoadAccess(state, b)) continue;
    const own: Resource[] = [];
    // Every stage needs power since proto-3 (P3-08), stage 2 and up water.
    for (const block of checkRequirements(state, b)) {
      const r = resourceOfBlock(block.code);
      if (r) {
        holds.without[r].add(state, b, 0, peopleOf(b));
        if (!own.includes(r)) holds.withoutList[r].push(b);
        own.push(r);
      }
    }
    if (isFarm(b) || b.stage >= topStage(b.kind)) continue;
    const next = b.stage + 1;
    if (densityBlock(state.world, b.kind, b, next)) {
      if (state.economy.demand[b.kind] < min) continue;
      const lacking = resourcesForNext(state, b, next);
      if (lacking.length > 0) {
        for (const r of lacking) if (!own.includes(r)) holds.denser[r].add(state, b, 0, peopleOf(b));
        continue;
      }
      holds.density.add(state, b, 1, 0);
      if (lowestDensity(state.world, b) === DensityCode.low) holds.low += 1;
      else holds.medium += 1;
    } else if (nextStageLacks(state, b)) {
      // One its own stage lacks already counts as `without` (stage 2 needs water since P3-08).
      const r = waitingOnlyFor(canUpgrade(state, b));
      if (r && !own.includes(r)) holds.waiting[r].add(state, b, 0, peopleOf(b));
    }
  }
  return holds;
}

/**
 * Zoned empty lots with road access whose first building waits for a resource alone (`canSpawn` blocks of one
 * resource, `waitingOnlyFor`). Cheap filter first: a lot whose power layer reads 1 in a grid with spare power
 * cannot wait for it.
 */
function waitingLots(state: GameState, lots: GrowthHolds['lots']): void {
  const { world } = state;
  const { zone, building, access, road } = world;
  for (let i = 0; i < zone.length; i++) {
    const z = zone[i];
    if (z !== ZoneType.R && z !== ZoneType.C && z !== ZoneType.I) continue;
    if (building[i] !== 0 || access[i] !== 1 || road[i] !== 0) continue;
    if (world.power[i] === 1 && gridSpare(state, gridAt(state, i)) >= 1) continue;
    const r = waitingOnlyFor(canSpawn(state, i));
    if (!r) continue;
    lots[r].count += 1;
    lots[r].example ??= i;
  }
}

/**
 * Power and water (P2-D43, P2-D51). For each resource one entry: R/C/I on the road network left without
 * what their stage needs (`checkRequirements`: the rule that takes their stage away after a few months),
 * 1×1 buildings whose upgrade waits for it alone (`waitingOnlyFor`: the monthly "Buildings need power"
 * hint) and 1×1 at the top stage of their density whose next stage lacks it too — a warning when somebody
 * is without, a note when only growth waits. Its fix is the plant or the pump; raising the density comes
 * after, as `density_limit`, once the resource is there. Then the power plants and pumps that do not work: a plant
 * or a pump without road access (P3-D22), a pump without power from its grid. Civic
 * buildings without power or water are `facility_not_working`; buildings without a road `no_road_access`.
 */
/** Whether a power grid with a working plant is short of demand: a rolling blackout somewhere (P4-01). */
function inBlackout(state: GameState): boolean {
  return state.stats.powerGrids.some((g) => g.supply > 0 && g.demand > g.supply);
}

/**
 * The problem of each cause in the networks (P4-07), and its fix. A city without a working plant and a rolling
 * blackout stay with `power_shortage`, whose title already names them ("Buildings without power", "Rolling
 * blackout"); a network without any pump and the lack of spare stay with `water_shortage`.
 */
const CAUSE_PROBLEMS: Readonly<Partial<Record<NetworkCause, { code: CityProblemCode; actions: ProblemAction[] }>>> = {
  no_power_reach: { code: 'no_power_reach', actions: [{ kind: 'build', target: 'power_line' }] },
  no_pipe_reach: { code: 'no_pipe_reach', actions: [{ kind: 'build', target: 'pipe' }] },
  water_radius_shrunk: { code: 'water_radius_shrunk', actions: [{ kind: 'build', target: DEFAULT_WATER_KIND }] },
  pump_polluted: { code: 'pump_polluted', actions: [{ kind: 'build', target: 'water_treatment' }] },
  pipe_broken: { code: 'pipe_broken', actions: [{ kind: 'funding', department: 'water' }, { kind: 'build', target: 'pipe' }] },
};

/**
 * The buildings left without power or water for a cause in the networks (P4-07): one entry per cause, its example the
 * place the fix goes (the gap a line would close, a polluted pump, a broken tile) or else the worst building; the
 * shortest gap and the lowest share of the pumps in `detail`. What is left — no spare, a network without a pump —
 * stays with `power_shortage` / `water_shortage`. Returns the entries and the buildings they took.
 */
function networkCauseProblems(state: GameState, r: Resource, list: readonly ZoneBuilding[]): { problems: CityProblem[]; taken: Set<number> } {
  const groups = new Map<NetworkCause, { tally: Tally; target: TileIndex | null; distance: number | null; share: number | null }>();
  const taken = new Set<number>();
  // One diagnosis per grid or network for the costly power route: the cause is the grid's, not the building's.
  const byGrid = new Map<number, NetworkDiagnosis | null>();
  for (const b of list) {
    let d: NetworkDiagnosis | null;
    if (r === 'power') {
      const g = gridAt(state, b.y * state.world.width + b.x);
      if (!byGrid.has(g)) byGrid.set(g, powerDiagnosis(state, b));
      d = byGrid.get(g)!;
    } else {
      d = waterDiagnosis(state, b);
    }
    if (!d || !CAUSE_PROBLEMS[d.cause]) continue;
    taken.add(b.id);
    let group = groups.get(d.cause);
    if (!group) {
      group = { tally: new Tally(), target: null, distance: null, share: null };
      groups.set(d.cause, group);
    }
    group.tally.add(state, b, 0, peopleOf(b));
    if (d.target !== null && (group.distance === null || (d.distance ?? Infinity) < group.distance)) {
      group.target = d.target;
      group.distance = d.distance;
    }
    if (d.share !== null) group.share = Math.min(group.share ?? 1, d.share);
    if (d.cause === 'no_pipe_reach' && d.distance !== null) group.distance = Math.min(group.distance ?? Infinity, d.distance);
  }
  const problems: CityProblem[] = [];
  for (const [cause, g] of groups) {
    const def = CAUSE_PROBLEMS[cause]!;
    // The fix's place, where the cause has one the player acts on: a gap for a line, a polluted pump, a broken tile.
    if (g.target !== null && (cause === 'no_power_reach' || cause === 'pump_polluted' || cause === 'pipe_broken')) g.tally.example = g.target;
    const detail: Record<string, number> = {};
    if (g.distance !== null) detail.distance = g.distance;
    if (g.share !== null) detail.share = Math.floor(g.share * 100);
    problems.push(problem({ code: def.code, severity: 'warning', tally: g.tally, actions: def.actions, detail }));
  }
  return { problems, taken };
}

function utilityProblems(state: GameState, holds: GrowthHolds): CityProblem[] {
  const out: CityProblem[] = [];
  const people: Record<Resource, number> = { power: 0, water: 0 };
  const { stats } = state;
  for (const r of RESOURCES) {
    // Buildings left without it for a cause in the networks get an entry of that cause (P4-07); the rest stay here.
    const causes = networkCauseProblems(state, r, holds.withoutList[r]);
    out.push(...causes.problems);
    for (const p of causes.problems) people[r] += p.affected;
    const off = new Tally();
    for (const b of holds.withoutList[r]) if (!causes.taken.has(b.id)) off.add(state, b, 0, peopleOf(b));
    const wait = holds.waiting[r];
    const dense = holds.denser[r];
    const lots = holds.lots[r];
    if (off.count === 0 && wait.count === 0 && dense.count === 0 && lots.count === 0) continue;
    const supply = r === 'power' ? stats.powerSupply : stats.waterSupply;
    const demand = r === 'power' ? stats.powerDemand : stats.waterDemand;
    // The three groups never share a building: `waiting` and `denser` split on the density, both skip `without`.
    const tally = new Tally();
    tally.affected = off.affected + wait.affected + dense.affected;
    tally.count = off.count + wait.count + dense.count;
    tally.amount = Math.max(0, demand - supply);
    tally.example = off.example ?? wait.example ?? dense.example ?? lots.example;
    people[r] += tally.affected;
    out.push(
      problem({
        code: r === 'power' ? 'power_shortage' : 'water_shortage',
        severity: off.count > 0 ? 'warning' : 'info',
        tally,
        actions: [{ kind: 'build', target: PRODUCER[r] }],
        detail: { without: off.count, waiting: wait.count, denser: dense.count, lots: lots.count, supply, demand, blackout: r === 'power' && inBlackout(state) ? 1 : 0 },
      }),
    );
  }

  const stopped: Record<'no_road' | 'no_power' | 'unfunded' | 'worn_out' | 'polluted', Building[]> = { no_road: [], no_power: [], unfunded: [], worn_out: [], polluted: [] };
  const water = waterPollutionField(state);
  for (const b of state.buildings) {
    const makes = producesFor(b.kind);
    if (b.state !== 'active' || makes === null) continue;
    // At the end of its life it gives nothing whatever else it has (P4-03): replace it.
    if (wornOut(b)) stopped.worn_out.push(b);
    else if (!hasRoadAccess(state, b)) stopped.no_road.push(b);
    else if (makes === 'water' && !hasResource(state.world, b, 'power')) stopped.no_power.push(b);
    // Water too dirty under a pump or tower (> 512, P4-04): it pumps nothing until a treatment plant cleans it.
    else if (makes === 'water' && pumpPolluted(water, state.world.width, b)) stopped.polluted.push(b);
    // A power plant at 0 % of its own funding makes nothing (P3-10, AP-17).
    else if (producerSupply(state, b, makes) === 0) stopped.unfunded.push(b);
  }
  for (const reason of ['no_road', 'no_power', 'unfunded', 'worn_out', 'polluted'] as const) {
    const list = stopped[reason];
    if (list.length === 0) continue;
    const plants = list.filter((b) => producesFor(b.kind) === 'power').length;
    const pumps = list.length - plants;
    const tally = new Tally();
    // The people short of what these would give: power for plants, water for pumps.
    tally.affected = (plants > 0 ? people.power : 0) + (pumps > 0 ? people.water : 0);
    tally.count = list.length;
    tally.example = list[0]!.y * state.world.width + list[0]!.x;
    const actions: ProblemAction[] =
      reason === 'unfunded' ? [{ kind: 'budget', tab: 'overview' }]
      : reason === 'worn_out' ? [{ kind: 'build', target: plants > 0 ? DEFAULT_POWER_KIND : DEFAULT_WATER_KIND }]
      : reason === 'polluted' ? [{ kind: 'build', target: 'water_treatment' }]
      : [{ kind: 'build', target: reason === 'no_road' ? 'road' : DEFAULT_POWER_KIND }];
    out.push(problem({ code: 'utility_not_working', severity: 'warning', reason, tally, actions, detail: { plants, pumps } }));
  }
  return out;
}

function wasteProblems(state: GameState): CityProblem[] {
  const caps = wasteCapacities(state);
  // Generation after the ordinances and recycling (P3-09: recycling lowers what is made, it takes nothing).
  const generation = cityGenerationMilli(state) / BALANCE.waste.fixedPoint;
  const capacity = caps.intake + caps.incineration;
  const plantsWorking = wastePlants(state).some((p) => p.working && burnsWaste(p.b.kind));
  const street = new Tally();
  for (const b of state.buildings) {
    if (!isZoneKey(b.kind) || b.waste <= FREE || !hasRoadAccess(state, b)) continue;
    street.add(state, b, b.waste, b.waste);
  }
  for (const pile of state.waste.street) if (pile.amount > FREE && state.world.access[pile.tile] === 1) street.amount += pile.amount;
  const detail = {
    capacity,
    generation: Math.round(generation),
    tiles: caps.landfillTiles,
    free: caps.landfillFree,
    noRoad: caps.landfillNoRoad,
    noRoadIntake: caps.landfillNoRoadIntake,
  };
  const out: CityProblem[] = [];
  if (street.count > 0 || street.amount > 0) {
    const landfill: ProblemAction = { kind: 'build', target: 'landfill' };
    const burn: ProblemAction = { kind: 'build', target: 'waste_to_energy' };
    const recycle: ProblemAction = { kind: 'build', target: 'recycling_center' };
    const funding = state.economy.funding.waste;
    let code: CityProblemCode;
    let actions: ProblemAction[];
    if (funding === 0) {
      code = 'waste_unfunded';
      actions = [{ kind: 'funding', department: 'waste' }];
    } else if (caps.landfillTiles === 0 && !plantsWorking) {
      code = 'waste_no_handling';
      actions = [landfill, burn, recycle];
    } else if (caps.landfillTiles > 0 && caps.landfillFree === 0) {
      code = 'waste_landfill_full';
      actions = [landfill, burn];
    } else {
      code = 'waste_capacity';
      // Landfill tiles without a road take nothing: a road to them is the cheapest intake (P2-D43).
      const road: ProblemAction[] = caps.landfillNoRoad > 0 ? [{ kind: 'build', target: 'road' }] : [];
      actions = [...road, ...(funding < 100 ? [{ kind: 'funding', department: 'waste' } as const] : []), landfill, burn, recycle];
    }
    out.push(problem({ code, severity: 'warning', tally: street, actions, detail }));
  } else if (caps.landfillTiles > 0) {
    // Room for fewer months than the warning horizon at what the landfills take now.
    const intoLandfills = Math.max(0, generation - caps.incineration);
    const months = intoLandfills > 0 ? Math.floor(caps.landfillFree / intoLandfills) : Infinity;
    if (months < LANDFILL_WARN_MONTHS) {
      const actions: ProblemAction[] = [{ kind: 'build', target: 'landfill' }];
      out.push(problem({ code: 'landfill_filling', severity: 'info', actions, amount: caps.landfillFree, count: caps.landfillTiles, detail: { ...detail, months } }));
    }
  }
  return out;
}

/**
 * Active 1×1 R/C/I on the road network at the top stage their density allows, while their zone has demand
 * to grow and their next stage has the power and water it needs: raising the density is their fix. Those
 * whose next stage lacks power or water are counted under that resource instead (P2-D51).
 */
function densityProblem(state: GameState, holds: GrowthHolds): CityProblem | null {
  const tally = holds.density;
  if (tally.count === 0) return null;
  return problem({ code: 'density_limit', severity: 'info', tally, actions: [{ kind: 'build', target: 'density' }], detail: { low: holds.low, medium: holds.medium } });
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
    'loan_unaffordable',
    'department_strike',
    'fire_hotspot',
    'facility_not_working',
    'utility_not_working',
    'power_shortage',
    'water_shortage',
    'service_over_capacity',
    'service_out_of_range',
    'service_missing',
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

const SERVICE_GAP_CODES: readonly CityProblemCode[] = ['service_over_capacity', 'service_out_of_range', 'service_missing'];

/**
 * A service gap of a town below the penalty ramp (or at the start of the v1 transition): it costs
 * nothing yet, so the summary lists it last, apart from the causes that hold the city back now.
 */
export function isServiceNote(p: Pick<CityProblem, 'code' | 'severity'>): boolean {
  return p.severity === 'info' && SERVICE_GAP_CODES.includes(p.code);
}

/** The street waste causes: one at a time, by what keeps the waste on the streets now. */
const STREET_WASTE_CODES: readonly CityProblemCode[] = ['waste_unfunded', 'waste_no_handling', 'waste_landfill_full', 'waste_capacity'];

/**
 * Which cause an entry is, across rankings of a changing city (City issues follows a fix, UX review
 * Low 1): its code, service and reason, except that the codes of one cause's phases share a key —
 * `service_missing` turns into `service_out_of_range` once the city has a facility of the service (built
 * or being built), the street waste codes replace each other as funding, landfills and plants
 * change, and a forecast below zero is `loan_unaffordable` while the loan payments are what take it there
 * (P3-14). A ranking has at most one entry per key.
 */
export function causeKey(p: Pick<CityProblem, 'code' | 'service' | 'reason'>): string {
  const code =
    p.code === 'service_missing' ? 'service_out_of_range'
    : STREET_WASTE_CODES.includes(p.code) ? 'street_waste'
    : p.code === 'loan_unaffordable' ? 'forecast_deficit'
    : p.code;
  return `${code}:${p.service ?? '-'}:${p.reason ?? '-'}`;
}

/** Urgency tier of a district cause: critical, warning, other notes (they hold growth back), service notes. */
function tierOf(p: CityProblem): number {
  if (p.severity === 'critical') return 0;
  if (p.severity === 'warning') return 1;
  return isServiceNote(p) ? 3 : 2;
}

/**
 * Every current problem of the city: city-wide first (funds, forecast, transition), then the district
 * causes by urgency (critical, warning, notes, service gaps that cost nothing yet), within a tier by
 * residents and jobs affected, then by buildings, then by a fixed code order and service.
 */
export function cityProblems(state: GameState, ctx: DiagnosticsContext): CityProblem[] {
  const stopped: Stopped[] = [];
  for (const f of state.buildings) {
    if (!isCivicKind(f.kind)) continue;
    const status = facilityStatus(state, f);
    if (status !== 'working' && status !== 'construction') stopped.push({ f, kind: f.kind, reason: status });
  }
  const byReason = new Map<StoppedReason, Tally>(STOPPED_REASONS.map((r) => [r, new Tally()]));
  const holds = growthHolds(state);
  const districts = [
    ...strikeProblems(state, ctx),
    ...serviceProblems(state, ctx, stopped, byReason),
    ...stoppedProblems(state, stopped, byReason),
    ...utilityProblems(state, holds),
    ...wasteProblems(state),
  ];
  const density = densityProblem(state, holds);
  if (density) districts.push(density);
  const road = noRoadProblem(state);
  if (road) districts.push(road);
  const hot = hotspotProblem(state, ctx);
  if (hot) districts.push(hot);
  districts.sort(
    (a, b) =>
      tierOf(a) - tierOf(b) ||
      b.affected - a.affected ||
      b.count - a.count ||
      codeRank(a.code) - codeRank(b.code) ||
      SERVICE_KINDS.indexOf(a.service ?? 'police') - SERVICE_KINDS.indexOf(b.service ?? 'police'),
  );
  return [...cityWideProblems(state), ...districts];
}
