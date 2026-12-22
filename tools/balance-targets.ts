// PLAN §6 balance targets of proto-3 (P3-15) and proto-4 (P4-08), measured seed by seed. The `reasonable` autoplayer
// plays 64×64 maps with taxes 9% for 15 years; paired scenarios branch its city through the save format (a round trip,
// so a branch continues exactly like the city would) and change one thing with ordinary commands: department funding,
// ordinances, plant funding, a coal plant or a park next to homes, a recycling center, a waste-to-energy plant; since
// P4-08 the water level at ~90 %, a coal plant by homes with and without a treatment plant, a pump among plants, power
// and water at 40 / 50 / 100 %. Two more runs play other autoplayers from the start: `stress` (it zones faster than
// its money and borrows) and `no-fire` (no fire stations); the 60-year runs (`longRun`) are the CLI's only. Every number
// is a pure function of the seed. The console run prints the report (`npm run sim -- --targets [--long]`), the
// scenario tests assert it (tools/balance-proto4.scenario.test.ts). The proto-2 targets are history: GAME_DESIGN
// proto-2 §9.

import { BALANCE } from '../src/core/config/balance.ts';
import { burnsWaste, placeableSpec, producesFor } from '../src/core/config/civic.ts';
import { massReportIssue, monthReportIssue } from '../src/core/contracts.ts';
import { hashState } from '../src/core/hash.ts';
import { departmentEffect, withFunding } from '../src/core/sim/departments.ts';
import { loanSchedule, newLoan } from '../src/core/sim/finance.ts';
import { hasRoadAccess } from '../src/core/sim/growth-rules.ts';
import { parkEffectsAt } from '../src/core/sim/parks.ts';
import { labelGrids, wouldGetPower } from '../src/core/sim/power-grid.ts';
import { footprintWater, UNWATERED, waterFieldOf } from '../src/core/sim/water-grid.ts';
import { footprintWaterPollution, pumpPolluted, waterPollutionField } from '../src/core/sim/water-pollution.ts';
import { serviceCoverage } from '../src/core/sim/services.ts';
import { cityCrime, suppression } from '../src/core/sim/social.ts';
import { hasResource } from '../src/core/sim/utilities.ts';
import type { GameState } from '../src/core/state.ts';
import { capacityOf } from '../src/core/sim/economy.ts';
import {
  isZoneKey,
  ORDINANCE_IDS,
  RoadType,
  SERVICE_KINDS,
  ZoneType,
  type OrdinanceId,
  type PlaceableKind,
  type ServiceKind,
  type TileCoord,
  type TileRect,
} from '../src/core/types.ts';
import { deserialize, parseSaveText, saveFileText, serialize } from '../src/persistence/format.ts';
import { Autoplayer, type MonthRecord, type Strategy, type StrategyContext } from './autoplayer.ts';
import { createStrategy } from './strategies/index.ts';
import { createLayout, rectTiles, type Block } from './strategies/layout.ts';

export const TARGET_SEEDS = [1, 2, 3, 4, 5] as const;
/** Years of the main run: the growth targets end at year 15. */
export const TARGET_YEARS = 15;
/** The mature city: years 8–12, i.e. the records of months 85..144. */
export const MATURE = { from: 84, to: 144 } as const;
/** Months (records played) where the scenarios branch off the main run: the mature city, and a young one with free blocks. */
export const BRANCH = { mature: 120, young: 72 } as const;
/** Seeds out of five on which police at 50 % strikes within 24 months (PLAN §6: at least three). */
export const STRIKE_SEEDS_MIN = 3;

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
  readonly #every: ((ctx: StrategyContext) => void) | null;
  #start = 0;

  constructor(steps: Record<number, (ctx: StrategyContext) => void> = {}, every: ((ctx: StrategyContext) => void) | null = null) {
    this.#steps = new Map(Object.entries(steps).map(([k, f]) => [Number(k), f]));
    this.#every = every;
  }

  start(ctx: StrategyContext): void {
    this.#start = ctx.month;
  }

  decide(ctx: StrategyContext): void {
    this.#steps.get(ctx.month - this.#start)?.(ctx);
    this.#every?.(ctx);
  }
}

/** A branch of `state` (a copy) played by a script; `every` runs after the steps, every month. */
export function branch(state: GameState, steps: Record<number, (ctx: StrategyContext) => void> = {}, every: ((ctx: StrategyContext) => void) | null = null): Autoplayer {
  return new Autoplayer({ seed: state.meta.seed, state: copyCity(state), strategy: new ScriptStrategy(steps, every) });
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function round(x: number, digits = 1): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

function must(ok: boolean, what: string): void {
  if (!ok) throw new Error(`balance targets: ${what}`);
}

/**
 * Takes an SC4 loan (steps of 5 000) when the funds fall short of `cost`: a scenario's purchase must not fail on the
 * city's cash (P4-02: the pipes leave the mature cities poorer), and a loan is what a player would do.
 */
function affordWithLoan(ctx: StrategyContext, cost: number): void {
  const { funds } = ctx.state.economy;
  if (funds >= cost) return;
  const { step, min, max } = BALANCE.loans;
  const amount = Math.min(max, Math.max(min, Math.ceil((cost - funds) / step) * step));
  run(ctx, { type: 'takeLoan', amount });
}

/** Dispatch that must succeed (scenario setup). */
function run(ctx: StrategyContext, cmd: Parameters<StrategyContext['dispatch']>[0]): void {
  const r = ctx.dispatch(cmd);
  must(r.ok, `${cmd.type} refused: ${JSON.stringify(r.issues)} ${JSON.stringify(cmd)}`);
}

/** The reasonable city of a seed: its 15 years and copies of the city at the branch months. */
interface MainRun {
  player: Autoplayer;
  states: Map<number, GameState>;
}

const mainRuns = new Map<number, MainRun>();
const otherRuns = new Map<string, Autoplayer>();

/** The 15-year reasonable run of `seed` (cached: a pure function of the seed). */
function mainRun(seed: number): MainRun {
  let r = mainRuns.get(seed);
  if (!r) {
    const player = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
    const states = new Map<number, GameState>();
    const marks = new Set<number>(Object.values(BRANCH));
    for (let m = 1; m <= TARGET_YEARS * 12; m++) {
      player.runMonths(1);
      if (marks.has(m)) states.set(m, copyCity(player.state));
    }
    r = { player, states };
    mainRuns.set(seed, r);
  }
  return r;
}

export function reasonableRun(seed: number): Autoplayer {
  return mainRun(seed).player;
}

/** The 15-year run of another strategy (cached). */
function strategyRun(name: 'stress' | 'no-fire', seed: number): Autoplayer {
  const key = `${name}:${seed}`;
  let p = otherRuns.get(key);
  if (!p) {
    p = new Autoplayer({ seed, strategy: createStrategy(name) });
    p.runYears(TARGET_YEARS);
    otherRuns.set(key, p);
  }
  return p;
}

/** A copy of the main city right after `month` records (one of the `BRANCH` months). */
export function stateAt(seed: number, month: number): GameState {
  const s = mainRun(seed).states.get(month);
  if (!s) throw new Error(`stateAt: month ${month} is not a branch month`);
  return s;
}

/** Residents of the active homes, and their mean crime after the police, unrounded (ordinance effects show exactly). */
export function homeCrime(state: GameState): number {
  const crime = cityCrime(state);
  let residents = 0;
  let sum = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R') continue;
    const n = capacityOf(b);
    residents += n;
    sum += n * Math.min(100, (crime.raw.get(b.id) ?? 0) * (1 - suppression(crime.strength.get(b.id) ?? 0)));
  }
  return residents === 0 ? 0 : sum / residents;
}

/**
 * A free spot for `kind` with road access: every footprint tile without road, zone, building or power line, scanning
 * row by row from the top-left; `near` picks the free spot whose centre is closest to that tile instead. A kind that
 * needs power goes only where a powered grid with that much to spare reaches (P4-01).
 */
