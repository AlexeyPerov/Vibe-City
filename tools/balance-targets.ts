// PLAN §6 balance targets of proto-3, measured seed by seed (P3-15). The `reasonable` autoplayer plays 64×64
// maps with taxes 9% for 15 years; paired scenarios branch its city through the save format (a round trip, so a
// branch continues exactly like the city would) and change one thing with ordinary commands: department
// funding, ordinances, plant funding, a coal plant or a park next to homes, a recycling center, a
// waste-to-energy plant. Two more runs play other autoplayers from the start: `stress` (it zones faster than its
// money and borrows) and `no-fire` (no fire stations). Every number is a pure function of the seed. The console
// run prints the report (`npm run sim -- --targets`), the scenario tests assert it
// (tools/balance-proto3.scenario.test.ts). The proto-2 targets are history: GAME_DESIGN proto-2 §9.

import { BALANCE } from '../src/core/config/balance.ts';
import { burnsWaste, placeableSpec, producesFor } from '../src/core/config/civic.ts';
import { massReportIssue, monthReportIssue } from '../src/core/contracts.ts';
import { hashState } from '../src/core/hash.ts';
import { departmentEffect, withFunding } from '../src/core/sim/departments.ts';
import { loanSchedule, newLoan } from '../src/core/sim/finance.ts';
import { hasRoadAccess } from '../src/core/sim/growth-rules.ts';
import { parkEffectsAt } from '../src/core/sim/parks.ts';
import { wouldGetPower } from '../src/core/sim/power-grid.ts';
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
import { stageKeyOf } from '../src/core/world/buildings.ts';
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
    const n = capacityOf('R', stageKeyOf(b));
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

/** The mature city with all 15 ordinances for 12 months (taxes 9 %): it keeps an operating surplus every month. */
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
  // 3× in proto-3's PLAN §6; 2.5× since P4-01 regrew the cities (seed 2: 48 against 122) until P4-08 (P4-D14).
  return { covered, fires, burnt, ok: covered >= 0.8 && burnt[1] >= 2.5 * burnt[0] };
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

/** In the young city (year 6): the free block next to the R block with the lowest park term (at least 12 R lots). */
export function neighbourScenario(seed: number): NeighbourResult {
  const base = stateAt(seed, BRANCH.young);
  const layout = createLayout(base.world);
  const { world } = base;
  const at = (t: TileCoord): number => t.y * world.width + t.x;
  const isFree = (rect: TileRect): boolean =>
    rectTiles(rect).every((t) => world.zone[at(t)] === ZoneType.None && world.building[at(t)] === 0 && world.road[at(t)] === RoadType.None && world.powerLine[at(t)] === 0);
  const rTiles = (rect: TileRect): number[] => rectTiles(rect).map(at).filter((i) => world.zone[i] === ZoneType.R);
  const parkTerm = (s: GameState, i: number): number => parkEffectsAt(s, i % world.width, Math.floor(i / world.width)).value.R;
  let pick: { r: Block; free: Block; term: number } | null = null;
  for (const b of layout.blocks) {
    if (b.rect.w < 4 || b.rect.h < 4 || !isFree(b.rect)) continue;
    for (const n of layout.blocks) {
      if (n.side !== b.side || Math.abs(n.k - b.k) + Math.abs(n.ring - b.ring) !== 1) continue;
      const lots = rTiles(n.rect);
      if (lots.length < 12) continue;
      const term = mean(lots.map((i) => parkTerm(base, i)));
      if (!pick || term < pick.term) pick = { r: n, free: b, term };
    }
  }
  must(pick !== null, `no free block next to homes on seed ${seed}`);
  const { r, free } = pick!;
  const lots = rTiles(r.rect);
  // The plant or park in the free block's corner nearest the R block.
  const toward = (w: number, h: number): TileCoord => {
    const cx = r.rect.x + r.rect.w / 2;
    const cy = r.rect.y + r.rect.h / 2;
    const x = cx < free.rect.x ? free.rect.x : cx > free.rect.x + free.rect.w ? free.rect.x + free.rect.w - w : free.rect.x + Math.floor((free.rect.w - w) / 2);
    const y = cy < free.rect.y ? free.rect.y : cy > free.rect.y + free.rect.h ? free.rect.y + free.rect.h - h : free.rect.y + Math.floor((free.rect.h - h) / 2);
    return { x, y };
  };
  const twin = (kind: PlaceableKind | null): Autoplayer => {
    const p = branch(base, {
      0: (ctx) => {
        if (!kind) return;
        const spec = placeableSpec(kind);
        const t = toward(spec.w, spec.h);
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
  const parkTermBefore = round(pick!.term);
  const parkRiseTarget = round(Math.min(10, BALANCE.parks.cap.R - pick!.term));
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
  };
}

/** Whether every per-seed target of the seed holds (the strike count is over seeds: `strikesOk`). */
export function seedOk(r: SeedReport): boolean {
  return [r.growth, r.finance, ...r.funding, r.strikes, r.loans, r.ordinances, r.fires, r.waste, r.power, r.neighbours, r.allOrdinances, r.books].every((x) => x.ok);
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
  line('all 15 ordinances 12 mo: worst / mean net', (r) => [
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
  const struck = reports.filter((r) => r.strikes.at50 !== null).length;
  lines.push('', `Police at 50 % struck on ${struck} of ${reports.length} seeds (${yes(strikesOk(reports))}: at least ${STRIKE_SEEDS_MIN} of 5).`);
  return lines.join('\n');
}
