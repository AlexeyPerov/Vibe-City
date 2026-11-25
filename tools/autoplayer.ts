// Autoplayer: a deterministic "player" on top of GameSession without rendering (T16). It acts only
// through ordinary commands — the same `dispatch` the HUD uses — and lets a strategy decide every N
// months. The session stays paused, so commands apply at once and land in the command log; time
// moves with `session.step`. Used by the console run (tools/sim-cli.ts) and the balance scenarios.
// Since P2-12 a month record also carries the proto-2 picture: the budget (operating result, cash
// flow, debt), service coverage, social indicators and risks, the waste mass report and fires; since P3-15
// the loans, ordinances and strikes of proto-3.

import type { LocalFireReport, WasteMassReport } from '../src/core/contracts.ts';
import type { ExpenseLine } from '../src/core/config/civic.ts';
import { serviceOfKind } from '../src/core/config/civic.ts';
import type { Command, ValidationResult } from '../src/core/rules/commands.ts';
import { dateOf } from '../src/core/sim/clock.ts';
import { capacityOf, monthNet, totalExpenses, totalIncome } from '../src/core/sim/economy.ts';
import { totalDebt } from '../src/core/sim/finance.ts';
import { isParkBuilding } from '../src/core/sim/parks.ts';
import { allocateServices, facilityStatus, serviceCoverage, type CityServices } from '../src/core/sim/services.ts';
import { cityRisks } from '../src/core/sim/social.ts';
import { createNewGame, type FundingLevels, type GameState, type PerZone, type SimMapSize, type StageCounts } from '../src/core/state.ts';
import { isZoneKey, SERVICE_KINDS, type ServiceKind } from '../src/core/types.ts';
import { stageKeyOf } from '../src/core/world/buildings.ts';
import { GameSession } from '../src/game/session.ts';

const DAYS_PER_MONTH = 30;

export interface StrategyContext {
  /** Read-only view of the game: change it through `dispatch` only. */
  readonly state: GameState;
  /** Months since the start of the game (0 = January of the first year). */
  readonly month: number;
  dispatch(cmd: Command): ValidationResult;
  /** Validation without applying (costs). */
  preview(cmd: Command): ValidationResult;
}

export interface Strategy {
  readonly name: string;
  readonly description: string;
  /** Months between decisions (1: every month). */
  readonly decideEveryMonths: number;
  /** On the first day, before any tick. */
  start(ctx: StrategyContext): void;
  /** On the first day of every decision month (the previous month is closed). */
  decide(ctx: StrategyContext): void;
}

/** One closed month, for the CSV and the scenario checks. */
export interface MonthRecord {
  /** Months played when the record was taken (1 for the record that closes January of the first year). */
  month: number;
  /** `YYYY-MM` of the closed month. */
  date: string;
  population: number;
  jobsC: number;
  jobsI: number;
  demand: PerZone<number>;
  funds: number;
  income: number;
  expenses: number;
  net: number;
  buildingsByLevel: PerZone<StageCounts>;
  abandoned: PerZone<number>;
  /** Of `abandoned`: buildings a local fire damaged (proto-2, P2-06). */
  burned: PerZone<number>;
  powerSupply: number;
  powerDemand: number;
  waterSupply: number;
  waterDemand: number;
  // Proto-2 (P2-12). `income`, `expenses` and `net` above are the taxes, the operating expenses
  // (interest included) and the operating result of the month report.
  /** Operating expenses by line (roads, power, water, six departments, loan interest). */
  expenseLines: Record<ExpenseLine, number>;
  /** Change of funds over the month: taxes + loan − capital − operating − principal. */
  cashflow: number;
  /** One-off spending (construction, zoning, demolition), loan received and principal repaid. */
  capital: number;
  loanDraws: number;
  principal: number;
  /** Outstanding loan principal after the month (0 without a loan). */
  debt: number;
  funding: FundingLevels;
  /** Share of each service's demand served, 0..1 (1 with no demand). */
  coverage: Record<ServiceKind, number>;
  /** Facilities of each service: all of them and the working ones. */
  facilities: Record<ServiceKind, number>;
  working: Record<ServiceKind, number>;
  /** Parks and plazas (any status). */
  parks: number;
  /** Means of active R (by residents): education and health, 0..100. */
  education: number;
  health: number;
  /** Means of active R/C/I (by capacity): crime and fire risk (street waste included), 0..100. */
  crime: number;
  fireRisk: number;
  /** The month's waste mass report (null before the first close). */
  waste: WasteMassReport | null;
  /** Local fires of the month and how many damaged their building. */
  fires: number;
  fireDamage: number;
  /** Proto-3 (P3-15): loans outstanding, ordinances in force and departments on strike after the month. */
  loans: number;
  ordinances: number;
  strikes: number;
}