export function freeSpot(state: GameState, kind: PlaceableKind, near?: TileCoord): TileCoord | null {
  const { w, h, needs, powerUse } = placeableSpec(kind);
  const { world } = state;
  let best: TileCoord | null = null;
  let bestD = Infinity;
  for (let y = 0; y + h <= world.height; y++) {
    for (let x = 0; x + w <= world.width; x++) {
      let free = true;
      for (let dy = 0; dy < h && free; dy++) {
        for (let dx = 0; dx < w && free; dx++) {
          const i = (y + dy) * world.width + x + dx;
          free = world.road[i] === RoadType.None && world.zone[i] === ZoneType.None && world.building[i] === 0 && world.powerLine[i] === 0;
        }
      }
      if (!free || !hasRoadAccess(state, { x, y, w, h })) continue;
      // P4-01: power goes by grids, not along roads — a building that needs it goes where a powered grid reaches.
      if (needs.power && !wouldGetPower(state, { x, y, w, h }, powerUse)) continue;
      if (!near) return { x, y };
      const d = (x + w / 2 - near.x) ** 2 + (y + h / 2 - near.y) ** 2;
      if (d < bestD) {
        best = { x, y };
        bestD = d;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- growth and the mature city

export interface GrowthResult {
  /** Records (months played) when the city first had 2 000 / 5 000 / 10 000 residents; null: not within the run. */
  month2000: number | null;
  month5000: number | null;
  month10000: number | null;
  /** Loans taken before the city first had 2 000 residents (the start money must carry it). */
  loansBefore2000: number;
  population: { y5: number; y10: number; y15: number };
  ok: boolean;
}

export function growthOf(months: readonly MonthRecord[]): GrowthResult {
  const first = (p: number): number | null => {
    const i = months.findIndex((m) => m.population >= p);
    return i < 0 ? null : i + 1;
  };
  const month2000 = first(2000);
  const month5000 = first(5000);
  const month10000 = first(10000);
  const loansBefore2000 = months.slice(0, month2000 ?? months.length).filter((m) => m.loanDraws > 0).length;
  const pop = (y: number): number => months[y * 12 - 1]?.population ?? 0;
  return {
    month2000,
    month5000,
    month10000,
    loansBefore2000,
    population: { y5: pop(5), y10: pop(10), y15: pop(15) },
    ok: month5000 !== null && month5000 <= 120 && month10000 !== null && month10000 <= 180 && month2000 !== null && loansBefore2000 === 0,
  };
}

/** Expense lines of the services: what PLAN §6 wants to be the largest after power. */
const SERVICE_LINES = ['police', 'fire', 'education', 'health'] as const;

export interface FinanceResult {
  avgPopulation: number;
  /** Mean monthly coverage of each service over years 8–12 (police: residents at full suppression, fire: R/C/I in cover). */
  coverage: Record<ServiceKind, number>;
  /** The mean coverage of schools and health is at least 80 % and police protects at least 80 % of residents fully. */
  covered: boolean;
  taxes: number;
  operatingExpenses: number;
  operatingNet: number;
  /** Σ operating result / Σ taxes over the 60 months (interest, upkeep, ordinances and funding in; one-offs and loans out). */
  surplusShare: number;
  /** Σ of each expense line over the 60 months. */
  lines: Record<string, number>;
  /** Σ of the four service lines, and the largest other line apart from power with its name. */
  services: number;
  largestOther: { line: string; amount: number };
  ok: boolean;
}

export function financeOf(months: readonly MonthRecord[]): FinanceResult {
  const span = months.slice(MATURE.from, MATURE.to);
  const per = <T>(f: (s: ServiceKind) => T): Record<ServiceKind, T> => Object.fromEntries(SERVICE_KINDS.map((s) => [s, f(s)])) as Record<ServiceKind, T>;
  const sum = (f: (m: MonthRecord) => number): number => span.reduce((a, m) => a + f(m), 0);
  const coverage = per((s) => round(mean(span.map((m) => m.coverage[s])), 3));
  const covered = coverage.education >= 0.8 && coverage.health >= 0.8 && coverage.police >= 0.8;
  const taxes = sum((m) => m.income);
  const operatingNet = sum((m) => m.net);
  const lines: Record<string, number> = {};
  for (const m of span) for (const [k, v] of Object.entries(m.expenseLines)) lines[k] = (lines[k] ?? 0) + v;
  const services = SERVICE_LINES.reduce((a, l) => a + (lines[l] ?? 0), 0);
  let largestOther = { line: '', amount: -1 };
  for (const [line, amount] of Object.entries(lines)) {
    if ((SERVICE_LINES as readonly string[]).includes(line) || line === 'power') continue;
    if (amount > largestOther.amount) largestOther = { line, amount };
  }
  const surplusShare = taxes > 0 ? operatingNet / taxes : 0;
  return {
    avgPopulation: Math.round(mean(span.map((m) => m.population))),
    coverage,
    covered,
    taxes,
    operatingExpenses: sum((m) => m.expenses),
    operatingNet,
    surplusShare: round(surplusShare, 4),
    lines,
    services,
    largestOther,
    ok: covered && surplusShare >= 0.05 && surplusShare <= 0.25 && services > largestOther.amount,
  };
}

// ---------------------------------------------------------------- funding 0 / 50 / 100 / 120

export const FUNDING_LEVELS = [0, 50, 100, 120] as const;

export interface FundingResult {
  department: ServiceKind;
  /** Monthly upkeep of the department at each level of `FUNDING_LEVELS`. */
  upkeep: number[];
  /** Its capacity (police and fire: strength summed; schools and health: places) and its coverage at each level. */
  capacity: number[];
  coverage: number[];
  /** Upkeep and capacity at 120 % against 100 %. */
  costRatio: number;
  effectRatio: number;
  ok: boolean;
}

/** The mature city's department at 0 / 50 / 100 / 120 % (the budget window's preview: `departmentEffect`). */
export function fundingScenario(seed: number, department: ServiceKind): FundingResult {
  const state = stateAt(seed, BRANCH.mature);
  const effects = FUNDING_LEVELS.map((level) => departmentEffect(state, department, level));
  const upkeep = effects.map((e) => e.upkeep);
  const capacity = effects.map((e) => e.capacity ?? 0);
  const coverage = FUNDING_LEVELS.map((level) => round(serviceCoverage(withFunding(state, department, level), department), 3));
  const rising = (xs: number[]): boolean => xs.every((x, k) => k === 0 || x >= xs[k - 1]!);
  const costRatio = round(upkeep[3]! / upkeep[2]!, 3);
  const effectRatio = round(capacity[3]! / capacity[2]!, 3);
  return {
    department,
    upkeep,
    capacity,
    coverage,
    costRatio,
    effectRatio,
    ok: rising(upkeep) && rising(capacity) && rising(coverage) && upkeep[0]! < upkeep[2]! && capacity[0]! < capacity[2]! && Math.abs(costRatio - 1.2) <= 0.01 && effectRatio > 1 && effectRatio <= 1.1 + 1e-9,
  };
}

// ---------------------------------------------------------------- strikes

export interface StrikeResult {
  /** Police at 50 % for 24 months: the month a strike started (null: none); the same city at 100 %. */
  at50: number | null;
  at100: number | null;
  /** No strike at 100 % (the per-seed half; at 50 % PLAN §6 counts seeds: at least `STRIKE_SEEDS_MIN` of five). */
  ok: boolean;
}

export function strikeScenario(seed: number): StrikeResult {
  const base = stateAt(seed, BRANCH.mature);
  const firstStrike = (level: number): number | null => {
    const p = branch(base, { 0: (ctx) => ctx.dispatch({ type: 'setFunding', department: 'police', level }) });
    for (let m = 1; m <= 24; m++) {
      p.runMonths(1);
      if (p.state.economy.strikes.police) return m;
    }
    return null;
  };
  const at50 = firstStrike(50);
  const at100 = firstStrike(100);
  return { at50, at100, ok: at100 === null };
}

// ---------------------------------------------------------------- loans

export interface LoanResult {
  /** The `stress` autoplayer (zoning faster than its money): loans it took (month and amount). */
  draws: { month: number; amount: number }[];
  /** Outstanding principal at the end of year 15 (every loan taken by year 5 is due by then). */
  debtAtEnd: number;
  /** Principal and interest it paid over the 15 years, and interest / amounts borrowed. */
  principal: number;
  interest: number;
  overpayment: number;
  /** Interest of the game's schedules of those loans (the SC4 payment rounded down, X18: 49.5 % on 10 000). */
  scheduledInterest: number;
  ok: boolean;
}

/** The annuity's overpayment over 120 months at 8.5 % (BALANCE §6): Σ payments / amount − 1. */
export function annuityOverpayment(): number {
  const { termMonths, annualRateBp } = BALANCE.loans;
  const r = annualRateBp / 10000 / 12;
  return (termMonths * r) / (1 - (1 + r) ** -termMonths) - 1;
}

export function loanScenario(seed: number): LoanResult {
  const p = strategyRun('stress', seed);
  const draws = p.months.filter((m) => m.loanDraws > 0).map((m) => ({ month: m.month, amount: m.loanDraws }));
  const borrowed = draws.reduce((a, d) => a + d.amount, 0);
  const principal = p.months.reduce((a, m) => a + m.principal, 0);
  const interest = p.months.reduce((a, m) => a + (m.expenseLines.loanInterest ?? 0), 0);
  const debtAtEnd = p.months.at(-1)!.debt;
  const overpayment = borrowed > 0 ? round(interest / borrowed, 4) : 0;
  const due = draws.every((d) => d.month + BALANCE.loans.termMonths <= p.months.length);
  // Each loan's own schedule (two loans of one month are two schedules, not one of their sum: P4-02's stress cities
  // take a bridge loan and an essential one in the same month).
  const loans = p.session.commandLog.flatMap(({ cmd }) => (cmd.type === 'takeLoan' ? [cmd.amount] : []));
  const scheduledInterest = loans.reduce((a, amount) => a + loanSchedule(newLoan(0, amount)).totalInterest, 0);
  return {
    draws,
    debtAtEnd,
    principal,
    interest,
    overpayment,
    scheduledInterest,
    // Repaid without a rest, as scheduled, and about the annuity's 48.8 % (PLAN §6) within a point.
    ok: draws.length > 0 && due && debtAtEnd === 0 && principal === borrowed && interest === scheduledInterest && Math.abs(overpayment - annuityOverpayment()) <= 0.015, // P4-01 (DECISIONS P4-D14): 5 000 loans round more (X18)
  };
}

// ---------------------------------------------------------------- ordinances

const CRIME_ORDINANCES: readonly OrdinanceId[] = ['curfew', 'neighborhood_watch', 'youth_sports'];

export interface OrdinanceResult {
  /** Mean crime of homes after 12 months without and with the three crime ordinances, and the drop. */
  crime: [number, number];
  drop: number;
  ok: boolean;
}

export function ordinanceScenario(seed: number): OrdinanceResult {
  const base = stateAt(seed, BRANCH.mature);
  const twin = (enact: boolean): Autoplayer => {
    const p = branch(base, {
      0: (ctx) => {
        for (const id of CRIME_ORDINANCES) {
          const inForce = ctx.state.economy.ordinances.includes(id);
          if (enact && !inForce) run(ctx, { type: 'enactOrdinance', id });
          if (!enact && inForce) run(ctx, { type: 'repealOrdinance', id });
        }
      },
    });
    p.runMonths(12);
    return p;
  };
  const crime = [twin(false), twin(true)].map((p) => round(homeCrime(p.state), 2)) as [number, number];
  const drop = crime[0] > 0 ? round(1 - crime[1] / crime[0], 4) : 0;
  return { crime, drop, ok: drop >= 0.1 && drop <= 0.2 };
}

export interface AllOrdinancesResult {
  /** Buildings the scenario added for the ordinances that need them (a gas plant, a recycling center). */
  built: string[];
  /** Ordinances in force, the ordinance line of the last month, and the worst and mean operating result over 12 months. */
  enacted: number;
  ordinanceLine: number;
  worstNet: number;
  meanNet: number;
  ok: boolean;
}

/** The mature city with every ordinance (16 since P5-04) for 12 months (taxes 9 %): it keeps an operating surplus every month. */
export function allOrdinancesScenario(seed: number): AllOrdinancesResult {
  const base = stateAt(seed, BRANCH.mature);
  const built: string[] = [];
  const p = branch(base, {
    0: (ctx) => {
      for (const kind of ['gas_plant', 'recycling_center'] as const) {
        if (ctx.state.buildings.some((b) => b.kind === kind)) continue;
        const spot = freeSpot(ctx.state, kind);
        must(spot !== null, `no spot for a ${kind}`);
        affordWithLoan(ctx, placeableSpec(kind).cost);
        run(ctx, { type: 'placeBuilding', kind, x: spot!.x, y: spot!.y });
        built.push(kind);
      }
    },
    // The recycling center takes 45 days to build: Trash Presort waits for it.
    2: (ctx) => {
      for (const id of ORDINANCE_IDS) if (!ctx.state.economy.ordinances.includes(id)) run(ctx, { type: 'enactOrdinance', id });
    },
  });
  p.runMonths(14);
  const span = p.months.slice(2);
  const nets = span.map((m) => m.net);
  return {
    built,
    enacted: p.state.economy.ordinances.length,
    ordinanceLine: span.at(-1)!.expenseLines.ordinances ?? 0,
    worstNet: Math.min(...nets),
    meanNet: Math.round(mean(nets)),
    ok: p.state.economy.ordinances.length === ORDINANCE_IDS.length && Math.min(...nets) >= 0,
  };
}

// ---------------------------------------------------------------- fires

export interface FireResult {
  /** Mean share of R/C/I in fire cover (strength ≥ 50) in years 3–15 of the reasonable city. */
  covered: number;
  /** Fires and buildings they burnt over 15 years: the reasonable city and the same player without fire stations. */
  fires: [number, number];
  burnt: [number, number];
  ok: boolean;
}

export function fireScenario(seed: number): FireResult {
  const withFire = reasonableRun(seed).months;
  const without = strategyRun('no-fire', seed).months;
  const covered = round(mean(withFire.slice(24).map((m) => m.coverage.fire)), 3);
  const count = (ms: readonly MonthRecord[], f: (m: MonthRecord) => number): number => ms.reduce((a, m) => a + f(m), 0);
  const fires: [number, number] = [count(withFire, (m) => m.fires), count(without, (m) => m.fires)];
  const burnt: [number, number] = [count(withFire, (m) => m.fireDamage), count(without, (m) => m.fireDamage)];
  // 3× (proto-3's PLAN §6): 2.5× between P4-01 and P4-08 (P4-D14); P4-08's cities hold 3× again (P4-D21).
  return { covered, fires, burnt, ok: covered >= 0.8 && burnt[1] >= 3 * burnt[0] };
}

// ---------------------------------------------------------------- waste

export interface WasteResult {
  /** Street waste of the mature city: at the start and the end of years 8–12 and the most. */
  street: { start: number; end: number; max: number };
  /**
   * A new recycling center (3 months after it): what the city still made and what recycling kept from being made
   * that month, the share it kept and what SC4 gives (20 % up to 25 000 residents a center).
   */
  generation: [number, number];
  recyclingDrop: number;
  recyclingExpected: number;
  /** A waste-to-energy plant: MWh it gave in its 6th month and 10 × what it burnt the month before; at 0 % funding. */
  wteOutput: number;
  wteFromBurnt: number;
  wteUnfunded: number;
  ok: boolean;
}

export function wasteScenario(seed: number): WasteResult {
  const span = reasonableRun(seed).months.slice(MATURE.from, MATURE.to);
  const streets = span.map((m) => m.waste?.street ?? 0);
  const street = { start: streets[0]!, end: streets.at(-1)!, max: Math.max(...streets) };
  const base = stateAt(seed, BRANCH.mature);
  // Recycling: one more center; in its 4th month, the share of what the city would make that recycling kept (the
  // same city's figures: twin cities drift apart by their growth draws).
  const withCenter = branch(base, {
    0: (ctx) => {
      const spot = freeSpot(ctx.state, 'recycling_center');
      must(spot !== null, 'no spot for a recycling center');
      affordWithLoan(ctx, placeableSpec('recycling_center').cost);
      run(ctx, { type: 'placeBuilding', kind: 'recycling_center', x: spot!.x, y: spot!.y });
    },
  });
  withCenter.runMonths(4);
  const last = withCenter.months.at(-1)!.waste;
  const generation: [number, number] = [last?.generated ?? 0, last?.recycled ?? 0];
  const recyclingDrop = round(generation[1] / Math.max(1, generation[0] + generation[1]), 4);
  const { residents: perCenter, share } = BALANCE.sanitation.recycling;
  const centres = withCenter.state.buildings.filter((b) => b.kind === 'recycling_center').length;
  const recyclingExpected = round(share * Math.min(1, (perCenter * centres) / Math.max(1, withCenter.state.stats.population)), 4);
  // Waste-to-energy: its output follows what it burnt; at 0 % funding it burns nothing and gives nothing.
  const wte = (funding: number): { output: number; fromBurnt: number } => {
    let id = 0;
    const p = branch(base, {
      0: (ctx) => {
        const spot = freeSpot(ctx.state, 'waste_to_energy');
        must(spot !== null, 'no spot for a waste-to-energy plant');
        id = ctx.state.nextBuildingId;
        affordWithLoan(ctx, placeableSpec('waste_to_energy').cost);
        run(ctx, { type: 'placeBuilding', kind: 'waste_to_energy', x: spot!.x, y: spot!.y });
        if (funding !== 100) run(ctx, { type: 'setBuildingFunding', id, funding });
      },
    });
    p.runMonths(5);
    const burnt = p.months.at(-1)!.waste?.burned ?? 0;
    p.runMonths(1);
    const plant = p.state.buildings.find((b) => b.id === id);
    must(plant !== undefined && burnsWaste(plant.kind), 'the waste-to-energy plant is gone');
    return { output: plant!.output, fromBurnt: Math.min(placeableSpec('waste_to_energy').output?.amount ?? 0, burnt * BALANCE.sanitation.burning.mwhPerUnit) };
  };
  const funded = wte(100);
  const unfunded = wte(0);
  return {
    street,
    generation,
    recyclingDrop,
    recyclingExpected,
    wteOutput: funded.output,
    wteFromBurnt: funded.fromBurnt,
    wteUnfunded: unfunded.output,
    ok:
      street.max <= 0.01 * Math.max(1, mean(span.map((m) => m.waste?.generated ?? 0))) &&
      Math.abs(recyclingDrop - recyclingExpected) <= 0.01 &&
      funded.output > 0 &&
      funded.output === funded.fromBurnt &&
      unfunded.output === 0,
  };
}

// ---------------------------------------------------------------- power at 90 %

export interface PowerResult {
  /** Mean supply / demand over the 12 months (the plants' funding set each month to at most 90 %). */
  supplyShare: number;
  /** Months with a rolling blackout, R/C/I left dark at least once, and the longest run of dark months of one building. */
  blackoutMonths: number;
  darkBuildings: number;
  longestDark: number;
  ok: boolean;
}

export function powerScenario(seed: number): PowerResult {
  const base = stateAt(seed, BRANCH.mature);
  const shares: number[] = [];
  // Every month: the power plants' funding (step 5) as close to 90 % of the demand as it goes without passing it — a
  // common level, then plant by plant one step more while the total stays at or below 90 %.
  const throttle = (ctx: StrategyContext): void => {
    const { state } = ctx;
    const output = (b: { kind: string }): number => placeableSpec(b.kind as PlaceableKind).output?.amount ?? 0;
    let fixed = 0;
    const plants = state.buildings.filter((b) => b.state === 'active' && producesFor(b.kind) === 'power');
    for (const b of state.buildings) if (b.state === 'active' && burnsWaste(b.kind)) fixed += b.output;
    const full = plants.reduce((a, b) => a + output(b), 0);
    const step = BALANCE.buildingFunding.step;
    const target = 0.9 * state.stats.powerDemand - fixed;
    const common = Math.max(0, Math.floor((target / full) * (100 / step)) * step);
    const levels = plants.map(() => common);
    let supply = plants.reduce((a, b) => a + Math.floor((output(b) * common) / 100), 0);
    for (let k = 0; k < plants.length; k++) {
      const more = Math.floor((output(plants[k]!) * (common + step)) / 100) - Math.floor((output(plants[k]!) * common) / 100);
      if (common + step <= 100 && supply + more <= target) {
        levels[k] = common + step;
        supply += more;
      }
    }
    plants.forEach((b, k) => {
      if (b.funding !== levels[k]) run(ctx, { type: 'setBuildingFunding', id: b.id, funding: levels[k]! });
    });
  };
  const p = branch(base, {}, throttle);
  const runs = new Map<number, number>();
  let longestDark = 0;
  const everDark = new Set<number>();
  let blackoutMonths = 0;
  for (let m = 0; m < 12; m++) {
    p.runMonths(1);
    const r = p.months.at(-1)!;
    shares.push(r.powerDemand > 0 ? r.powerSupply / r.powerDemand : 1);
    let dark = 0;
    for (const b of p.state.buildings) {
      if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
      if (hasResource(p.state.world, b, 'power')) {
        runs.delete(b.id);
        continue;
      }
      dark += 1;
      everDark.add(b.id);
      const n = (runs.get(b.id) ?? 0) + 1;
      runs.set(b.id, n);
      longestDark = Math.max(longestDark, n);
    }
    if (dark > 0) blackoutMonths += 1;
  }
  const supplyShare = round(mean(shares), 3);
  return { supplyShare, blackoutMonths, darkBuildings: everDark.size, longestDark, ok: supplyShare <= 0.9 && supplyShare >= 0.8 && blackoutMonths > 0 && longestDark <= 2 };
}

// ---------------------------------------------------------------- pollution and parks

export interface NeighbourResult {
  /** R lots of the block next to the free block where the plant or park goes. */
  lots: number;
  /** Mean desirability of those lots a month after: without, with a coal plant, with a large park. */
  desirability: [number, number, number];
  /** Coal plant: drop; large park: rise. */
  coalDrop: number;
  parkRise: number;
  /** The largest park term of any R tile with the park (Res cap 24, BALANCE §13). */
  parkTermMax: number;
  /**
   * The park term the lots already had (their mean) and the rise the cap leaves room for: min(10, 24 − it). Since P4-01
   * the young city may already have parks by the block (seed 3: 18 of 24), so the target is "≥ 10 within the cap".
   */
  parkTermBefore: number;
  parkRiseTarget: number;
  ok: boolean;
}

interface NeighbourPick {
  base: GameState;
  /** The R block and its R lots, the free block next to it, and the corner of the free block nearest the R block. */
  lots: number[];
  term: number;
  toward: (w: number, h: number) => TileCoord;
}

/** In the young city (year 6): the free block next to the R block with the lowest park term (at least 12 R lots). */
function neighbourPick(seed: number): NeighbourPick {
  const base = stateAt(seed, BRANCH.young);
  const layout = createLayout(base.world);
  const { world } = base;
  const at = (t: TileCoord): number => t.y * world.width + t.x;
  const isFree = (rect: TileRect): boolean =>
    rectTiles(rect).every((t) => world.zone[at(t)] === ZoneType.None && world.building[at(t)] === 0 && world.road[at(t)] === RoadType.None && world.powerLine[at(t)] === 0);
  const rTiles = (rect: TileRect): number[] => rectTiles(rect).map(at).filter((i) => world.zone[i] === ZoneType.R);
  let pick: { r: Block; free: Block; term: number; good: number } | null = null;
  for (const b of layout.blocks) {
    if (b.rect.w < 4 || b.rect.h < 4 || !isFree(b.rect)) continue;
    for (const n of layout.blocks) {
      if (n.side !== b.side || Math.abs(n.k - b.k) + Math.abs(n.ring - b.ring) !== 1) continue;
      const lots = rTiles(n.rect);
      if (lots.length < 12) continue;
      // P5-02: lots of SC4 capacities leave some blocks near a landfill or unbuilt at the young branch: a block desirable
      // enough for a plant's harm to show (≥ 40) with built homes goes first, then the lowest park term.
      const good = mean(lots.map((i) => world.desirability[i] ?? 0)) >= 40 && lots.some((i) => world.building[i] !== 0) ? 0 : 1;
      const term = mean(lots.map((i) => parkTermAt(base, i)));
      if (!pick || good < pick.good || (good === pick.good && term < pick.term)) pick = { r: n, free: b, term, good };
    }
  }
  must(pick !== null, `no free block next to homes on seed ${seed}`);
  const { r, free } = pick!;
  // The plant or park in the free block's corner nearest the R block.
  const toward = (w: number, h: number): TileCoord => {
    const cx = r.rect.x + r.rect.w / 2;
    const cy = r.rect.y + r.rect.h / 2;
    const x = cx < free.rect.x ? free.rect.x : cx > free.rect.x + free.rect.w ? free.rect.x + free.rect.w - w : free.rect.x + Math.floor((free.rect.w - w) / 2);
    const y = cy < free.rect.y ? free.rect.y : cy > free.rect.y + free.rect.h ? free.rect.y + free.rect.h - h : free.rect.y + Math.floor((free.rect.h - h) / 2);
    return { x, y };
  };
  return { base, lots: rTiles(r.rect), term: pick!.term, toward };
}

/** The park term of the R desirability on tile `i`. */
function parkTermAt(s: GameState, i: number): number {
  return parkEffectsAt(s, i % s.world.width, Math.floor(i / s.world.width)).value.R;
}

/** In the young city (year 6): a coal plant or a large park in the free block next to homes (see `neighbourPick`). */
export function neighbourScenario(seed: number): NeighbourResult {
  const { base, lots, term, toward } = neighbourPick(seed);
  const { world } = base;
  const parkTerm = parkTermAt;
  const twin = (kind: PlaceableKind | null): Autoplayer => {
    const p = branch(base, {
      0: (ctx) => {
        if (!kind) return;
        const spec = placeableSpec(kind);
        const t = toward(spec.w, spec.h);
        // P5-02: the young city of SC4 capacities has less money at hand; a loan pays for the plant as elsewhere.
        affordWithLoan(ctx, spec.cost);
        run(ctx, { type: 'placeBuilding', kind, x: t.x, y: t.y });
      },
    });
    p.runMonths(1);
    return p;
  };
  const runs = [twin(null), twin('coal_plant'), twin('large_park')];
  const desirability = runs.map((p) => round(mean(lots.map((i) => p.state.world.desirability[i] ?? 0)))) as [number, number, number];
  const withPark = runs[2]!.state;
  let parkTermMax = 0;
  for (let i = 0; i < world.width * world.height; i++) if (withPark.world.zone[i] === ZoneType.R) parkTermMax = Math.max(parkTermMax, parkTerm(withPark, i));
  const coalDrop = round(desirability[0] - desirability[1]);
  const parkRise = round(desirability[2] - desirability[0]);
  const parkTermBefore = round(term);
  const parkRiseTarget = round(Math.min(10, BALANCE.parks.cap.R - term));
  return {
    lots: lots.length,
    desirability,
    coalDrop,
    parkRise,
    parkTermMax: round(parkTermMax),
    parkTermBefore,
    parkRiseTarget,
    ok: coalDrop >= 15 && parkRise >= parkRiseTarget && parkTermMax <= BALANCE.parks.cap.R,
  };
}

// ---------------------------------------------------------------- the books

export interface BooksResult {
  /** Months whose budget report or waste mass report does not add up (must be none). */
  moneyIssues: number;
  massIssues: number;
  /** A copy through the save format at the end of year 10 and the city itself, both left alone 24 months: same hash. */
  continuation: boolean;
  ok: boolean;
}

/** The money and mass books of the 15-year run, and save/load continuation over 2 years. */
export function booksOf(seed: number): BooksResult {
  const main = reasonableRun(seed);
  let moneyIssues = 0;
  let massIssues = 0;
  for (const r of main.session.state.economy.history) if (monthReportIssue(r)) moneyIssues += 1;
  for (const m of main.months) if (!m.waste || massReportIssue(m.waste)) massIssues += 1;
  const base = stateAt(seed, BRANCH.mature);
  const copy = branch(base);
  const same = new Autoplayer({ seed, state: copyCity(base), strategy: new ScriptStrategy() });
  copy.runMonths(24);
  same.runMonths(24);
  const continuation = hashState(copy.state) === hashState(same.state);
  return { moneyIssues, massIssues, continuation, ok: moneyIssues === 0 && massIssues === 0 && continuation };
}

// ---------------------------------------------------------------- proto-4: the networks (PLAN proto-4 §6)

/** Seeds out of five on which sparks, bursts and the power strike must happen (PLAN proto-4 §6: at least three). */
export const NETWORK_SEEDS_MIN = 3;
/** Years of the long run (CLI `--long`, outside `npm test`). */
export const LONG_YEARS = 60;
/** Years 3–15 of the main run: the records of months 25..180 (the outage shares). */
const YEARS_3_15 = { from: 24, to: TARGET_YEARS * 12 } as const;

/** A power plant that pollutes the air (the fuel plants: gas, coal, oil). */
function fuelPlant(kind: string): boolean {
  return producesFor(kind) === 'power' && !burnsWaste(kind) && (placeableSpec(kind as PlaceableKind).air?.strength ?? 0) > 0;
}

/** Chebyshev distance from a footprint to a tile (0 inside). */
function distanceTo(r: TileRect, x: number, y: number): number {
  return Math.max(Math.max(0, r.x - x, x - (r.x + r.w - 1)), Math.max(0, r.y - y, y - (r.y + r.h - 1)));
}

export interface NetworkResult {
  /** Years 8–12: the lines' and pipes' upkeep / operating expenses (≤ 3 %). */
  upkeepShare: number;
  /** At year 15: power grids whose fuel plant reaches the zones only through power line tiles (≥ 1). */
  lineOnlyGrids: number;
  /** At year 15: R lots within the air radius of a fuel plant / all R lots (≤ 10 %). */
  homesInAir: number;
  /** Years 3–15: R/C/I building-months without power for a cause other than a rolling blackout, / all (≤ 1 %). */
  unpoweredShare: number;
  /** Years 3–15: stage 2+ R/C/I building-months without water / all stage 2+ (≤ 1 %). */
  dryShare: number;
  /** 15 years: the lowest condition of a plant or water building (≥ 70 %), the highest upkeep factor (≤ 1.05), explosions (0). */
  minCondition: number;
  maxUpkeepFactor: number;
  explosions: number;
  /** 15 years: the lowest power and water department funding (≥ 100 %), sparks, bursts and utility strike months (0). */
  minFunding: number;
  incidents: number;
  utilityStrikeMonths: number;
  ok: boolean;
}

/** The networks of the reasonable city (PLAN proto-4 §6: networks are cheap, power and water by SC4, wear in 15 years). */
export function networksOf(seed: number): NetworkResult {
  const main = reasonableRun(seed);
  const months = main.months;
  const mature = months.slice(MATURE.from, MATURE.to);
  const later = months.slice(YEARS_3_15.from, YEARS_3_15.to);
  const sum = (xs: readonly MonthRecord[], f: (r: MonthRecord) => number): number => xs.reduce((a, r) => a + f(r), 0);
  const upkeepShare = sum(mature, (r) => r.networks.lineUpkeep + r.networks.pipeUpkeep) / Math.max(1, sum(mature, (r) => r.expenses));
  const state = main.state;
  const { world } = state;
  // A fuel plant's grid without the line tiles (P4-01 conductors, the lines taken off): no R/C/I zone in it, while the
  // real grid has some — the plant reaches the zones only through its line.
  const noLines = labelGrids({ ...world, powerLine: new Uint8Array(world.powerLine.length) });
  const withLines = labelGrids(world);
  const zonesOf = (label: Int32Array | Uint16Array | Uint32Array | number[], g: number): number => {
    let n = 0;
    for (let i = 0; i < world.zone.length; i++) if (label[i] === g && (world.zone[i] === ZoneType.R || world.zone[i] === ZoneType.C || world.zone[i] === ZoneType.I)) n += 1;
    return n;
  };
  const grids = new Set<number>();
  for (const b of state.buildings) {
    if (b.state !== 'active' || !fuelPlant(b.kind)) continue;
    const i = b.y * world.width + b.x;
    if (zonesOf(noLines.label, noLines.label[i]!) === 0 && zonesOf(withLines.label, withLines.label[i]!) > 0) grids.add(withLines.label[i]!);
  }
  const fuel = state.buildings.filter((b) => b.state === 'active' && fuelPlant(b.kind));
  let rLots = 0;
  let inAir = 0;
  for (let i = 0; i < world.zone.length; i++) {
    if (world.zone[i] !== ZoneType.R) continue;
    rLots += 1;
    const x = i % world.width;
    const y = (i - x) / world.width;
    if (fuel.some((b) => distanceTo(b, x, y) <= (placeableSpec(b.kind as PlaceableKind).air?.radius ?? 0))) inAir += 1;
  }
  const minCondition = Math.min(100, ...months.map((r) => r.networks.minCondition ?? 100));
  const maxUpkeepFactor = Math.max(1, ...months.map((r) => r.networks.maxUpkeepFactor));
  const explosions = sum(months, (r) => r.networks.explosions);
  const minFunding = Math.min(...months.map((r) => Math.min(r.funding.power, r.funding.water)));
  const incidents = sum(months, (r) => r.networks.sparks + r.networks.bursts);
  const utilityStrikeMonths = sum(months, (r) => r.networks.utilityStrikes);
  const unpoweredShare = sum(later, (r) => r.networks.unpowered) / Math.max(1, sum(later, (r) => r.networks.rci));
  const dryShare = sum(later, (r) => r.networks.dry) / Math.max(1, sum(later, (r) => r.networks.stage2));
  const homesInAir = rLots === 0 ? 0 : inAir / rLots;
  return {
    upkeepShare: round(upkeepShare, 4),
    lineOnlyGrids: grids.size,
    homesInAir: round(homesInAir, 3),
    unpoweredShare: round(unpoweredShare, 4),
    dryShare: round(dryShare, 4),
    minCondition,
    maxUpkeepFactor: round(maxUpkeepFactor, 3),
    explosions,
    minFunding,
    incidents,
    utilityStrikeMonths,
    ok:
      upkeepShare <= 0.03 && grids.size >= 1 && homesInAir <= 0.1 && unpoweredShare <= 0.01 && dryShare <= 0.01 &&
      minCondition >= 70 && maxUpkeepFactor <= 1.05 && explosions === 0 && minFunding >= 100 && incidents === 0 && utilityStrikeMonths === 0,
  };
}

export interface ShrinkResult {
  /** The water department's level that brings supply to ~90 % of use, and the share it gives. */
  level: number;
  share: number;
  /** R/C/I with and without water in reach of a network that is short. */
  wet: number;
  dry: number;
  /** Networks where a building without water is nearer the pipes than one with it (must be none). */
  violations: number;
  ok: boolean;
}

/**
 * The mature city with the water department's level cut so its pumps give ~90 % of the use (AP-37: output follows
 * the level): in every network that is short, no building without water is nearer its pipes than one with water
 * (AP-27, the radius shrinks). Measured at once: `setFunding` of water recomputes the networks.
 */
export function shrinkScenario(seed: number): ShrinkResult {
  const base = stateAt(seed, BRANCH.mature);
  const p = branch(base);
  const ctx: StrategyContext = { state: p.state, month: 0, dispatch: (c) => p.session.dispatch(c), preview: (c) => p.session.preview(c) };
  const { step } = BALANCE.funding;
  // The level (a step of 5) whose supply comes nearest 90 % of the use: tried in turn, each recomputes the networks.
  const shareAt = (level: number): number => {
    run(ctx, { type: 'setFunding', department: 'water', level });
    return p.state.stats.waterDemand > 0 ? p.state.stats.waterSupply / p.state.stats.waterDemand : 1;
  };
  let level: number = BALANCE.funding.default;
  let bestGap = Infinity;
  for (let l = step; l <= BALANCE.funding.default; l += step) {
    const gap = Math.abs(shareAt(l) - 0.9);
    if (gap < bestGap) {
      bestGap = gap;
      level = l;
    }
  }
  run(ctx, { type: 'setFunding', department: 'water', level });
  const state = p.state;
  const { world } = state;
  const field = waterFieldOf(state);
  const byNetwork = new Map<number, { wetMax: number; dryMin: number }>();
  let wet = 0;
  let dry = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const { network, dist } = footprintWater(world, field, b);
    if (network === 0 || dist === UNWATERED) continue;
    const g = state.stats.waterGrids[network - 1];
    if (!g || g.supply <= 0 || g.demand <= g.supply) continue;
    const n = byNetwork.get(network) ?? { wetMax: -1, dryMin: Infinity };
    if (world.water[b.y * world.width + b.x] === 1) {
      wet += 1;
      n.wetMax = Math.max(n.wetMax, dist);
    } else {
      dry += 1;
      n.dryMin = Math.min(n.dryMin, dist);
    }
    byNetwork.set(network, n);
  }
  const violations = [...byNetwork.values()].filter((n) => n.dryMin < n.wetMax).length;
  const share = round(state.stats.waterDemand > 0 ? state.stats.waterSupply / state.stats.waterDemand : 1, 3);
  return { level, share, wet, dry, violations, ok: share >= 0.85 && share <= 0.95 && dry > 0 && violations === 0 };
}

export interface WaterPollutionResult {
  /** Homes within 4 tiles of a coal plant set next to them: their mean water pollution with it, and with a treatment plant too. */
  homes: number;
  pollution: number;
  treated: number;
  /** Their mean health 24 months later: with the treatment plant, without (the twin). */
  health: [number, number];
  /**
   * A pump among a coal plant, an oil plant and a waste-to-energy plant: water pollution on it with those three
   * (`pumpThree`); their SC4 strengths add up to 430 on their footprints (BALANCE §14 P), so coal plants are added beside
   * it until it is above 512 (`extraCoal`, DECISIONS P4-D21); then whether it pumps, before and after a treatment plant.
   */
  pumpThree: number;
  extraCoal: number;
  pump: number;
  pumpTreated: number;
  pumpStopped: boolean;
  pumpWorks: boolean;
  ok: boolean;
}

/** Mean of `f` over the active homes of `ids` in `state`. */
function homesMean(state: GameState, ids: ReadonlySet<number>, f: (b: GameState['buildings'][number]) => number): number {
  const xs = state.buildings.filter((b) => ids.has(b.id) && b.state === 'active' && b.kind === 'R').map(f);
  return mean(xs);
}

/**
 * Water pollution (PLAN proto-4 §6, AP-31…AP-33). In the young city: a coal plant in the free block next to homes (as
 * the desirability target), the homes within 4 tiles of it; twins with and without a treatment plant within 48 tiles,
 * 24 months. In the mature city: a pump at the most polluted free tile, then a coal plant, an oil plant and a
 * waste-to-energy plant on the free land nearest it; then a treatment plant.
 */
export function waterPollutionScenario(seed: number): WaterPollutionResult {
  const { base: young, toward } = neighbourPick(seed);
  const homes = new Set<number>();
  const coal = { ...toward(4, 4), w: 4, h: 4 };
  for (const b of young.buildings) if (b.state === 'active' && b.kind === 'R' && rectsGap(b, coal) <= 4) homes.add(b.id);
  must(homes.size > 0, `no homes within 4 tiles of the coal plant on seed ${seed}`);
  let treatmentAt: TileCoord | null = null;
  const twin = (treat: boolean): Autoplayer => {
    const p = branch(young, {
      0: (ctx) => {
        affordWithLoan(ctx, placeableSpec('coal_plant').cost + (treat ? placeableSpec('water_treatment').cost : 0));
        run(ctx, { type: 'placeBuilding', kind: 'coal_plant', x: coal.x, y: coal.y });
        if (!treat) return;
        treatmentAt = freeSpot(ctx.state, 'water_treatment', { x: coal.x + 2, y: coal.y + 2 });
        must(treatmentAt !== null, `no spot for a treatment plant on seed ${seed}`);
        run(ctx, { type: 'placeBuilding', kind: 'water_treatment', x: treatmentAt!.x, y: treatmentAt!.y });
      },
    });
    p.runMonths(24);
    return p;
  };
  const without = twin(false);
  const withTreatment = twin(true);
  const at = (s: GameState): number => homesMean(s, homes, (b) => footprintWaterPollution(waterPollutionField(s), s.world.width, b));
  const pollution = round(at(without.state));
  const treated = round(at(withTreatment.state));
  const health: [number, number] = [round(homesMean(withTreatment.state, homes, (b) => b.health)), round(homesMean(without.state, homes, (b) => b.health))];
  const treatedDistance = treatmentAt ? rectsGap({ ...(treatmentAt as TileCoord), w: 7, h: 6 }, coal) : Infinity;
  const pumpResult = pumpScenario(seed);
  return {
    homes: homes.size,
    pollution,
    treated,
    health,
    ...pumpResult,
    ok:
      pollution >= 100 && treated <= 0 && treatedDistance <= 48 && health[0] - health[1] >= 5 &&
      pumpResult.pump > BALANCE.waterPollution.pumpStopsAbove && pumpResult.pumpStopped && pumpResult.pumpWorks,
  };
}

/** Chebyshev gap between two footprints (1: side by side). */
function rectsGap(a: TileRect, b: TileRect): number {
  const dx = Math.max(0, a.x - (b.x + b.w - 1), b.x - (a.x + a.w - 1));
  const dy = Math.max(0, a.y - (b.y + b.h - 1), b.y - (a.y + a.h - 1));
  return Math.max(dx, dy);
}

/**
 * A free 9×9 square with a road just outside the middle of one of its sides (row by row; null: none), and the street
 * from that road to the square's centre (the centre itself left free).
 */
function freeSquareByRoad(state: GameState): { x: number; y: number; arm: TileCoord[] } | null {
  const { world } = state;
  const free = (x: number, y: number): boolean => {
    const i = y * world.width + x;
    return world.road[i] === RoadType.None && world.zone[i] === ZoneType.None && world.building[i] === 0 && world.powerLine[i] === 0;
  };
  const road = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < world.width && y < world.height && world.road[y * world.width + x] !== RoadType.None;
  for (let y = 0; y + 9 <= world.height; y++) {
    for (let x = 0; x + 9 <= world.width; x++) {
      let ok = true;
      for (let dy = 0; dy < 9 && ok; dy++) for (let dx = 0; dx < 9 && ok; dx++) ok = free(x + dx, y + dy);
      if (!ok) continue;
      const k = [0, 1, 2, 3];
      if (road(x + 4, y - 1)) return { x, y, arm: k.map((d) => ({ x: x + 4, y: y + d })) };
      if (road(x + 4, y + 9)) return { x, y, arm: k.map((d) => ({ x: x + 4, y: y + 8 - d })) };
      if (road(x - 1, y + 4)) return { x, y, arm: k.map((d) => ({ x: x + d, y: y + 4 })) };
      if (road(x + 9, y + 4)) return { x, y, arm: k.map((d) => ({ x: x + 8 - d, y: y + 4 })) };
    }
  }
  return null;
}

/**
 * In the mature city, on a free 9×9 square by a road: a street from that road to the centre, a coal plant, an
 * oil plant and a waste-to-energy plant in three corners and a pump in the centre (one tile from each), then — while it
 * is not above 512 — a second coal plant in the fourth corner (the three give at most 430 on their footprints, BALANCE
 * §14 P: DECISIONS P4-D21); then a treatment plant.
 */
function pumpScenario(seed: number): Pick<WaterPollutionResult, 'pumpThree' | 'extraCoal' | 'pump' | 'pumpTreated' | 'pumpStopped' | 'pumpWorks'> {
  const base = stateAt(seed, BRANCH.mature);
  const sq = freeSquareByRoad(base);
  must(sq !== null, `no free 9×9 square by a road on seed ${seed}`);
  const { x, y, arm } = sq!;
  const corners: [PlaceableKind, number, number][] = [
    ['coal_plant', x, y],
    ['oil_plant', x + 5, y],
    ['waste_to_energy', x, y + 5],
  ];
  const p = branch(base, {
    0: (ctx) => {
      run(ctx, { type: 'buildRoad', path: arm });
      for (const [kind, cx, cy] of corners) {
        affordWithLoan(ctx, placeableSpec(kind).cost);
        run(ctx, { type: 'placeBuilding', kind, x: cx, y: cy });
      }
      affordWithLoan(ctx, placeableSpec('water_pump').cost);
      run(ctx, { type: 'placeBuilding', kind: 'water_pump', x: x + 4, y: y + 4 });
    },
  });
  p.runMonths(6);
  const ctx: StrategyContext = { state: p.state, month: 0, dispatch: (c) => p.session.dispatch(c), preview: (c) => p.session.preview(c) };
  const pumpOf = (s: GameState) => s.buildings.find((b) => b.kind === 'water_pump' && b.x === x + 4 && b.y === y + 4)!;
  const pumpField = (s: GameState): number => footprintWaterPollution(waterPollutionField(s), s.world.width, pumpOf(s));
  const pumpThree = round(pumpField(p.state));
  let extraCoal = 0;
  if (pumpField(p.state) <= BALANCE.waterPollution.pumpStopsAbove) {
    affordWithLoan(ctx, placeableSpec('coal_plant').cost);
    run(ctx, { type: 'placeBuilding', kind: 'coal_plant', x: x + 5, y: y + 5 });
    extraCoal = 1;
    p.runMonths(6);
  }
  const pump = round(pumpField(p.state));
  const pumpStopped = pumpPolluted(waterPollutionField(p.state), p.state.world.width, pumpOf(p.state));
  affordWithLoan(ctx, placeableSpec('water_treatment').cost);
  const t = freeSpot(p.state, 'water_treatment', { x: x + 4, y: y + 4 });
  must(t !== null, `no spot for a treatment plant by the pump on seed ${seed}`);
  run(ctx, { type: 'placeBuilding', kind: 'water_treatment', x: t!.x, y: t!.y });
  p.runMonths(6);
  const pumpTreated = round(pumpField(p.state));
  const pumpWorks = !pumpPolluted(waterPollutionField(p.state), p.state.world.width, pumpOf(p.state));
  return { pumpThree, extraCoal, pump, pumpTreated, pumpStopped, pumpWorks };
}

export interface IncidentResult {
  /** Power line tiles in the branch (≥ 50; lines are added on free land if the city has fewer). */
  lineTiles: number;
  /** Sparks in 24 months at power 40 % / 50 % / 100 %. */
  sparks: [number, number, number];
  /** Pipe bursts in 24 months at water 40 % / 50 % / 100 %; broken tiles left after the first close at 95 %. */
  bursts: [number, number, number];
  brokenAfterRepair: number;
  /** Power at 50 % for 24 months: the month a strike started (null: none), the same at 100 %, its longest run of closes. */
  strikeAt50: number | null;
  strikeAt100: number | null;
  longestStrike: number;
  /** The per-seed half: none at 50 % and up, the repair, strikes at most 12 closes and none at 100 %. */
  ok: boolean;
}

/** Free tiles of the map (no road, zone, building or line) in straight runs, row by row: lines to reach `count` tiles. */
function freeLineRuns(state: GameState, count: number): TileCoord[][] {
  const { world } = state;
  const runs: TileCoord[][] = [];
  let total = 0;
  for (let y = 0; y < world.height && total < count; y++) {
    let piece: TileCoord[] = [];
    for (let x = 0; x <= world.width; x++) {
      const i = y * world.width + x;
      const free = x < world.width && world.road[i] === RoadType.None && world.zone[i] === ZoneType.None && world.building[i] === 0 && world.powerLine[i] === 0;
      if (free && total + piece.length < count) {
        piece.push({ x, y });
        continue;
      }
      if (piece.length > 0) {
        runs.push(piece);
        total += piece.length;
      }
      piece = [];
    }
  }
  return runs;
}

const incidentRuns = new Map<number, IncidentResult>();

/** Sparks, pipe bursts and the power strike of the mature city (PLAN proto-4 §6); cached (a pure function of the seed). */
export function incidentScenario(seed: number): IncidentResult {
  let r = incidentRuns.get(seed);
  if (!r) {
    r = incidentsOf(seed);
    incidentRuns.set(seed, r);
  }
  return r;
}

function incidentsOf(seed: number): IncidentResult {
  const base = stateAt(seed, BRANCH.mature);
  let lineTiles = 0;
  for (const v of base.world.powerLine) if (v !== 0) lineTiles += 1;
  const extra = freeLineRuns(base, Math.max(0, 50 - lineTiles));
  for (const path of extra) lineTiles += path.length;
  const levels = [40, 50, 100] as const;
  const sparkRun = (level: number): number => {
    const p = branch(base, {
      0: (ctx) => {
        for (const path of extra) run(ctx, { type: 'buildPowerLine', path });
        run(ctx, { type: 'setFunding', department: 'power', level });
      },
    });
    p.runMonths(24);
    return p.months.reduce((a, r) => a + r.networks.sparks, 0);
  };
  const sparks = levels.map(sparkRun) as [number, number, number];
  let brokenAfterRepair = 0;
  const burstRun = (level: number): number => {
    const p = branch(base, { 0: (ctx) => run(ctx, { type: 'setFunding', department: 'water', level }) });
    p.runMonths(24);
    const n = p.months.reduce((a, r) => a + r.networks.bursts, 0);
    if (level === 40) {
      const ctx: StrategyContext = { state: p.state, month: 0, dispatch: (c) => p.session.dispatch(c), preview: (c) => p.session.preview(c) };
      run(ctx, { type: 'setFunding', department: 'water', level: 95 });
      p.runMonths(1);
      brokenAfterRepair = p.months.at(-1)!.networks.brokenPipes;
    }
    return n;
  };
  const bursts = levels.map(burstRun) as [number, number, number];
  let longestStrike = 0;
  const strikeRun = (level: number): number | null => {
    const p = branch(base, { 0: (ctx) => run(ctx, { type: 'setFunding', department: 'power', level }) });
    let first: number | null = null;
    let streak = 0;
    for (let m = 1; m <= 24; m++) {
      p.runMonths(1);
      if (p.state.economy.strikes.power) {
        first ??= m;
        streak += 1;
        longestStrike = Math.max(longestStrike, streak);
      } else streak = 0;
    }
    return first;
  };
  const strikeAt50 = strikeRun(50);
  const strikeAt100 = strikeRun(100);
  return {
    lineTiles,
    sparks,
    bursts,
    brokenAfterRepair,
    strikeAt50,
    strikeAt100,
    longestStrike,
    ok: lineTiles >= 50 && sparks[1] === 0 && sparks[2] === 0 && bursts[1] === 0 && bursts[2] === 0 && brokenAfterRepair === 0 && strikeAt100 === null && longestStrike <= BALANCE.utilityStrikes.months,
  };
}

export interface LongResult {
  seed: number;
  years: number;
  /** The lowest condition any plant or water building reached (≤ 10 % on at least one), explosions, replacements. */
  minCondition: number;
  explosions: number;
  /** After each explosion: months until no R/C/I is dark (≤ 3) and the population's drop over the next year (≤ 5 %). */
  recoveries: { month: number; darkMonths: number; drop: number }[];
  population: number;
  ok: boolean;
}

/** The reasonable city over 60 years (CLI `--long`): plants age to the end of their life and are replaced (PLAN §6). */
export function longRun(seed: number, years = LONG_YEARS, onMonth?: (r: MonthRecord) => void): LongResult {
  const p = new Autoplayer({ seed, strategy: createStrategy('reasonable') });
  const dark: number[] = [];
  p.runYears(years, (r) => {
    const s = p.state;
    let d = 0;
    for (const b of s.buildings) if (b.state === 'active' && isZoneKey(b.kind) && s.world.power[b.y * s.world.width + b.x] !== 1) d += 1;
    dark.push(d);
    onMonth?.(r);
  });
  const months = p.months;
  const minCondition = Math.min(100, ...months.map((r) => r.networks.minCondition ?? 100));
  const recoveries: LongResult['recoveries'] = [];
  months.forEach((r, k) => {
    if (r.networks.explosions === 0) return;
    let darkMonths = 0;
    for (let j = k; j < months.length && dark[j]! > 0; j++) darkMonths += 1;
    const before = months[Math.max(0, k - 1)]!.population;
    const after = Math.min(...months.slice(k, k + 12).map((m) => m.population));
    recoveries.push({ month: r.month, darkMonths, drop: round(before > 0 ? 1 - after / before : 0, 3) });
  });
  const explosions = months.reduce((a, r) => a + r.networks.explosions, 0);
  return {
    seed,
    years,
    minCondition,
    explosions,
    recoveries,
    population: months.at(-1)!.population,
    ok: minCondition <= 10 && recoveries.every((x) => x.darkMonths <= 3 && x.drop <= 0.05),
  };
}

/** The long runs over the seeds: every one's own half, and replaced before it exploded on at least four of five. */
export function longOk(results: readonly LongResult[]): boolean {
  return results.every((r) => r.ok) && results.filter((r) => r.explosions === 0).length >= Math.min(4, results.length);
}

export function formatLong(results: readonly LongResult[]): string {
  const lines = ['| Long run (PLAN §6) | ' + results.map((r) => `seed ${r.seed}`).join(' | ') + ' |', '| --- | ' + results.map(() => '---').join(' | ') + ' |'];
  lines.push(`| ${LONG_YEARS} y: lowest condition (≤ 10 %) | ${results.map((r) => `${r.minCondition <= 10 ? 'PASS' : 'FAIL'} ${r.minCondition}%`).join(' | ')} |`);
  lines.push(`| explosions; dark months / drop after each | ${results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.explosions}${r.recoveries.map((x) => `; ${x.darkMonths} mo / ${Math.round(x.drop * 1000) / 10}%`).join('')}`).join(' | ')} |`);
  lines.push(`| population at ${LONG_YEARS} y | ${results.map((r) => String(r.population)).join(' | ')} |`);
  lines.push('', `Replaced before an explosion on ${results.filter((r) => r.explosions === 0).length} of ${results.length} seeds (${longOk(results) ? 'PASS' : 'FAIL'}: at least 4 of 5).`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- the report

export interface SeedReport {
  seed: number;
  growth: GrowthResult;
  finance: FinanceResult;
  funding: FundingResult[];
  strikes: StrikeResult;
  loans: LoanResult;
  ordinances: OrdinanceResult;
  fires: FireResult;
  waste: WasteResult;
  power: PowerResult;
  neighbours: NeighbourResult;
  allOrdinances: AllOrdinancesResult;
  books: BooksResult;
  /** Proto-4 (P4-08). */
  networks: NetworkResult;
  shrink: ShrinkResult;
  waterPollution: WaterPollutionResult;
  incidents: IncidentResult;
}

export function seedReport(seed: number): SeedReport {
  const main = reasonableRun(seed).months;
  return {
    seed,
    growth: growthOf(main),
    finance: financeOf(main),
    funding: SERVICE_KINDS.map((d) => fundingScenario(seed, d)),
    strikes: strikeScenario(seed),
    loans: loanScenario(seed),
    ordinances: ordinanceScenario(seed),
    fires: fireScenario(seed),
    waste: wasteScenario(seed),
    power: powerScenario(seed),
    neighbours: neighbourScenario(seed),
    allOrdinances: allOrdinancesScenario(seed),
    books: booksOf(seed),
    networks: networksOf(seed),
    shrink: shrinkScenario(seed),
    waterPollution: waterPollutionScenario(seed),
    incidents: incidentScenario(seed),
  };
}

/** Whether every per-seed target of the seed holds (the strike count is over seeds: `strikesOk`). */
export function seedOk(r: SeedReport): boolean {
  return [
    r.growth, r.finance, ...r.funding, r.strikes, r.loans, r.ordinances, r.fires, r.waste, r.power, r.neighbours, r.allOrdinances, r.books,
    r.networks, r.shrink, r.waterPollution, r.incidents,
  ].every((x) => x.ok);
}

/**
 * The proto-4 targets over the seeds (PLAN proto-4 §6 «на ≥ 3 из 5 seed»): a spark at power 40 %, a burst at water
 * 40 %, a strike of the power department at 50 % — each on at least `NETWORK_SEEDS_MIN` seeds.
 */
export function networkSeedsOk(reports: readonly SeedReport[]): { sparks: number; bursts: number; strikes: number; ok: boolean } {
  const sparks = reports.filter((r) => r.incidents.sparks[0] > 0).length;
  const bursts = reports.filter((r) => r.incidents.bursts[0] > 0).length;
  const strikes = reports.filter((r) => r.incidents.strikeAt50 !== null).length;
  const min = Math.min(NETWORK_SEEDS_MIN, reports.length);
  return { sparks, bursts, strikes, ok: sparks >= min && bursts >= min && strikes >= min };
}

/** Police at 50 % struck on at least `STRIKE_SEEDS_MIN` seeds (PLAN §6 «хотя бы на 3 seed из 5»). */
export function strikesOk(reports: readonly SeedReport[]): boolean {
  return reports.filter((r) => r.strikes.at50 !== null).length >= Math.min(STRIKE_SEEDS_MIN, reports.length);
}

const yes = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');
const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;
const years = (m: number | null): string => (m === null ? 'never' : `${(m / 12).toFixed(1)} y`);

/** The PLAN §6 report: one row per target, one column per seed, measured values next to PASS/FAIL (Markdown). */
export function formatReport(reports: readonly SeedReport[]): string {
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
  line('no loan before P ≥ 2 000', (r) => [r.growth.month2000 !== null && r.growth.loansBefore2000 === 0, `${years(r.growth.month2000)}, ${r.growth.loansBefore2000} loans`]);
  line('y 8–12: coverage P/F/E/H (P, E, H ≥ 80%)', (r) => [r.finance.covered, SERVICE_KINDS.map((s) => Math.round(r.finance.coverage[s] * 100)).join('/')]);
  line('y 8–12: operating surplus 5–25% of taxes', (r) => [r.finance.surplusShare >= 0.05 && r.finance.surplusShare <= 0.25, pct(r.finance.surplusShare)]);
  line('y 8–12: services > any other line but power', (r) => [
    r.finance.services > r.finance.largestOther.amount,
    `$${Math.round(r.finance.services / 60)} > ${r.finance.largestOther.line} $${Math.round(r.finance.largestOther.amount / 60)} a month`,
  ]);
  for (const f of SERVICE_KINDS) {
    line(`${f} 0/50/100/120 %: upkeep; capacity; 120 vs 100`, (r) => {
      const x = r.funding.find((y) => y.department === f)!;
      return [x.ok, `$${x.upkeep.join('/')}; ${x.capacity.join('/')}; ×${x.costRatio} / ×${x.effectRatio}`];
    });
  }
  line('police 50 % / 100 % 24 mo: strike month', (r) => [r.strikes.ok, `${r.strikes.at50 ?? 'none'} / ${r.strikes.at100 ?? 'none'}`]);
  line('stress: loans; debt at 15 y; overpayment', (r) => [
    r.loans.ok,
    `${r.loans.draws.map((d) => `$${d.amount}@${d.month}`).join(' ')}; $${r.loans.debtAtEnd}; ${pct(r.loans.overpayment)} (annuity ${pct(annuityOverpayment())})`,
  ]);
  line('3 crime ordinances 12 mo: home crime; drop 10–20%', (r) => [r.ordinances.ok, `${r.ordinances.crime.join(' → ')}; ${pct(r.ordinances.drop)}`]);
  line('all ordinances 12 mo: worst / mean net', (r) => [
    r.allOrdinances.ok,
    `$${r.allOrdinances.worstNet} / $${r.allOrdinances.meanNet} (line $${r.allOrdinances.ordinanceLine}${r.allOrdinances.built.length ? `, +${r.allOrdinances.built.join(', ')}` : ''})`,
  ]);
  line('fires 15 y: covered; burnt with / without (×3)', (r) => [r.fires.ok, `${pct(r.fires.covered)}; ${r.fires.burnt.join(' / ')} of ${r.fires.fires.join(' / ')}`]);
  line('waste y 8–12: street max; recycling drop (SC4)', (r) => [
    r.waste.street.max <= 0.01 * Math.max(1, r.waste.generation[0] + r.waste.generation[1]) && Math.abs(r.waste.recyclingDrop - r.waste.recyclingExpected) <= 0.01,
    `${r.waste.street.max}; ${pct(r.waste.recyclingDrop)} (${pct(r.waste.recyclingExpected)})`,
  ]);
  line('WTE: MWh = 10 × burnt; at 0 % funding', (r) => [
    r.waste.wteOutput > 0 && r.waste.wteOutput === r.waste.wteFromBurnt && r.waste.wteUnfunded === 0,
    `${r.waste.wteOutput} = ${r.waste.wteFromBurnt}; ${r.waste.wteUnfunded}`,
  ]);
  line('power ≤ 90 % 12 mo: supply; longest dark (≤ 2)', (r) => [r.power.ok, `${pct(r.power.supplyShare)}; ${r.power.longestDark} mo (${r.power.darkBuildings} dark once)`]);
  line('coal plant / large park next to homes', (r) => [
    r.neighbours.ok,
    `−${r.neighbours.coalDrop} / +${r.neighbours.parkRise} (park term ≤ ${r.neighbours.parkTermMax})`,
  ]);
  line('books: money / mass issues; save-load continuation', (r) => [
    r.books.ok,
    `${r.books.moneyIssues}/${r.books.massIssues}; ${r.books.continuation ? 'same' : 'differs'}`,
  ]);
  // Proto-4 (P4-08): the networks.
  line('y 8–12: lines + pipes upkeep (≤ 3% of expenses)', (r) => [r.networks.upkeepShare <= 0.03, pct(r.networks.upkeepShare)]);
  line('y 15: grids with a plant only by line (≥ 1); R lots in fuel plants\' air (≤ 10%)', (r) => [
    r.networks.lineOnlyGrids >= 1 && r.networks.homesInAir <= 0.1,
    `${r.networks.lineOnlyGrids}; ${pct(r.networks.homesInAir)}`,
  ]);
  line('y 3–15: R/C/I unpowered (not blackout); stage 2+ dry (≤ 1%)', (r) => [
    r.networks.unpoweredShare <= 0.01 && r.networks.dryShare <= 0.01,
    `${pct(r.networks.unpoweredShare)}; ${pct(r.networks.dryShare)}`,
  ]);
  line('15 y wear: lowest condition (≥ 70%); upkeep (≤ ×1.05); explosions', (r) => [
    r.networks.minCondition >= 70 && r.networks.maxUpkeepFactor <= 1.05 && r.networks.explosions === 0,
    `${r.networks.minCondition}%; ×${r.networks.maxUpkeepFactor}; ${r.networks.explosions}`,
  ]);
  line('15 y: power/water funding (≥ 100); sparks + bursts; utility strikes', (r) => [
    r.networks.minFunding >= 100 && r.networks.incidents === 0 && r.networks.utilityStrikeMonths === 0,
    `${r.networks.minFunding}%; ${r.networks.incidents}; ${r.networks.utilityStrikeMonths}`,
  ]);
  line('water ~90 %: level; share; dry nearer than wet', (r) => [r.shrink.ok, `${r.shrink.level}%; ${pct(r.shrink.share)}; ${r.shrink.violations} (${r.shrink.dry} dry)`]);
  line('coal by homes: water (≥ 100) → treated (≤ 0); health with / without', (r) => [
    r.waterPollution.pollution >= 100 && r.waterPollution.treated <= 0 && r.waterPollution.health[0] - r.waterPollution.health[1] >= 5,
    `${r.waterPollution.pollution} → ${r.waterPollution.treated}; ${r.waterPollution.health.join(' / ')}`,
  ]);
  line('pump by coal, oil, WTE (+ coal to > 512): stops; treated pumps', (r) => [
    r.waterPollution.pump > 512 && r.waterPollution.pumpStopped && r.waterPollution.pumpWorks,
    `${r.waterPollution.pumpThree} (+${r.waterPollution.extraCoal} coal: ${r.waterPollution.pump}) ${r.waterPollution.pumpStopped ? 'stopped' : 'pumps'} → ${r.waterPollution.pumpTreated} ${r.waterPollution.pumpWorks ? 'pumps' : 'stopped'}`,
  ]);
  line('sparks at power 40 / 50 / 100 % (24 mo, lines)', (r) => [r.incidents.lineTiles >= 50 && r.incidents.sparks[1] === 0 && r.incidents.sparks[2] === 0, `${r.incidents.sparks.join(' / ')} (${r.incidents.lineTiles} tiles)`]);
  line('bursts at water 40 / 50 / 100 %; broken after 95 %', (r) => [
    r.incidents.bursts[1] === 0 && r.incidents.bursts[2] === 0 && r.incidents.brokenAfterRepair === 0,
    `${r.incidents.bursts.join(' / ')}; ${r.incidents.brokenAfterRepair}`,
  ]);
  line('power strike at 50 % / 100 %; longest (≤ 12)', (r) => [
    r.incidents.strikeAt100 === null && r.incidents.longestStrike <= 12,
    `${r.incidents.strikeAt50 ?? 'none'} / ${r.incidents.strikeAt100 ?? 'none'}; ${r.incidents.longestStrike}`,
  ]);
  const struck = reports.filter((r) => r.strikes.at50 !== null).length;
  lines.push('', `Police at 50 % struck on ${struck} of ${reports.length} seeds (${yes(strikesOk(reports))}: at least ${STRIKE_SEEDS_MIN} of 5).`);
  const n = networkSeedsOk(reports);
  lines.push(
    `Sparks at power 40 % on ${n.sparks}, bursts at water 40 % on ${n.bursts}, power strikes at 50 % on ${n.strikes} of ${reports.length} seeds (${yes(n.ok)}: each at least ${NETWORK_SEEDS_MIN} of 5).`,
  );
  return lines.join('\n');
}
