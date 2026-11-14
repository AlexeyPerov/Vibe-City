// PLAN §6 balance targets of proto-2, measured seed by seed (P2-12). The `reasonable` autoplayer plays
// 64×64 maps with taxes 7% for 15 years; paired scenarios branch its city through the save format (a
// round trip, so a branch continues exactly like the city would) and change one thing with ordinary
// commands: department funding, waste collection, water supply, extra facilities and a loan, a park,
// density. Every number is a pure function of the seed. The console run prints the report
// (`npm run sim -- --targets`), the scenario tests assert it (tools/balance-proto2.scenario.test.ts).

import { BALANCE } from '../src/core/config/balance.ts';
import { placeableSpec, serviceBuildingKind } from '../src/core/config/civic.ts';
import { massReportIssue, monthReportIssue } from '../src/core/contracts.ts';
import { hashState } from '../src/core/hash.ts';
import { adaptationMonthsLeft, adaptationScale } from '../src/core/sim/adaptation.ts';
import { departmentEffect, withFunding } from '../src/core/sim/departments.ts';
import { diagnosticsContext } from '../src/core/sim/diagnostics.ts';
import { forecast } from '../src/core/sim/forecast.ts';
import { parkEffectAt } from '../src/core/sim/parks.ts';
import { allocateService, cityCoverage } from '../src/core/sim/services.ts';
import type { GameState } from '../src/core/state.ts';
import { RoadType, SERVICE_KINDS, ZoneType, type CivicKind, type ServiceKind, type TileCoord, type TileRect } from '../src/core/types.ts';
import { getBuilding, type Building } from '../src/core/world/buildings.ts';
import { CityAlerts } from '../src/game/city-alerts.ts';
import { deserialize, parseSaveText, saveFileText, serialize } from '../src/persistence/format.ts';
import { Autoplayer, type MonthRecord, type Strategy, type StrategyContext } from './autoplayer.ts';
import { createStrategy } from './strategies/index.ts';
import { blockStreets, createLayout, rectTiles, type Block } from './strategies/layout.ts';

export const TARGET_SEEDS = [1, 2, 3, 4, 5] as const;
/** Years of the main run: the growth targets end at year 15. */
export const TARGET_YEARS = 15;
/** The mature city: years 8–12, i.e. the records of months 85..144. */
export const MATURE = { from: 84, to: 144 } as const;
/** Month (records played) where the scenarios branch off the main run. */
export const BRANCH = { funding: 120, waste: 120, frozen: 144, park: 72 } as const;

const SAVED_AT = '2000-01-01T00:00:00.000Z';

// ---------------------------------------------------------------- helpers

/** A copy of the city through the save format (what save + load would give). */
export function copyCity(state: GameState): GameState {
  return deserialize(parseSaveText(saveFileText(serialize(state, SAVED_AT))));
}

/** Commands at given months after the branch (0: before the first month of the branch is played). */
export class ScriptStrategy implements Strategy {
  readonly name = 'script';
  readonly description = 'scenario commands at given months, otherwise nothing (no zoning: a frozen city)';
  readonly decideEveryMonths = 1;
  readonly #steps: ReadonlyMap<number, (ctx: StrategyContext) => void>;
  #start = 0;

  constructor(steps: Record<number, (ctx: StrategyContext) => void> = {}) {
    this.#steps = new Map(Object.entries(steps).map(([k, f]) => [Number(k), f]));
  }

  start(ctx: StrategyContext): void {
    this.#start = ctx.month;
  }

  decide(ctx: StrategyContext): void {
    this.#steps.get(ctx.month - this.#start)?.(ctx);
  }
}

