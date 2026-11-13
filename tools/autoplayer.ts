// Autoplayer: a deterministic "player" on top of GameSession without rendering (T16). It acts only
// through ordinary commands — the same `dispatch` the HUD uses — and lets a strategy decide every N
// months. The session stays paused, so commands apply at once and land in the command log; time
// moves with `session.step`. Used by the console run (tools/sim-cli.ts) and the balance scenarios.

import type { Command, ValidationResult } from '../src/core/rules/commands.ts';
import { dateOf } from '../src/core/sim/clock.ts';
import { monthNet, totalExpenses, totalIncome } from '../src/core/sim/economy.ts';
import { createNewGame, type GameState, type PerZone, type SimMapSize, type StageCounts } from '../src/core/state.ts';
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
}

export interface AutoplayerOptions {
  seed: number;
  size?: SimMapSize;
  strategy: Strategy;
  name?: string;
  createdAt?: string;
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

export function monthRecord(state: GameState, month: number): MonthRecord {
  const report = state.economy.lastMonth;
  const { stats } = state;
  const closed = dateOf(Math.max(0, state.tick - 1));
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
  };
}

export class Autoplayer {
  readonly session: GameSession;
  readonly strategy: Strategy;
  /** One record per closed month, oldest first. */
  readonly months: MonthRecord[] = [];
  #started = false;

  constructor(options: AutoplayerOptions) {
    const state = createNewGame({
      seed: options.seed,
      size: options.size ?? 64,
      name: options.name,
      createdAt: options.createdAt ?? '2000-01-01T00:00:00.000Z',
    });
    this.session = new GameSession(state, { speed: 0 });
    this.strategy = options.strategy;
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
      this.session.step(DAYS_PER_MONTH);
      const record = monthRecord(this.state, this.month);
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
