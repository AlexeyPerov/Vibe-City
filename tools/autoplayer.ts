// Autoplayer: a deterministic "player" on top of GameSession without rendering (T16). It acts only
// through ordinary commands — the same `dispatch` the HUD uses — and lets a strategy decide every N
// months. The session stays paused, so commands apply at once and land in the command log; time
// moves with `session.step`. Used by the console run (tools/sim-cli.ts) and the balance scenarios.
// Since P2-12 a month record also carries the proto-2 picture: the budget (operating result, cash
// flow, debt), service coverage, social indicators and risks, the waste mass report and fires; since P3-15
// the loans, ordinances and strikes of proto-3; since P4-08 the networks of proto-4 (`NetworkRecord`).

import type { LocalFireReport, WasteMassReport } from '../src/core/contracts.ts';
import type { ExpenseLine } from '../src/core/config/civic.ts';
import { producesFor, serviceOfKind } from '../src/core/config/civic.ts';
import type { Command, ValidationResult } from '../src/core/rules/commands.ts';
import { dateOf } from '../src/core/sim/clock.ts';
import { capacityOf, monthNet, totalExpenses, totalIncome } from '../src/core/sim/economy.ts';
import { pipeUpkeepOf, powerLineUpkeepOf, totalDebt } from '../src/core/sim/finance.ts';
import { gridAt } from '../src/core/sim/power-grid.ts';
import { footprintWaterPollution, waterPollutionField } from '../src/core/sim/water-pollution.ts';
import { conditionOf, wearTableOf, wearUpkeepFactor } from '../src/core/sim/wear.ts';
import { PipeCode } from '../src/core/world/world.ts';
import { isParkBuilding } from '../src/core/sim/parks.ts';
import { allocateServices, facilityStatus, serviceCoverage, type CityServices } from '../src/core/sim/services.ts';
import { cityRisks } from '../src/core/sim/social.ts';
import { createNewGame, type FundingLevels, type GameState, type PerZone, type SimMapSize, type StageCounts } from '../src/core/state.ts';
import { isServiceKind, isZoneKey, SERVICE_KINDS, STRIKE_DEPARTMENTS, type MapPreset, type PerType, type ServiceKind } from '../src/core/types.ts';
import { stageNeedsWater } from '../src/core/sim/stages.ts';
import { GameSession } from '../src/game/session.ts';

const DAYS_PER_MONTH = 30;

/** Issue codes of the terrain rules (P5-01) that `Autoplayer.skipped` counts. */
const TERRAIN_ISSUES: ReadonlySet<string> = new Set(['too_steep', 'on_water', 'bridge_shape', 'bridge_too_long']);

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
  /** Proto-5 (P5-03): residents (R types) and occupied jobs (C, I types) of each developer type, and their demand ±1 000. */
  typePopulation: PerType<number>;
  typeDemand: PerType<number>;
  funds: number;
  income: number;
  expenses: number;
  net: number;
  buildingsByStage: PerZone<StageCounts>;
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
  /** Proto-4 (P4-08): the power and water networks after the month. */
  networks: NetworkRecord;
}

/** The networks of a closed month (P4-08, the targets of PLAN proto-4 §6). */
export interface NetworkRecord {
  /** Power line tiles, pipe tiles (whole and broken) and broken pipe tiles. */
  lineTiles: number;
  pipeTiles: number;
  brokenPipes: number;
  /** This month's upkeep of the lines and pipes at the departments' funding (§, unrounded). */
  lineUpkeep: number;
  pipeUpkeep: number;
  /** Active R/C/I; of them without power for another cause than a rolling blackout of their grid. */
  rci: number;
  unpowered: number;
  /** Active R/C/I of a stage that needs water (P5-02: by developer type); of them without water. */
  stage2: number;
  dry: number;
  /** Plants and water buildings that wear (active), their lowest condition (%, null: none) and highest upkeep factor. */
  stations: number;
  minCondition: number | null;
  maxUpkeepFactor: number;
  /** The month's sparks, pipe bursts and plant explosions. */
  sparks: number;
  bursts: number;
  explosions: number;
  /** Power, water and waste on strike after the month. */
  utilityStrikes: number;
  /** Mean water pollution (positive part) under the active homes by residents, and the worst pump's or tower's. */
  homeWater: number;
  worstPump: number;
}

export interface AutoplayerOptions {
  seed: number;
  size?: SimMapSize;
  /** Terrain of a new city (proto-5 P5-01): `flat` by default. */
  preset?: MapPreset;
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
  sparks: number;
  bursts: number;
  explosions: number;
}

function noEvents(): MonthEvents {
  return { waste: null, fires: [], sparks: 0, bursts: 0, explosions: 0 };
}