/** A branch of `state` (a copy) played by a script. */
export function branch(state: GameState, steps: Record<number, (ctx: StrategyContext) => void> = {}): Autoplayer {
  return new Autoplayer({ seed: state.meta.seed, state: copyCity(state), strategy: new ScriptStrategy(steps) });
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function round(x: number, digits = 1): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

/** Every condition holds. */
function allOf(conditions: boolean[]): boolean {
  return conditions.every(Boolean);
}

/** The reasonable city of a seed: its 15 years and copies of the city at the branch months. */
interface MainRun {
  player: Autoplayer;
  states: Map<number, GameState>;
  /** First month from `BRANCH.park` with `PARK_FUNDS` (null: never). */
  parkMonth: number | null;
}

/** Two plazas and the streets of their block, with some spare. */
const PARK_FUNDS = 2 * placeableSpec('plaza').cost + 800;
const PARK_KEY = -1;

const mainRuns = new Map<number, MainRun>();

/** The 15-year reasonable run of `seed` (cached: a pure function of the seed). */
function mainRun(seed: number): MainRun {
  let run = mainRuns.get(seed);
  if (!run) {
    const player = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
    const states = new Map<number, GameState>();
    const marks = new Set<number>(Object.values(BRANCH));
    let parkMonth: number | null = null;
    for (let m = 1; m <= TARGET_YEARS * 12; m++) {
      player.runMonths(1);
      if (marks.has(m)) states.set(m, copyCity(player.state));
      // The park scenario starts once the city can pay for its plazas (and their streets).
      if (parkMonth === null && m >= BRANCH.park && player.state.economy.funds >= PARK_FUNDS) {
        parkMonth = m;
        states.set(PARK_KEY, copyCity(player.state));
      }
    }
    run = { player, states, parkMonth };
    mainRuns.set(seed, run);
  }
  return run;
}

export function reasonableRun(seed: number): Autoplayer {
  return mainRun(seed).player;
}

/** A copy of the main city right after `month` records (one of the `BRANCH` months). */
export function stateAt(seed: number, month: number): GameState {
  const s = mainRun(seed).states.get(month);
  if (!s) throw new Error(`stateAt: month ${month} is not a branch month`);
  return s;
}

// ---------------------------------------------------------------- growth and the mature city

export interface GrowthResult {
  /** Records (months played) when the city first had 5 000 / 10 000 residents; null: not within the run. */
  month5000: number | null;
  month10000: number | null;
  /** Service facilities (any status) when the city first had 1 000 residents. */
  facilitiesAt1000: number;
  population: { y5: number; y10: number; y15: number };
  ok: boolean;
}

export function growthOf(months: readonly MonthRecord[]): GrowthResult {
  const first = (p: number): number | null => {
    const i = months.findIndex((m) => m.population >= p);
    return i < 0 ? null : i + 1;
  };
  const at1000 = months.find((m) => m.population >= 1000);
  const facilitiesAt1000 = at1000 ? SERVICE_KINDS.reduce((n, s) => n + at1000.facilities[s], 0) : 0;
  const month5000 = first(5000);
  const month10000 = first(10000);
  const pop = (y: number): number => months[y * 12 - 1]?.population ?? 0;
  return {
    month5000,
    month10000,
    facilitiesAt1000,
    population: { y5: pop(5), y10: pop(10), y15: pop(15) },
    ok: allOf([month5000 !== null && month5000 <= 120, month10000 !== null && month10000 <= 180, facilitiesAt1000 < 4]),
  };
}

export interface MatureResult {
  avgPopulation: number;
  /** Mean monthly coverage of each service over years 8–12, and the lowest month. */
  coverage: Record<ServiceKind, number>;
  coverageMin: Record<ServiceKind, number>;
  taxes: number;
  operatingExpenses: number;
  operatingNet: number;
  /** Σ operating result / Σ taxes over the 60 months (interest, upkeep and funding in; one-offs and loans out). */
  surplusShare: number;
  /** Shown apart (cash flow): one-off spending, loans received, principal repaid, total change of funds. */
  capital: number;
  loanDraws: number;
  principal: number;
  cashflow: number;
  ok: boolean;
}

export function matureOf(months: readonly MonthRecord[]): MatureResult {
  const span = months.slice(MATURE.from, MATURE.to);
  const per = <T>(f: (s: ServiceKind) => T): Record<ServiceKind, T> => Object.fromEntries(SERVICE_KINDS.map((s) => [s, f(s)])) as Record<ServiceKind, T>;
  const sum = (f: (m: MonthRecord) => number): number => span.reduce((a, m) => a + f(m), 0);
  const coverage = per((s) => round(mean(span.map((m) => m.coverage[s])), 3));
  const taxes = sum((m) => m.income);
  const operatingNet = sum((m) => m.net);
  const surplusShare = taxes > 0 ? operatingNet / taxes : 0;
  const avgPopulation = Math.round(mean(span.map((m) => m.population)));
  return {
    avgPopulation,
    coverage,
    coverageMin: per((s) => Math.min(...span.map((m) => m.coverage[s]))),
    taxes,
    operatingExpenses: sum((m) => m.expenses),
    operatingNet,
    surplusShare: round(surplusShare, 4),
    capital: sum((m) => m.capital),
    loanDraws: sum((m) => m.loanDraws),
    principal: sum((m) => m.principal),
    cashflow: sum((m) => m.cashflow),
    ok: allOf([
      span.length === MATURE.to - MATURE.from,
      avgPopulation >= 5000,
      SERVICE_KINDS.every((s) => coverage[s] >= 0.8),
      surplusShare >= 0.05 && surplusShare <= 0.25,
    ]),
  };
}

// ---------------------------------------------------------------- funding 0 / 50 / 100

/** The indicator a service department moves, and whether higher is worse. */
const INDICATOR: Record<ServiceKind, { key: 'crime' | 'fireRisk' | 'education' | 'health'; worseUp: boolean }> = {
  police: { key: 'crime', worseUp: true },
  fire: { key: 'fireRisk', worseUp: true },
  education: { key: 'education', worseUp: false },
  health: { key: 'health', worseUp: false },
};

export interface FundingResult {
  department: ServiceKind;
  /** Department capacity (`departmentEffect`) at 100 / 50 / 0% at the branch. */
  capacity: [number, number, number];
  /** Mean monthly line of the department over the 12 months at 100 / 50 / 0%. */
  upkeep: [number, number, number];
  indicator: string;
  /** The indicator at the branch, after 12 months at 100 / 50 / 0%, and 12 months after 0% went back to 100%. */
  start: number;
  after12: [number, number, number];
  restored: number;
  ok: boolean;
}

export function fundingScenario(seed: number, department: ServiceKind): FundingResult {
  const base = stateAt(seed, BRANCH.funding);
  const { key, worseUp } = INDICATOR[department];
  const levels = [100, 50, 0] as const;
  const capacity = levels.map((l) => departmentEffect(base, department, l).capacity ?? 0) as [number, number, number];
  const runs = levels.map((level) => {
    const p = branch(base, {
      0: (ctx) => ctx.dispatch({ type: 'setFunding', department, level }),
      12: (ctx) => ctx.dispatch({ type: 'setFunding', department, level: 100 }),
    });
    p.runMonths(level === 0 ? 24 : 12);
    return p.months;
  });
  const startValue = reasonableRun(seed).months[BRANCH.funding - 1]![key];
  const after12 = runs.map((m) => m[11]![key]) as [number, number, number];
  const upkeep = runs.map((m) => Math.round(mean(m.slice(0, 12).map((r) => r.expenseLines[department])))) as [number, number, number];
  const restored = runs[2]![23]![key];
  const worse = (a: number, b: number): boolean => (worseUp ? a > b : a < b);
  return {
    department,
    capacity,
    upkeep,
    indicator: key,
    start: startValue,
    after12,
    restored,
    ok: allOf([
      capacity[2] === 0 && capacity[1] > 0 && capacity[1] < capacity[0],
      upkeep[2] < upkeep[1] && upkeep[1] < upkeep[0],
      // Worse at 0% than at 100% after 12 months (at least a point), and back the other way after restoring.
      worse(after12[2], after12[0]) && Math.abs(after12[2] - after12[0]) >= 1,
      worse(after12[2], restored) && Math.abs(after12[2] - restored) >= 1,
    ]),
  };
}

// ---------------------------------------------------------------- waste: mature, overload, recovery

export interface WasteResult {
  /** Years 8–12 of the main run: the most unprocessed street waste of a month, and street waste at both ends. */
  matureUnprocessedMax: number;
  matureStreet: [number, number];
  /** Branch at the end of year 10: waste funding 25% for 6 months, then 100% for 12. */
  street: { start: number; overloadEnd: number; recovered: number };
  overloadGrows: boolean;
  ok: boolean;
}

export function wasteScenario(seed: number): WasteResult {
  const main = reasonableRun(seed).months;
  const span = main.slice(MATURE.from, MATURE.to);
  const unprocessedMax = Math.max(...span.map((m) => m.waste?.unprocessed ?? 0));
  const matureStreet: [number, number] = [span[0]!.waste?.street ?? 0, span.at(-1)!.waste?.street ?? 0];
  const base = stateAt(seed, BRANCH.waste);
  const p = branch(base, {
    0: (ctx) => ctx.dispatch({ type: 'setFunding', department: 'waste', level: 25 }),
    6: (ctx) => ctx.dispatch({ type: 'setFunding', department: 'waste', level: 100 }),
  });
  p.runMonths(18);
  const street = (i: number): number => p.months[i]!.waste?.street ?? 0;
  const overload = p.months.slice(0, 6).map((m) => m.waste?.street ?? 0);
  const overloadGrows = overload.every((v, i) => i === 0 || v > overload[i - 1]!);
  const start = main[BRANCH.waste - 1]!.waste?.street ?? 0;
  const result = { start, overloadEnd: street(5), recovered: street(17) };
  return {
    matureUnprocessedMax: unprocessedMax,
    matureStreet,
    street: result,
    overloadGrows,
    ok: allOf([unprocessedMax === 0, matureStreet[1] <= matureStreet[0], overloadGrows, result.overloadEnd > start, result.recovered < result.overloadEnd / 4]),
  };
}

// ---------------------------------------------------------------- frozen city: overspending and fixes

/** The main city frozen at the end of year 12 (no more zoning) and played a year: it saves up. */
const frozen = new Map<number, { state: GameState; last: MonthRecord }>();
function frozenRun(seed: number): { state: GameState; last: MonthRecord } {
  let f = frozen.get(seed);
  if (!f) {
    const p = branch(stateAt(seed, BRANCH.frozen));
    p.runMonths(12);
    f = { state: copyCity(p.state), last: p.months.at(-1)! };
    frozen.set(seed, f);
  }
  return f;
}

export function frozenCity(seed: number): GameState {
  return frozenRun(seed).state;
}

/**
 * The frozen city two more years on (three without zoning): the overspending scenario starts from it.
 * A year after the last zoning a city may still grow by upgrades ~1% a month, enough to grow out of a
 * deficit of a few percent of its taxes within months; after three years growth has settled and the
 * city has saved up enough to overbuild at once (P2-D56).
 */
const settled = new Map<number, GameState>();
export function settledCity(seed: number): GameState {
  let s = settled.get(seed);
  if (!s) {
    const p = branch(frozenCity(seed));
    p.runMonths(OVERSPEND_SAVING_MONTHS);
    s = copyCity(p.state);
    settled.set(seed, s);
  }
  return s;
}

/** Free 2×2 slots on unzoned, unbuilt land next to roads of the city (row by row). */
function freeSlots(state: GameState, limit: number): TileCoord[] {
  const { world } = state;
  const out: TileCoord[] = [];
  const taken = new Set<number>();
  const free = (i: number): boolean => world.road[i] === RoadType.None && world.building[i] === 0 && world.zone[i] === ZoneType.None && !taken.has(i);
  for (let y = 1; y + 1 < world.height && out.length < limit; y++) {
    for (let x = 1; x + 1 < world.width && out.length < limit; x++) {
      const tiles = [0, 1, world.width, world.width + 1].map((d) => y * world.width + x + d);
      if (!tiles.every(free)) continue;
      if (!tiles.some((i) => world.access[i] === 1)) continue;
      for (const i of tiles) taken.add(i);
      out.push({ x, y });
    }
  }
  return out;
}

/** Facilities the overspending player adds, in turn (the costly ones first). */
const EXTRA_KINDS: readonly CivicKind[] = ['hospital', 'school', 'police_station', 'fire_station'];

export interface OverspendFix {
  name: string;
  /** Monthly cash flow the no-growth forecast gives right after the fix (taxes − upkeep − interest − principal). */
  forecastCashflow: number;
  meanCashflow: number;
  last3: number[];
  population: number;
  loanDraws: number;
  /** Cash flow ≥ 0 in the last three months and in the no-growth forecast, with no new loan. */
  restores: boolean;
}

export interface OverspendResult {
  /** Facilities added, months it took, and whether the loan was taken then (false: one was outstanding). */
  extra: number;
  months: number;
  loanTaken: boolean;
  /** Cash flow of the 6 months after the overspending ended (all negative is the point). */
  negativeMonths: number;
  cashflow6: number[];
  /**
   * 12 months after: no fix, funding of the overbuilt departments cut to what coverage needs, the extras
   * demolished (refused while funds are below the demolition price), taxes +2 points.
   */
  fixes: OverspendFix[];
  populationAtFix: number;
  ok: boolean;
}

/**
 * Settled frozen city (`settledCity`: three years without zoning) overbuilds: month after month it
 * takes the one loan if there is none and adds duplicate facilities in free slots as far as its money
 * goes, until the no-growth forecast's monthly cash flow is below −`OVERSPEND_SHARE` of its taxes. The
 * next 6 months are watched; then four branches for 12 months: no fix, funding of the overbuilt
 * departments cut to what their coverage needs, the extra facilities demolished, taxes raised. At least two fixes must improve the cash flow
 * and one must bring it to ≥ 0 (last three months and the no-growth forecast) with no new loan.
 */
export function overspendScenario(seed: number): OverspendResult {
  const city = settledCity(seed);
  const extras: { x: number; y: number; kind: CivicKind }[] = [];
  let loanTaken = false;
  let overspentAt: number | null = null;
  let month = 0;
  const coverageBefore = Object.fromEntries(SERVICE_KINDS.map((s) => [s, cityCoverage(allocateService(city, s))])) as Record<ServiceKind, number>;
  const overspend = (ctx: StrategyContext): void => {
    const k = month++;
    if (overspentAt !== null) return;
    for (;;) {
      if (forecastCashflow(ctx.state) < -OVERSPEND_SHARE * forecast(ctx.state, 1).months[0]!.taxes) {
        overspentAt = k;
        return;
      }
      if (!ctx.state.economy.loan) loanTaken = ctx.dispatch({ type: 'takeLoan' }).ok || loanTaken;
      const kind = EXTRA_KINDS[extras.length % EXTRA_KINDS.length]!;
      const slot = freeSlots(ctx.state, 1)[0];
      if (!slot || ctx.state.economy.funds < placeableSpec(kind).cost) return;
      if (!ctx.dispatch({ type: 'placeBuilding', kind, x: slot.x, y: slot.y }).ok) return;
      extras.push({ ...slot, kind });
    }
  };
  const steps: Record<number, (ctx: StrategyContext) => void> = {};
  for (let k = 0; k < MAX_OVERSPEND_MONTHS; k++) steps[k] = overspend;
  const p = branch(city, steps);
  while (overspentAt === null && p.months.length < MAX_OVERSPEND_MONTHS) p.runMonths(1);
  if (overspentAt === null) throw new Error(`overspend scenario: seed ${seed} never overspent`);
  const from: number = overspentAt;
  p.runMonths(from + 1 + 6 - p.months.length);
  const cashflow6 = p.months.slice(from + 1, from + 7).map((m) => m.cashflow);
  const atFix = p.state;
  const populationAtFix = atFix.stats.population;
  const departments = [...new Set(extras.map((e) => serviceOf(e.kind)))];
  const cutFunding = (ctx: StrategyContext): void => {
    const { step } = BALANCE.funding;
    for (const s of departments) {
      let level = 100;
      while (level - step > 0 && cityCoverage(allocateService(withFunding(ctx.state, s, level - step), s)) >= Math.min(0.85, coverageBefore[s])) level -= step;
      ctx.dispatch({ type: 'setFunding', department: s, level });
    }
  };
  const demolish = (ctx: StrategyContext): void => {
    for (const e of extras) ctx.dispatch({ type: 'bulldoze', rect: { x: e.x, y: e.y, w: 2, h: 2 } });
  };
  const raiseTaxes = (ctx: StrategyContext): void => {
    for (const zone of ['R', 'C', 'I'] as const) ctx.dispatch({ type: 'setTaxRate', zone, rate: ctx.state.economy.taxRates[zone] + FIX_TAX_STEP });
  };
  const fixes = (
    [
      ['none', () => {}],
      ['funding', cutFunding],
      ['demolish', demolish],
      ['taxes', raiseTaxes],
    ] as [string, (ctx: StrategyContext) => void][]
  ).map(([name, fix]): OverspendFix => {
    let after = 0;
    const f = branch(atFix, {
      0: (ctx) => {
        fix(ctx);
        after = forecastCashflow(ctx.state);
      },
    });
    f.runMonths(12);
    const last3 = f.months.slice(-3).map((m) => m.cashflow);
    const loanDraws = f.months.reduce((a, m) => a + m.loanDraws, 0);
    return {
      name,
      forecastCashflow: after,
      meanCashflow: Math.round(mean(f.months.map((m) => m.cashflow))),
      last3,
      population: f.state.stats.population,
      loanDraws,
      restores: after >= 0 && last3.every((c) => c >= 0) && loanDraws === 0,
    };
  });
  const [none, ...cures] = fixes as [OverspendFix, ...OverspendFix[]];
  const negativeMonths = cashflow6.filter((c) => c < 0).length;
  return {
    extra: extras.length,
    months: from,
    loanTaken,
    negativeMonths,
    cashflow6,
    fixes,
    populationAtFix,
    ok: allOf([
      negativeMonths === 6,
      !none.restores,
      cures.filter((f) => f.meanCashflow > none.meanCashflow).length >= 2,
      cures.some((f) => f.restores),
    ]),
  };
}

/** The no-growth forecast's cash flow of the next month: taxes − operating expenses (interest in) − principal. */
function forecastCashflow(state: GameState): number {
  const f = forecast(state, 1).months[0]!;
  return f.taxes - f.operatingExpenses - f.principal;
}

/** Percentage points the tax fix adds to every zone (7% → 9%). */
const FIX_TAX_STEP = 2;

/** Months the frozen city saves up beyond its first year before it overspends (`settledCity`). */
const OVERSPEND_SAVING_MONTHS = 24;

/** The overspending player gives up after this many months (a city that cannot overspend fails the scenario). */
const MAX_OVERSPEND_MONTHS = 36;

/** A no-growth forecast cash flow below this share of the taxes counts as overspent. */
const OVERSPEND_SHARE = 0.03;

function serviceOf(kind: CivicKind): ServiceKind {
  const s = SERVICE_KINDS.find((k) => serviceBuildingKind(k) === kind);
  if (!s) throw new Error(`${kind} is not a service building`);
  return s;
}

// ---------------------------------------------------------------- water outage and recovery

export interface OutageResult {
  pumps: number;
  /** Working service facilities and police coverage before, after 3 months without water, and 6 months after the pumps return. */
  working: [number, number, number];
  policeCoverage: [number, number, number];
  crime: [number, number, number];
  ok: boolean;
}

/** Frozen city: every water pump bulldozed; after 3 months the pumps are built again where they stood. */
export function outageScenario(seed: number): OutageResult {
  const city = frozenCity(seed);
  const pumps = city.buildings.filter((b) => b.kind === 'water_pump').map((b) => ({ x: b.x, y: b.y }));
  const p = branch(city, {
    0: (ctx) => {
      for (const t of pumps) ctx.dispatch({ type: 'bulldoze', rect: { x: t.x, y: t.y, w: 1, h: 1 } });
    },
    3: (ctx) => {
      for (const t of pumps) ctx.dispatch({ type: 'placeBuilding', kind: 'water_pump', x: t.x, y: t.y });
    },
  });
  const before = p.months.length;
  p.runMonths(9);
  const working = (m: MonthRecord): number => SERVICE_KINDS.reduce((n, s) => n + m.working[s], 0);
  const start = frozenRun(seed).last;
  const outage = p.months[before + 2]!;
  const back = p.months[before + 8]!;
  const result: OutageResult = {
    pumps: pumps.length,
    working: [working(start), working(outage), working(back)],
    policeCoverage: [start.coverage.police, outage.coverage.police, back.coverage.police],
    crime: [start.crime, outage.crime, back.crime],
    ok: false,
  };
  result.ok = allOf([
    result.working[1] === 0,
    result.working[2] === result.working[0],
    result.policeCoverage[1] === 0 && result.policeCoverage[2] >= 0.8 * result.policeCoverage[0],
    result.crime[1] > result.crime[0] && result.crime[2] < result.crime[1],
  ]);
  return result;
}

// ---------------------------------------------------------------- park and density

export interface ParkResult {
  /** Month of the main run the scenario branches at (the first from year 6 with money for the plazas). */
  month: number;
  /** R lots of the block next to the park. */
  lots: number;
  /** Mean desirability of the block's R lots and its residents after 24 months, with and without the park. */
  desirability: [number, number];
  /** Mean park term of the block's lots in the park branch (desirability points). */
  parkTerm: number;
  residents: [number, number];
  /** Upgrades of the block's buildings by month in the park branch, and its buildings: growth stays gradual. */
  upgradesByMonth: number[];
  buildings: number;
  /** Buildings of the block above its density's stage limit that were not there at the branch (must be 0). */
  overCap: number;
  ok: boolean;
}

/**
 * At the end of year 6: the free block with the most R lots next to it (across one street); both
 * branches build the free block's streets and set that R block to `medium` (stage 2 at most); one also
 * places two plazas in the free block. Desirability and residents of the R block after 24 months are
 * compared, and no building there passes stage 2 in either branch.
 */
export function parkScenario(seed: number): ParkResult {
  const run = mainRun(seed);
  const base = run.states.get(PARK_KEY);
  if (!base) throw new Error(`park scenario: seed ${seed} never had ${PARK_FUNDS} for the plazas`);
  const layout = createLayout(base.world);
  const { world } = base;
  const at = (t: TileCoord): number => t.y * world.width + t.x;
  const isFree = (rect: TileRect): boolean =>
    rectTiles(rect).every((t) => world.zone[at(t)] === ZoneType.None && world.building[at(t)] === 0 && world.road[at(t)] === RoadType.None);
  const rLots = (rect: TileRect): number => rectTiles(rect).filter((t) => world.zone[at(t)] === ZoneType.R).length;
  let pick: { r: Block; park: Block; lots: number } | null = null;
  for (const b of layout.blocks) {
    if (b.rect.w < 4 || b.rect.h < 4 || !isFree(b.rect)) continue;
    for (const n of layout.blocks) {
      if (n.side !== b.side || Math.abs(n.k - b.k) + Math.abs(n.ring - b.ring) !== 1) continue;
      const lots = rLots(n.rect);
      if (lots >= 20 && (!pick || lots > pick.lots)) pick = { r: n, park: b, lots };
    }
  }
  if (!pick) throw new Error(`park scenario: no free block next to homes on seed ${seed}`);
  const r = pick.r.rect;
  const park = pick.park.rect;
  const streets = blockStreets(layout, pick.park);
  const plazas = [
    { x: park.x, y: park.y },
    { x: park.x + park.w - 2, y: park.y + park.h - 2 },
  ];
  const setup =
    (withPark: boolean) =>
    (ctx: StrategyContext): void => {
      for (const cmd of streets) ctx.dispatch(cmd);
      ctx.dispatch({ type: 'setZoneDensity', rect: r, density: 'medium' });
      if (!withPark) return;
      for (const t of plazas) {
        if (!ctx.dispatch({ type: 'placeBuilding', kind: 'plaza', x: t.x, y: t.y }).ok) throw new Error(`park scenario: plaza at ${t.x},${t.y} refused`);
      }
    };
  const startLevels = new Map(base.buildings.map((b) => [b.id, b.level]));
  const upgradesByMonth: number[] = [];
  const runs = [true, false].map((withPark) => {
    const p = branch(base, { 0: setup(withPark) });
    let levels = new Map(blockHomes(base, r).map((b) => [b.id, b.level]));
    for (let m = 0; m < 24; m++) {
      p.runMonths(1);
      const now = new Map(blockHomes(p.state, r).map((b) => [b.id, b.level]));
      if (withPark) upgradesByMonth.push([...now].filter(([id, level]) => level > (levels.get(id) ?? level)).length);
      levels = now;
    }
    return p;
  });
  const lots = (s: GameState): number[] => rectTiles(r).map(at).filter((i) => s.world.zone[i] === ZoneType.R);
  const desirability = runs.map((p) => round(mean(lots(p.state).map((i) => p.state.world.desirability[i] ?? 0)))) as [number, number];
  const residents = runs.map((p) => blockHomes(p.state, r).filter((b) => b.state === 'active').reduce((n, b) => n + homeCapacity(b), 0)) as [number, number];
  const withPark = runs[0]!.state;
  const parkTerm = round(mean(lots(withPark).map((i) => parkEffectAt(withPark, i % world.width, Math.floor(i / world.width)).value)));
  const cap = BALANCE.density.maxStage.medium;
  let overCap = 0;
  for (const p of runs) {
    for (const b of blockHomes(p.state, r)) {
      const was = startLevels.get(b.id);
      if (b.level > Math.max(cap, was ?? 0) || (b.w > 1 && was === undefined)) overCap += 1;
    }
  }
  const buildings = blockHomes(withPark, r).length;
  return {
    month: run.parkMonth ?? 0,
    lots: pick.lots,
    desirability,
    parkTerm,
    residents,
    upgradesByMonth,
    buildings,
    overCap,
    ok: allOf([desirability[0] > desirability[1], parkTerm > 0, overCap === 0, Math.max(...upgradesByMonth) < buildings / 2]),
  };
}

/** R buildings with a footprint tile in `r`. */
function blockHomes(state: GameState, r: TileRect): Building[] {
  const out = new Map<number, Building>();
  for (const t of rectTiles(r)) {
    const b = getBuilding(state, state.world.building[t.y * state.world.width + t.x] ?? 0);
    if (b && b.kind === 'R') out.set(b.id, b);
  }
  return [...out.values()];
}

function homeCapacity(b: Building): number {
  const c = BALANCE.buildings.capacity.R;
  return b.w > 1 ? c.big : c[b.level];
}

// ---------------------------------------------------------------- density: low against high

export interface DensityResult {
  /** Population after 15 years zoning everything low, and the reasonable (medium, then high) city. */
  population: [number, number];
  /** Buildings above stage 1 in the low city at any month (must be 0). */
  lowAboveStage1: number;
  ok: boolean;
}

export function densityScenario(seed: number): DensityResult {
  const low = new Autoplayer({ seed, strategy: createStrategy('low-density') });
  low.runYears(TARGET_YEARS);
  const high = reasonableRun(seed).months.at(-1)!;
  const above = Math.max(...low.months.map((m) => ['R', 'C', 'I'].reduce((n, z) => {
    const s = m.buildingsByLevel[z as 'R' | 'C' | 'I'];
    return n + s[2] + s[3] + s.big;
  }, 0)));
  return {
    population: [low.months.at(-1)!.population, high.population],
    lowAboveStage1: above,
    ok: allOf([above === 0, low.months.at(-1)!.population < high.population]),
  };
}

// ---------------------------------------------------------------- v1 transition

export interface V1Checkpoint {
  /** Months since the load. */
  month: number;
  population: number;
  /** Active R/C/I buildings, and all buildings. */
  active: number;
  buildings: number;
  funds: number;
  /** Adaptation multiplier (0 → 1) and months left. */
  scale: number;
  monthsLeft: number;
  /** End of the adaptation as the state holds it (must never move). */
  endTick: number | null;
  street: number;
}

export interface V1Result {
  name: string;
  checkpoints: V1Checkpoint[];
  /** Months (since the load) of the `adaptation_ending` and `adaptation_ended` alerts. */
  warnings: number[];
  ended: number[];
  /** Local fires during the 24 months and after. */
  firesDuring: number;
  firesAfter: number;
  ok: boolean;
}

/**
 * A first-prototype save loaded and left alone for 36 months, saved and loaded again at months 12 and
 * 24 (the session's alerts start from a silent baseline after each load, as in the game). The grace
 * must run from the load to month 24 without restarting, warn once before it ends, keep fires off,
 * and punish nothing at once.
 */
export function v1Transition(name: string, text: string): V1Result {
  let state = deserialize(parseSaveText(text));
  const endTick = state.adaptation?.endTick ?? null;
  const checkpoints: V1Checkpoint[] = [];
  const warnings: number[] = [];
  const ended: number[] = [];
  let firesDuring = 0;
  let firesAfter = 0;
  const checkpoint = (month: number, s: GameState): void => {
    let active = 0;
    for (const b of s.buildings) if (b.state === 'active' && (b.kind === 'R' || b.kind === 'C' || b.kind === 'I')) active += 1;
    let street = 0;
    for (const b of s.buildings) street += b.waste;
    for (const pile of s.waste.street) street += pile.amount;
    checkpoints.push({
      month,
      population: s.stats.population,
      active,
      buildings: s.buildings.length,
      funds: s.economy.funds,
      scale: round(adaptationScale(s), 3),
      monthsLeft: adaptationMonthsLeft(s),
      endTick: s.adaptation?.endTick ?? null,
      street,
    });
  };
  checkpoint(0, state);
  let month = 0;
  for (const segment of [12, 12, 12]) {
    // A load: a fresh session with its alert memory at the silent baseline.
    const p = new Autoplayer({ seed: state.meta.seed, state, strategy: new ScriptStrategy() });
    const alerts = new CityAlerts();
    alerts.reset(p.state, diagnosticsContext(p.state));
    for (let k = 0; k < segment; k++) {
      p.runMonths(1);
      month += 1;
      for (const a of alerts.monthClosed(p.state, diagnosticsContext(p.state))) {
        if (a.key === 'adaptation_ending') warnings.push(month);
        if (a.key === 'adaptation_ended') ended.push(month);
      }
      const fires = p.months.at(-1)!.fires;
      if (month <= BALANCE.adaptation.months) firesDuring += fires;
      else firesAfter += fires;
    }
    checkpoint(month, p.state);
    state = copyCity(p.state);
  }
  const [c0, c12, c24] = checkpoints as [V1Checkpoint, V1Checkpoint, V1Checkpoint, V1Checkpoint];
  return {
    name,
    checkpoints,
    warnings,
    ended,
    firesDuring,
    firesAfter,
    ok: allOf([
      endTick !== null,
      checkpoints.every((c) => c.endTick === endTick),
      // From the start of the month of the migration: a mid-month load is a few days in.
      c0.scale < 0.05 && c12.scale > 0.4 && c12.scale < 0.6 && c24.scale === 1,
      warnings.length === 1 && warnings[0]! < BALANCE.adaptation.months && ended.length === 1,
      firesDuring === 0,
      // Nothing taken at once: buildings and residents through the grace stay (growth by the new rules may differ).
      c12.active >= 0.95 * c0.active && c24.active >= 0.9 * c0.active && c12.population >= 0.95 * c0.population,
    ]),
  };
}

// ---------------------------------------------------------------- alerts and the books

export interface AlertsResult {
  /** Alerts the session would toast over the 15 years (local fires included), the busiest year, by key. */
  total: number;
  maxPerYear: number;
  byKey: Record<string, number>;
  ok: boolean;
}

/** The main run replayed with the session's alerts (`CityAlerts`, the thresholds of `ALERT_RULES`). */
export function alertsOf(seed: number): AlertsResult {
  const p = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
  const alerts = new CityAlerts();
  alerts.reset(p.state, diagnosticsContext(p.state));
  const byKey: Record<string, number> = {};
  const perYear: number[] = [];
  for (let m = 0; m < TARGET_YEARS * 12; m++) {
    p.runMonths(1);
    const out = alerts.monthClosed(p.state, diagnosticsContext(p.state));
    for (const a of out) byKey[a.key] = (byKey[a.key] ?? 0) + 1;
    const fires = p.months.at(-1)!.fires;
    if (fires > 0) byKey['local_fire'] = (byKey['local_fire'] ?? 0) + fires;
    const y = Math.floor(m / 12);
    perYear[y] = (perYear[y] ?? 0) + out.length + fires;
  }
  const total = perYear.reduce((a, b) => a + b, 0);
  const maxPerYear = Math.max(...perYear);
  // About one toast a month at most, and never the same overload every few months.
  return { total, maxPerYear, byKey, ok: maxPerYear <= 12 && (byKey['service_overloaded'] ?? 0) <= 30 };
}

export interface BooksResult {
  /** Months whose budget report or waste mass report does not add up (must be none). */
  moneyIssues: number;
  massIssues: number;
  /** A copy through the save format at the end of year 10 and the city itself, both left alone 60 months: same hash. */
  continuation: boolean;
  ok: boolean;
}

/** The money and mass books of the 15-year run, and save/load continuation over 5 years. */
export function booksOf(seed: number): BooksResult {
  const main = reasonableRun(seed);
  let moneyIssues = 0;
  let massIssues = 0;
  for (const r of main.session.state.economy.history) if (monthReportIssue(r)) moneyIssues += 1;
  for (const m of main.months) if (!m.waste || massReportIssue(m.waste)) massIssues += 1;
  const p = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
  p.runMonths(BRANCH.funding);
  const copy = branch(p.state);
  const same = new Autoplayer({ seed, state: p.state, strategy: new ScriptStrategy() });
  copy.runMonths(60);
  same.runMonths(60);
  const continuation = hashState(copy.state) === hashState(same.state);
  return { moneyIssues, massIssues, continuation, ok: moneyIssues === 0 && massIssues === 0 && continuation };
}

// ---------------------------------------------------------------- the report
export interface SeedReport {
  seed: number;
  growth: GrowthResult;
  mature: MatureResult;
  funding: FundingResult[];
  waste: WasteResult;
  overspend: OverspendResult;
  outage: OutageResult;
  park: ParkResult;
  density: DensityResult;
  alerts: AlertsResult;
  books: BooksResult;
}

export function seedReport(seed: number): SeedReport {
  const main = reasonableRun(seed).months;
  return {
    seed,
    growth: growthOf(main),
    mature: matureOf(main),
    funding: SERVICE_KINDS.map((d) => fundingScenario(seed, d)),
    waste: wasteScenario(seed),
    overspend: overspendScenario(seed),
    outage: outageScenario(seed),
    park: parkScenario(seed),
    density: densityScenario(seed),
    alerts: alertsOf(seed),
    books: booksOf(seed),
  };
}

/** Whether every target of the seed holds. */
export function seedOk(r: SeedReport): boolean {
  return [r.growth, r.mature, ...r.funding, r.waste, r.overspend, r.outage, r.park, r.density, r.alerts, r.books].every((x) => x.ok);
}

const yes = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');
const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;
const years = (m: number | null): string => (m === null ? 'never' : `${(m / 12).toFixed(1)} y`);

/** The PLAN §6 report: one row per target, one column per seed, measured values next to PASS/FAIL (Markdown). */
export function formatReport(reports: readonly SeedReport[], v1: readonly V1Result[]): string {
  const lines: string[] = [];
  const row = (cells: string[]): void => {
    lines.push(`| ${cells.join(' | ')} |`);
  };
  row(['Target (PLAN §6)', ...reports.map((r) => `seed ${r.seed}`)]);
  row(['---', ...reports.map(() => '---')]);
  const line = (title: string, f: (r: SeedReport) => [boolean, string]): void => {
    row([
      title,
      ...reports.map((r) => {
        const [ok, text] = f(r);
        return `${yes(ok)} ${text}`;
      }),
    ]);
  };
  line('P ≥ 5 000 / ≥ 10 000 reached (≤ 10 / 15 y)', (r) => [
    r.growth.month5000 !== null && r.growth.month5000 <= 120 && r.growth.month10000 !== null && r.growth.month10000 <= 180,
    `${years(r.growth.month5000)} / ${years(r.growth.month10000)}`,
  ]);
  line('service buildings when P first ≥ 1 000 (< 4)', (r) => [r.growth.facilitiesAt1000 < 4, `${r.growth.facilitiesAt1000}`]);
  line('years 8–12: mean P ≥ 5 000', (r) => [r.mature.avgPopulation >= 5000, `${r.mature.avgPopulation}`]);
  line('years 8–12: mean coverage P/F/E/H ≥ 80%', (r) => [
    SERVICE_KINDS.every((s) => r.mature.coverage[s] >= 0.8),
    SERVICE_KINDS.map((s) => Math.round(r.mature.coverage[s] * 100)).join('/'),
  ]);
  line('years 8–12: operating surplus 5–25% of taxes', (r) => [r.mature.surplusShare >= 0.05 && r.mature.surplusShare <= 0.25, pct(r.mature.surplusShare)]);
  line('years 8–12: principal repaid / capital spent', (r) => [true, `$${r.mature.principal} / $${r.mature.capital}`]);
  for (const s of SERVICE_KINDS) {
    line(`${s} funding 100/50/0: upkeep; ${INDICATOR[s].key} at 12 mo → restored`, (r) => {
      const f = r.funding.find((x) => x.department === s)!;
      return [f.ok, `$${f.upkeep.join('/')}; ${f.after12.join('/')} → ${f.restored}`];
    });
  }
  line('waste, years 8–12: most unprocessed street waste', (r) => [r.waste.matureUnprocessedMax === 0, `${r.waste.matureUnprocessedMax}`]);
  line('waste funding 25% 6 mo, then 100% 12 mo: street', (r) => [r.waste.ok, `${r.waste.street.start} → ${r.waste.street.overloadEnd} → ${r.waste.street.recovered}`]);
  line('overspending: negative cash-flow months (of 6)', (r) => [
    r.overspend.negativeMonths === 6,
    `${r.overspend.negativeMonths} (${r.overspend.extra} extras, loan ${r.overspend.loanTaken ? 'taken' : 'outstanding'})`,
  ]);
  line('fixes, mean cash flow: none/funding/demolish/taxes (✓ ≥ 0)', (r) => [
    r.overspend.ok,
    r.overspend.fixes.map((f) => `${f.meanCashflow}${f.restores ? '✓' : ''}`).join('/'),
  ]);
  line('water outage 3 mo: working facilities; crime', (r) => [r.outage.ok, `${r.outage.working.join('→')}; ${r.outage.crime.join('→')}`]);
  line('park: R desirability with/without; residents', (r) => [r.park.ok, `${r.park.desirability.join('/')}; ${r.park.residents.join('/')}`]);
  line('density: P low/reasonable at 15 y; low above stage 1', (r) => [r.density.ok, `${r.density.population.join('/')}; ${r.density.lowAboveStage1}`]);
  line('alerts in 15 y: total / busiest year', (r) => [r.alerts.ok, `${r.alerts.total} / ${r.alerts.maxPerYear}`]);
  line('books: money / mass issues; save-load continuation', (r) => [
    r.books.ok,
    `${r.books.moneyIssues}/${r.books.massIssues}; ${r.books.continuation ? 'same' : 'differs'}`,
  ]);
  lines.push('');
  lines.push('| v1 transition | P at 0/12/24/36 mo | active R/C/I | adaptation scale | warned (month) | fires during/after | |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const v of v1) {
    lines.push(
      `| ${v.name} | ${v.checkpoints.map((c) => c.population).join('/')} | ${v.checkpoints.map((c) => c.active).join('/')} | ` +
        `${v.checkpoints.map((c) => c.scale).join('/')} | ${v.warnings.join(',')} | ${v.firesDuring}/${v.firesAfter} | ${yes(v.ok)} |`,
    );
  }
  return lines.join('\n');
}
