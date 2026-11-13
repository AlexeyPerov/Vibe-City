// `npm run bench` (T19): simulation benchmark without a browser (PLAN §6). For each map the
// autoplayer grows a city until it saturates (a year with < 2 % more buildings and < 5 % more
// people, or `--max-years`), then the clock runs `--ticks` more days with every system timed:
// the whole tick, each daily system and, at month ends, each monthly recompute. Then one-tile edits
// (the simulation side of "the frame after an edit") and save/load. A PASS/FAIL table against PLAN §6
// closes the run; the exit code is 1 when a row fails.
//
//   npm run bench                              # 64 reasonable, 64 stress, 128 stress, 256 stress
//   npm run bench -- --size 256                # one map size (its default strategy)
//   npm run bench -- --size 64 --strategy stress --seed 3 --ticks 7200
//   npm run bench -- --json                    # also test-results/bench/<label>.json (history of runs)
//
// `reasonable` is the baseline player; on 128 and 256 it does not fill the map within decades (256:
// 1 650 buildings after 30 years), so the bigger maps use the `stress` player, which zones every
// block — the dense worst case (128: ~11 400 buildings, 256: ~23 000).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { hashState } from '../src/core/hash.ts';
import type { Command } from '../src/core/rules/commands.ts';
import { stepTick, SYSTEMS, type MonthlyStep, type SimSystem } from '../src/core/sim/tick.ts';
import { isSimMapSize, SIM_MAP_SIZES, type GameState, type SimMapSize } from '../src/core/state.ts';
import { GameSession } from '../src/game/session.ts';
import { deserialize, parseSaveText, saveFileText, serialize } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { checks, printScenario, stats, type EditResult, type SaturationResult, type SaveResult, type Scenario, type ScenarioResult } from './bench-report.ts';
import { createStrategy, isStrategyName, type StrategyName } from './strategies/index.ts';

const OUT_DIR = 'test-results/bench';

const DEFAULT_SCENARIOS: readonly Scenario[] = [
  { size: 64, strategy: 'reasonable' },
  { size: 64, strategy: 'stress' },
  { size: 128, strategy: 'stress' },
  { size: 256, strategy: 'stress' },
];
const DEFAULT_STRATEGY: Record<SimMapSize, StrategyName> = { 32: 'reasonable', 64: 'reasonable', 128: 'stress', 256: 'stress' };
const MAX_YEARS: Record<SimMapSize, number> = { 32: 20, 64: 30, 128: 25, 256: 20 };

interface Timings {
  tick: number[];
  /** All monthly steps of a month end together. */
  month: number[];
  daily: Record<string, number[]>;
  monthly: Record<string, number[]>;
}

/** The game's systems in the game's order, each wrapped in a timer (same functions, same results). */
function timedSystems(t: Timings): SimSystem[] {
  // The month close hands its steps' results on (`MonthClose`, P2-06): the wrapper passes it through.
  const timed = (step: MonthlyStep, into: number[]): MonthlyStep => (state, ctx, month) => {
    const t0 = performance.now();
    step(state, ctx, month);
    into.push(performance.now() - t0);
  };
  return SYSTEMS.map((s) => {
    const out: SimSystem = { name: s.name };
    if (s.daily) out.daily = timed(s.daily, (t.daily[s.name] = []));
    if (s.monthly) out.monthly = timed(s.monthly, (t.monthly[s.name] = []));
    return out;
  });
}

/** Runs `ticks` days; returns the timings. */
function runTicks(state: GameState, ticks: number): Timings {
  const t: Timings = { tick: [], month: [], daily: {}, monthly: {} };
  const systems = timedSystems(t);
  for (let i = 0; i < ticks; i++) {
    const before = Object.values(t.monthly).reduce((n, xs) => n + xs.length, 0);
    const t0 = performance.now();
    stepTick(state, [], systems);
    t.tick.push(performance.now() - t0);
    const monthly = Object.values(t.monthly);
    if (monthly.reduce((n, xs) => n + xs.length, 0) > before) {
      t.month.push(monthly.reduce((sum, xs) => sum + xs.at(-1)!, 0));
    }
  }
  return t;
}

/** Plays whole years until a year adds < 2 % buildings and < 5 % people, or `maxYears`. */
function saturate(player: Autoplayer, maxYears: number): SaturationResult {
  const t0 = performance.now();
  let saturated = false;
  let years = 0;
  let prev = { buildings: 0, population: 0 };
  while (years < maxYears && !saturated) {
    player.runYears(1);
    years++;
    const now = { buildings: player.state.buildings.length, population: player.state.stats.population };
    saturated = years >= 3 && now.buildings <= prev.buildings * 1.02 && now.population <= prev.population * 1.05;
    prev = now;
  }
  return { years, saturated, seconds: (performance.now() - t0) / 1000, ...prev };
}

/**
 * One-tile edits through `dispatch` on the paused city — what the game does on a click before the
 * frame is drawn (validation, the edit, road layers, power and water). Copies of the state, so the
 * city the ticks ran on is not touched.
 */