export interface AutoplayerOptions {
  seed: number;
  size?: SimMapSize;
  strategy: Strategy;
  name?: string;
  createdAt?: string;
  /** Continue this city instead of a new one (scenario branches: a loaded or copied state). */
  state?: GameState;
}

/** What the session reported during the month (events are not kept in the state). */
interface MonthEvents {
  waste: WasteMassReport | null;
  fires: LocalFireReport[];
}

function abandonedByZone(state: GameState, cause?: 'fire'): PerZone<number> {
  const out: PerZone<number> = { R: 0, C: 0, I: 0 };
  for (const b of state.buildings) {
    if (b.state !== 'abandoned' || (cause && b.abandonCause !== cause)) continue;
    if (b.kind === 'R' || b.kind === 'C' || b.kind === 'I') out[b.kind] += 1;
  }
  return out;
}

function copyLevels(levels: PerZone<StageCounts>): PerZone<StageCounts> {
  return { R: { ...levels.R }, C: { ...levels.C }, I: { ...levels.I } };
}

function perService<T>(fn: (service: ServiceKind) => T): Record<ServiceKind, T> {
  return Object.fromEntries(SERVICE_KINDS.map((s) => [s, fn(s)])) as Record<ServiceKind, T>;
}

/** Means of the social indicators and risks (see `MonthRecord`). */
function socialMeans(state: GameState): Pick<MonthRecord, 'education' | 'health' | 'crime' | 'fireRisk'> {
  let residents = 0;
  let education = 0;
  let health = 0;
  const weight = new Map<number, number>();
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind)) continue;
    const capacity = capacityOf(b.kind, stageKeyOf(b));
    weight.set(b.id, capacity);
    if (b.kind !== 'R') continue;
    residents += capacity;
    education += capacity * b.education;
    health += capacity * b.health;
  }
  let total = 0;
  let crime = 0;
  let fireRisk = 0;
  for (const r of cityRisks(state)) {
    const w = weight.get(r.id) ?? 0;
    total += w;
    crime += w * r.crime;
    fireRisk += w * r.fireRisk;
  }
  const mean = (sum: number, n: number): number => (n === 0 ? 0 : Math.round((sum / n) * 10) / 10);
  return { education: mean(education, residents), health: mean(health, residents), crime: mean(crime, total), fireRisk: mean(fireRisk, total) };
}