/** The networks of the city now (see `NetworkRecord`). */
export function networkRecord(state: GameState, events: Pick<MonthEvents, 'sparks' | 'bursts' | 'explosions'> = { sparks: 0, bursts: 0, explosions: 0 }): NetworkRecord {
  const { world, stats } = state;
  let lineTiles = 0;
  let pipeTiles = 0;
  let brokenPipes = 0;
  for (let i = 0; i < world.pipe.length; i++) {
    if (world.powerLine[i] !== 0) lineTiles += 1;
    if (world.pipe[i] !== PipeCode.None) pipeTiles += 1;
    if (world.pipe[i] === PipeCode.Broken) brokenPipes += 1;
  }
  let rci = 0;
  let unpowered = 0;
  let stage2 = 0;
  let dry = 0;
  let stations = 0;
  let minCondition: number | null = null;
  let maxUpkeepFactor = 1;
  let residents = 0;
  let homeWater = 0;
  let worstPump = 0;
  const field = waterPollutionField(state);
  for (const b of state.buildings) {
    if (b.state !== 'active') continue;
    const anchor = b.y * world.width + b.x;
    if (isZoneKey(b.kind)) {
      rci += 1;
      if (world.power[anchor] !== 1) {
        const g = stats.powerGrids[gridAt(state, anchor) - 1];
        if (!(g && g.supply > 0 && g.demand > g.supply)) unpowered += 1;
      }
      if (stageNeedsWater(b)) {
        stage2 += 1;
        if (world.water[anchor] !== 1) dry += 1;
      }
      if (b.kind === 'R') {
        const n = capacityOf(b);
        residents += n;
        homeWater += n * Math.max(0, footprintWaterPollution(field, world.width, b));
      }
      continue;
    }
    if (producesFor(b.kind) === 'water') worstPump = Math.max(worstPump, footprintWaterPollution(field, world.width, b));
    if (wearTableOf(b.kind) === null) continue;
    stations += 1;
    const c = conditionOf(b);
    minCondition = minCondition === null ? c : Math.min(minCondition, c);
    maxUpkeepFactor = Math.max(maxUpkeepFactor, wearUpkeepFactor(b));
  }
  return {
    lineTiles,
    pipeTiles,
    brokenPipes,
    lineUpkeep: powerLineUpkeepOf(state, lineTiles),
    pipeUpkeep: pipeUpkeepOf(state, pipeTiles - brokenPipes),
    rci,
    unpowered,
    stage2,
    dry,
    stations,
    minCondition,
    maxUpkeepFactor,
    ...events,
    utilityStrikes: STRIKE_DEPARTMENTS.filter((d) => !isServiceKind(d) && state.economy.strikes[d] !== null).length,
    homeWater: residents === 0 ? 0 : homeWater / residents,
    worstPump,
  };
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
  return { R: [...levels.R], C: [...levels.C], I: [...levels.I] };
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
    const capacity = capacityOf(b);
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

export function monthRecord(state: GameState, month: number, events: MonthEvents = noEvents()): MonthRecord {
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
    typePopulation: { ...stats.typePopulation },
    typeDemand: { ...state.economy.typeDemand },
    funds: state.economy.funds,
    income: report ? totalIncome(report) : 0,
    expenses: report ? totalExpenses(report) : 0,
    net: report ? monthNet(report) : 0,
    buildingsByStage: copyLevels(stats.buildingsByStage),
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
    networks: networkRecord(state, events),
  };
}

export class Autoplayer {
  readonly session: GameSession;
  readonly strategy: Strategy;
  /** One record per closed month, oldest first. */
  readonly months: MonthRecord[] = [];
  /**
   * Commands the strategy sent that the rules refused outright (`ok: false`), by the code of their first issue, or
   * `insufficient_funds` when the funds were short (`placeBuilding:too_steep`): what the console run reports, so a strategy that keeps asking for the impossible shows.
   */
  readonly refused = new Map<string, number>();
  /**
   * Terrain issues of commands that did apply (P5-01), tiles by `type:code`: a street or zone the rules cut short on
   * water or a slope (`buildRoad:too_steep`). Zones skip their steep and wet lots by design; a road should not.
   */
  readonly skipped = new Map<string, number>();
  #started = false;

  #events: MonthEvents = noEvents();

  constructor(options: AutoplayerOptions) {
    const state =
      options.state ??
      createNewGame({
        seed: options.seed,
        size: options.size ?? 64,
        ...(options.preset ? { preset: options.preset } : {}),
        name: options.name,
        createdAt: options.createdAt ?? '2000-01-01T00:00:00.000Z',
      });
    this.session = new GameSession(state, { speed: 0 });
    this.strategy = options.strategy;
    this.session.onEvents((events) => {
      for (const e of events) {
        if (e.kind === 'wasteReport') this.#events.waste = e.report;
        else if (e.kind === 'localFire') this.#events.fires.push(e.fire);
        else if (e.kind === 'lineSparked') this.#events.sparks += 1;
        else if (e.kind === 'pipeBurst') this.#events.bursts += 1;
        else if (e.kind === 'plantExploded') this.#events.explosions += 1;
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
      dispatch: (cmd) => {
        const result = session.dispatch(cmd);
        if (!result.ok) {
          // `nothing_to_do` (a street already built) is no refusal: the planner re-sends shared streets.
          if (result.issues[0]?.code === 'nothing_to_do') return result;
          // The funds check comes last (after the tile issues): it is the reason when present.
          const code = result.issues.some((i) => i.code === 'insufficient_funds') ? 'insufficient_funds' : result.issues[0]?.code;
          const key = `${cmd.type}:${code ?? 'refused'}`;
          this.refused.set(key, (this.refused.get(key) ?? 0) + 1);
        } else {
          for (const issue of result.issues) {
            if (!TERRAIN_ISSUES.has(issue.code)) continue;
            const key = `${cmd.type}:${issue.code}`;
            this.skipped.set(key, (this.skipped.get(key) ?? 0) + (issue.tiles?.length ?? 1));
          }
        }
        return result;
      },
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
      this.#events = noEvents();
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