function runEdits(state: GameState): EditResult[] {
  const make = (pick: (s: GameState) => Command[]): number[] => {
    const copy = deserialize(JSON.parse(JSON.stringify(serialize(state, ''))));
    const session = new GameSession(copy, { speed: 0 });
    const out: number[] = [];
    for (const cmd of pick(copy)) {
      const t0 = performance.now();
      session.dispatch(cmd);
      out.push(performance.now() - t0);
    }
    return out;
  };
  const { world } = state;
  const centre = (a: { x: number; y: number }): number => Math.hypot(a.x - world.width / 2, a.y - world.height / 2);
  const tiles = (pred: (i: number) => boolean): { x: number; y: number }[] => {
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < world.road.length; i++) if (pred(i)) out.push({ x: i % world.width, y: Math.floor(i / world.width) });
    return out.sort((a, b) => centre(a) - centre(b)).slice(0, 20);
  };
  const bulldoze = (t: { x: number; y: number }): Command => ({ type: 'bulldoze', rect: { x: t.x, y: t.y, w: 1, h: 1 } });
  return [
    {
      name: 'bulldoze building',
      ms: stats(make((s) => [...s.buildings].filter((b) => b.kind === 'R').sort((a, b) => centre(a) - centre(b)).slice(0, 20).map(bulldoze))),
    },
    { name: 'bulldoze street', ms: stats(make(() => tiles((i) => world.road[i] === 1 && (world.roadMask[i] === 5 || world.roadMask[i] === 10)).map(bulldoze))) },
    {
      name: 'water pump',
      ms: stats(make(() => tiles((i) => world.road[i] === 0 && world.building[i] === 0 && world.access[i] === 1).map((t) => ({ type: 'placeBuilding', kind: 'water_pump', x: t.x, y: t.y }) as Command))),
    },
  ];
}

/** Save to text and back (median of 5), like a save to a file and a load from it. */
function runSaveLoad(state: GameState): SaveResult {
  const save: number[] = [];
  const load: number[] = [];
  let text = '';
  for (let k = 0; k < 5; k++) {
    let t0 = performance.now();
    text = saveFileText(serialize(state, '2000-01-01T00:00:00.000Z'));
    save.push(performance.now() - t0);
    t0 = performance.now();
    deserialize(parseSaveText(text));
    load.push(performance.now() - t0);
  }
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
  return { bytes: Buffer.byteLength(text), serializeMs: median(save), loadMs: median(load) };
}

function runScenario(sc: Scenario, seed: number, ticks: number, maxYears: number | undefined, log: (s: string) => void): ScenarioResult {
  const player = new Autoplayer({ seed, size: sc.size, strategy: createStrategy(sc.strategy), createdAt: '2000-01-01T00:00:00.000Z' });
  const saturation = saturate(player, maxYears ?? MAX_YEARS[sc.size]);
  log(
    `${sc.size}×${sc.size} ${sc.strategy} seed ${seed}: ${saturation.saturated ? 'saturated' : 'stopped'} after ${saturation.years} years ` +
      `(${saturation.seconds.toFixed(1)} s), ${saturation.buildings} buildings, ${saturation.population} people`,
  );
  const t = runTicks(player.state, ticks);
  const result: ScenarioResult = {
    ...sc,
    seed,
    saturation,
    ticks,
    tick: stats(t.tick),
    month: stats(t.month),
    daily: Object.fromEntries(Object.entries(t.daily).map(([k, v]) => [k, stats(v)])),
    monthly: Object.fromEntries(Object.entries(t.monthly).map(([k, v]) => [k, stats(v)])),
    edits: runEdits(player.state),
    save: runSaveLoad(player.state),
    hash: hashState(player.state),
  };
  printScenario(result, log);
  return result;
}

function options() {
  const { values } = parseArgs({
    options: {
      size: { type: 'string' },
      strategy: { type: 'string' },
      seed: { type: 'string', default: '1' },
      ticks: { type: 'string', default: '3600' },
      'max-years': { type: 'string' },
      json: { type: 'boolean', default: false },
      label: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log('Usage: npm run bench -- [--size 64|128|256] [--strategy <name>] [--seed n] [--ticks n] [--max-years n] [--json] [--label name]');
    process.exit(0);
  }
  let scenarios = DEFAULT_SCENARIOS;
  if (values.size !== undefined) {
    const size = Number(values.size);
    if (!isSimMapSize(size)) throw new Error(`--size must be one of ${SIM_MAP_SIZES.join(', ')}`);
    scenarios = [{ size, strategy: DEFAULT_STRATEGY[size] }];
  }
  if (values.strategy !== undefined) {
    const strategy = values.strategy;
    if (!isStrategyName(strategy)) throw new Error(`unknown strategy "${strategy}"`);
    scenarios = [...new Set(scenarios.map((s) => s.size))].map((size) => ({ size, strategy }));
  }
  const label = values.label ?? `bench-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
  return {
    scenarios,
    seed: Number(values.seed),
    ticks: Number(values.ticks),
    maxYears: values['max-years'] === undefined ? undefined : Number(values['max-years']),
    json: values.json,
    label,
  };
}

function main(): void {
  const opts = options();
  const log = (s: string): void => console.log(s);
  log(`node ${process.version}, ${process.platform}/${process.arch}`);
  const results = opts.scenarios.map((sc) => runScenario(sc, opts.seed, opts.ticks, opts.maxYears, log));
  const table = checks(results);
  log('\nPLAN §6 (simulation, Node)');
  for (const c of table) log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.metric.padEnd(34)} ${c.budget.padEnd(30)} ${c.actual}`);
  if (opts.json) {
    mkdirSync(OUT_DIR, { recursive: true });
    const file = join(OUT_DIR, `${opts.label}.json`);
    const report = { label: opts.label, takenAt: new Date().toISOString(), node: process.version, platform: `${process.platform}/${process.arch}`, results, checks: table };
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    log(`report: ${file}`);
  }
  if (table.some((c) => !c.pass)) process.exitCode = 1;
}

main();