export function monthRecord(state: GameState, month: number, events: MonthEvents = { waste: null, fires: [] }): MonthRecord {
  const report = state.economy.lastMonth;
  const { stats } = state;
  const closed = dateOf(Math.max(0, state.tick - 1));
  const services = allocateServices(state);
  const flow = report?.cashflow ?? null;
  const facilities = (working: boolean) =>
    perService((s) => state.buildings.filter((b) => serviceOfKind(b.kind) === s && (!working || facilityStatus(state, b) === 'working')).length);
  return {
    month,
    date: `${closed.year}-${String(closed.month).padStart(2, '0')}`,
    population: stats.population,
    jobsC: stats.jobsC,
    jobsI: stats.jobsI,
    demand: { ...state.economy.demand },
    funds: state.economy.funds,
    income: report ? totalIncome(report) : 0,
    expenses: report ? totalExpenses(report) : 0,
    net: report ? monthNet(report) : 0,
    buildingsByLevel: copyLevels(stats.buildingsByLevel),
    abandoned: abandonedByZone(state),
    burned: abandonedByZone(state, 'fire'),
    powerSupply: stats.powerSupply,
    powerDemand: stats.powerDemand,
    waterSupply: stats.waterSupply,
    waterDemand: stats.waterDemand,
    expenseLines: report ? { ...report.expenses } : ({} as Record<ExpenseLine, number>),
    cashflow: flow ? flow.closingFunds - flow.openingFunds : 0,
    capital: flow?.capitalOutflows ?? 0,
    loanDraws: flow?.loanDraws ?? 0,
    principal: flow?.principalPaid ?? 0,
    debt: totalDebt(state.economy.loans),
    funding: { ...state.economy.funding },
    coverage: perService((s) => Math.round(serviceCoverage(state, s, services) * 1000) / 1000),
    facilities: facilities(false),
    working: facilities(true),
    parks: state.buildings.filter(isParkBuilding).length,
    ...socialMeans(state),
    waste: events.waste,
    fires: events.fires.length,
    fireDamage: events.fires.filter((f) => f.outcome === 'damaged').length,
    loans: state.economy.loans.length,
    ordinances: state.economy.ordinances.length,
    strikes: SERVICE_KINDS.filter((s) => state.economy.strikes[s] !== null).length,
  };
}

export class Autoplayer {
  readonly session: GameSession;
  readonly strategy: Strategy;
  /** One record per closed month, oldest first. */
  readonly months: MonthRecord[] = [];
  #started = false;

  #events: MonthEvents = { waste: null, fires: [] };

  constructor(options: AutoplayerOptions) {
    const state =
      options.state ??
      createNewGame({
        seed: options.seed,
        size: options.size ?? 64,
        name: options.name,
        createdAt: options.createdAt ?? '2000-01-01T00:00:00.000Z',
      });
    this.session = new GameSession(state, { speed: 0 });
    this.strategy = options.strategy;
    this.session.onEvents((events) => {
      for (const e of events) {
        if (e.kind === 'wasteReport') this.#events.waste = e.report;
        else if (e.kind === 'localFire') this.#events.fires.push(e.fire);
      }
    });
  }

  get state(): GameState {
    return this.session.state;
  }

  /** Whole months since the start. */
  get month(): number {
    return Math.floor(this.state.tick / DAYS_PER_MONTH);
  }

  #context(): StrategyContext {
    const session = this.session;
    return {
      state: session.state,
      month: this.month,
      dispatch: (cmd) => session.dispatch(cmd),
      preview: (cmd) => session.preview(cmd),
    };
  }

  /** Plays `months` months: the strategy decides at the start of its months, then a month passes. */
  runMonths(months: number, onMonth?: (record: MonthRecord) => void): void {
    for (let n = 0; n < months; n++) {
      if (!this.#started) {
        this.#started = true;
        this.strategy.start(this.#context());
      }
      if (this.month % this.strategy.decideEveryMonths === 0) this.strategy.decide(this.#context());
      this.#events = { waste: null, fires: [] };
      // To the next month boundary (a loaded state may stand mid-month).
      this.session.step(DAYS_PER_MONTH - (this.state.tick % DAYS_PER_MONTH));
      const record = monthRecord(this.state, this.month, this.#events);
      this.months.push(record);
      onMonth?.(record);
    }
  }

  runYears(years: number, onMonth?: (record: MonthRecord) => void): void {
    this.runMonths(years * 12, onMonth);
  }

  /** The record that closes year `year` (1-based), if played. */
  endOfYear(year: number): MonthRecord | undefined {
    return this.months[year * 12 - 1];
  }
}
