// Console run of the simulation (T16): `npm run sim -- --strategy reasonable --seed 1 --years 12`.
// The autoplayer plays a city without rendering; a table by year goes to stdout (growth, then the
// budget, loans, ordinances, strikes, services, indicators and waste), optionally a monthly CSV and a save
// file (fixtures/saves/*.json are made this way, see its README). `--targets` measures the PLAN §6
// balance targets of proto-3 and proto-4 seed by seed with their paired scenarios (tools/balance-targets.ts);
// `--targets --long` adds the 60-year runs of proto-4 (plants age to the end of their life, outside `npm test`).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BALANCE } from '../src/core/config/balance.ts';
import { hashState } from '../src/core/hash.ts';
import { getDevelopmentBlockers } from '../src/core/sim/blockers.ts';
import type { PerZone, StageCounts } from '../src/core/state.ts';
import { isSimMapSize, SIM_MAP_SIZES } from '../src/core/state.ts';
import { EXPENSE_LINES } from '../src/core/config/civic.ts';
import { DEPARTMENTS, DEVELOPER_TYPES, isMapPreset, MAP_PRESETS, SERVICE_KINDS, ZONE_KEYS, zoneKeyOf } from '../src/core/types.ts';
import { getBuildingAt } from '../src/core/world/buildings.ts';
import { saveFileText, serialize } from '../src/persistence/format.ts';
import { Autoplayer, type MonthRecord } from './autoplayer.ts';
import {
  formatLong,
  formatReport,
  LONG_YEARS,
  longOk,
  longRun,
  networkSeedsOk,
  reasonableRun,
  seedOk,
  seedReport,
  strikesOk,
  TARGET_SEEDS,
  TARGET_YEARS,
  type LongResult,
} from './balance-targets.ts';
import { createStrategy, isStrategyName, STRATEGY_NAMES, strategyDescription } from './strategies/index.ts';

const HELP = `Usage: npm run sim -- [options]

  --strategy <name>   ${STRATEGY_NAMES.join(', ')} (default: reasonable)
  --seed <n>          map and simulation seed (default: 1)
  --size <n>          map side: ${SIM_MAP_SIZES.join(', ')} (default: 64; 256 only here and in the bench)
  --preset <name>     map terrain: ${MAP_PRESETS.join(', ')} (default: flat)
  --years <n>         years to play (default: 12)
  --months <n>        extra months after the years (e.g. --years 0 --months 8)
  --tax R,C,I         tax rates in percent instead of the strategy's (e.g. 9,7,7)
  --name <text>       city name
  --csv <file>        monthly CSV: the table's growth columns, then budget (cash flow, debt, expense lines,
                      funding), services (coverage, facilities), social means, waste flows and fires
  --save <file>       save file of the final city (the game's save format)
  --why               what holds the zoned tiles back at the end (the inspector's reasons)
  --quiet             only the final line
  --targets           PLAN §6 balance targets of proto-3 and proto-4 instead of one run: the reasonable city on 64×64,
                      taxes 9%, 15 years, its paired scenarios and the stress and no-fire players, per
                      seed. Writes targets.md, targets.json and a monthly CSV per seed to --out
  --seeds <list>      seeds for --targets: 1-5 or 1,3,4 (default: ${TARGET_SEEDS.join(',')})
  --long              with --targets: also the ${LONG_YEARS}-year runs (plants age out and are replaced): long.md,
                      long.json and a monthly CSV per seed
  --out <dir>         directory of the --targets files (default: test-results/proto-4)
  --help              this text`;

function fail(message: string): never {
  console.error(`sim: ${message}\n\n${HELP}`);
  process.exit(2);
}

function intOption(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) fail(`--${name} must be an integer, got "${value}"`);
  return n;
}

function taxOption(value: string | undefined): PerZone<number> | undefined {
  if (value === undefined) return undefined;
  const parts = value.split(',').map(Number);
  const { min, max } = BALANCE.taxes;
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < min || n > max)) {
    fail(`--tax needs three integer rates ${min}..${max} as R,C,I, got "${value}"`);
  }
  return { R: parts[0]!, C: parts[1]!, I: parts[2]! };
}

/** Buildings by stage: R and C 1–8, I 1–3 (P5-02). */
function stages(s: StageCounts, top = 8): string {
  return s.slice(0, top).join('/');
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

const COLUMNS: [title: string, width: number, cell: (r: MonthRecord) => string | number][] = [
  ['year', 5, (r) => (r.month % 12 === 0 ? r.month / 12 : (r.month / 12).toFixed(1))],
  ['date', 7, (r) => r.date],
  ['P', 6, (r) => r.population],
  ['Jc', 5, (r) => r.jobsC],
  ['Ji', 5, (r) => r.jobsI],
  ['dR', 4, (r) => Math.round(r.demand.R)],
  ['dC', 4, (r) => Math.round(r.demand.C)],
  ['dI', 4, (r) => Math.round(r.demand.I)],
  ['funds', 8, (r) => r.funds],
  ['net', 6, (r) => r.net],
  ['R 1/2/3/4/5/6/7/8', 30, (r) => stages(r.buildingsByStage.R)],
  ['C 1/2/3/4/5/6/7/8', 30, (r) => stages(r.buildingsByStage.C)],
  ['I 1/2/3', 12, (r) => stages(r.buildingsByStage.I, 3)],
  ['aband', 5, (r) => r.abandoned.R + r.abandoned.C + r.abandoned.I],
  ['power', 9, (r) => `${r.powerDemand}/${r.powerSupply}`],
  ['water', 9, (r) => `${r.waterDemand}/${r.waterSupply}`],
];

const pct = (x: number): string => `${Math.round(x * 100)}`;

/** Population of the twelve developer types by year, with their demand (P5-03, GAME_DESIGN proto-5 §2, §5). */
const TYPE_COLUMNS: [title: string, width: number, cell: (r: MonthRecord) => string | number][] = [
  ['year', 5, (r) => (r.month % 12 === 0 ? r.month / 12 : (r.month / 12).toFixed(1))],
  ...DEVELOPER_TYPES.map((t): [string, number, (r: MonthRecord) => string] => [t, 12, (r) => `${r.typePopulation[t]} (${Math.round(r.typeDemand[t])})`]),
];

/** The budget, loans, ordinances and strikes, services, social indicators and risks, waste by year (P2-12, P3-15). */
const SYSTEM_COLUMNS: [title: string, width: number, cell: (r: MonthRecord) => string | number][] = [
  ['year', 5, (r) => (r.month % 12 === 0 ? r.month / 12 : (r.month / 12).toFixed(1))],
  ['taxes', 6, (r) => r.income],
  ['opex', 6, (r) => r.expenses],
  ['opNet', 6, (r) => r.net],
  ['op%', 4, (r) => (r.income > 0 ? Math.round((100 * r.net) / r.income) : '-')],
  ['cash', 6, (r) => r.cashflow],
  ['debt', 6, (r) => r.debt],
  ['loans', 5, (r) => r.loans],
  ['ord', 3, (r) => r.ordinances],
  ['strk', 4, (r) => r.strikes],
  ['cov P/F/E/H %', 15, (r) => SERVICE_KINDS.map((s) => pct(r.coverage[s])).join('/')],
  ['n P/F/E/H', 10, (r) => SERVICE_KINDS.map((s) => r.facilities[s]).join('/')],
  ['edu', 4, (r) => Math.round(r.education)],
  ['hlth', 4, (r) => Math.round(r.health)],
  ['crime', 5, (r) => Math.round(r.crime)],
  ['risk', 4, (r) => Math.round(r.fireRisk)],
  ['parks', 5, (r) => r.parks],
  ['wGen', 5, (r) => r.waste?.generated ?? 0],
  ['recyc', 5, (r) => r.waste?.recycled ?? 0],
  ['burn', 5, (r) => r.waste?.burned ?? 0],
  ['decay', 5, (r) => r.waste?.decomposed ?? 0],
  ['street', 6, (r) => r.waste?.street ?? 0],
  ['lfMass', 7, (r) => r.waste?.landfill ?? 0],
  ['lfFree', 7, (r) => r.waste?.landfillFree ?? 0],
  ['fires', 5, (r) => `${r.fires}/${r.fireDamage}`],
];

function tableRow(cells: (string | number)[], columns = COLUMNS): string {
  return cells.map((c, i) => pad(c, columns[i]![1])).join(' ');
}

/** Waste mass report fields in the CSV (P2-12; P3-09: `collected`, no recycling capacity), prefixed `waste_`. */
const WASTE_FIELDS = [
  'generated', 'recycled', 'burned', 'decomposed', 'landfilled', 'collected', 'street', 'unprocessed', 'unreachable', 'landfill',
  'landfillFree', 'intakeCapacity', 'incinerationCapacity',
] as const;

/**
 * The first prototype's columns (unchanged, in order), then the proto-2 ones (P2-12): the budget (income,
 * expenses and net are the taxes, operating expenses and operating result), expense lines, funding,
 * service coverage and facilities, social means, waste flows and fires; then proto-3's (P3-15): loans
 * outstanding, ordinances in force, departments on strike; then proto-4's (P4-08): the networks.
 */
const CSV_HEADER = [
  'month', 'date', 'P', 'Jc', 'Ji', 'demandR', 'demandC', 'demandI', 'funds', 'income', 'expenses', 'net',
  ...ZONE_KEYS.flatMap((z) => Array.from({ length: BALANCE.stages.max[z] }, (_, k) => `${z}${k + 1}`)),
  'abandoned', 'powerSupply', 'powerDemand', 'waterSupply', 'waterDemand',
  'cashflow', 'capital', 'loanDraws', 'principal', 'debt',
  ...EXPENSE_LINES.map((l) => `exp_${l}`),
  ...DEPARTMENTS.map((d) => `funding_${d}`),
  ...SERVICE_KINDS.flatMap((s) => [`cov_${s}`, `n_${s}`, `working_${s}`]),
  'parks', 'education', 'health', 'crime', 'fireRisk',
  ...WASTE_FIELDS.map((f) => `waste_${f}`),
  'fires', 'fireDamage', 'burned',
  'loans', 'ordinances', 'strikes',
  'lineTiles', 'pipeTiles', 'brokenPipes', 'lineUpkeep', 'pipeUpkeep', 'rci', 'unpowered', 'stage2', 'dry',
  'stations', 'minCondition', 'maxUpkeepFactor', 'sparks', 'bursts', 'explosions', 'utilityStrikes', 'homeWater', 'worstPump',
].join(',');

function csvRow(r: MonthRecord): string {
  const levels = ZONE_KEYS.flatMap((z) => {
    const s = r.buildingsByStage[z];
    return s.slice(0, BALANCE.stages.max[z]);
  });
  return [
    r.month, r.date, r.population, r.jobsC, r.jobsI,
    r.demand.R.toFixed(2), r.demand.C.toFixed(2), r.demand.I.toFixed(2),
    r.funds, r.income, r.expenses, r.net, ...levels,
    r.abandoned.R + r.abandoned.C + r.abandoned.I, r.powerSupply, r.powerDemand, r.waterSupply, r.waterDemand,
    r.cashflow, r.capital, r.loanDraws, r.principal, r.debt,
    ...EXPENSE_LINES.map((l) => r.expenseLines[l] ?? 0),
    ...DEPARTMENTS.map((d) => r.funding[d]),
    ...SERVICE_KINDS.flatMap((s) => [r.coverage[s], r.facilities[s], r.working[s]]),
    r.parks, r.education, r.health, r.crime, r.fireRisk,
    ...WASTE_FIELDS.map((f) => r.waste?.[f] ?? 0),
    r.fires, r.fireDamage, r.burned.R + r.burned.C + r.burned.I,
    r.loans, r.ordinances, r.strikes,
    ...networkCells(r),
  ].join(',');
}

/** Proto-4's columns (P4-08): the networks of the month (`NetworkRecord`). */
function networkCells(r: MonthRecord): (string | number)[] {
  const n = r.networks;
  return [
    n.lineTiles, n.pipeTiles, n.brokenPipes, n.lineUpkeep.toFixed(2), n.pipeUpkeep.toFixed(2), n.rci, n.unpowered, n.stage2, n.dry,
    n.stations, n.minCondition ?? '', n.maxUpkeepFactor.toFixed(3), n.sparks, n.bursts, n.explosions, n.utilityStrikes, n.homeWater.toFixed(1), n.worstPump.toFixed(1),
  ];
}

/** Reasons of the inspector over zoned tiles (one per building), most frequent first. */
function whySummary(player: Autoplayer): string {
  const { state } = player;
  const { world } = state;
  const counts = new Map<string, number>();
  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) {
      const i = y * world.width + x;
      const zone = zoneKeyOf(world.zone[i] ?? 0);
      if (!zone) continue;
      const b = getBuildingAt(state, x, y);
      if (b && (b.x !== x || b.y !== y)) continue;
      const what = b ? `${zone}${b.stage} ${b.w}x${b.h}` : `${zone} lot`;
      const blockers = getDevelopmentBlockers(state, x, y);
      const key = `${what}: ${blockers.length === 0 ? 'growing' : blockers.map((c) => c.code).join('+')}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, n]) => `${pad(n, 6)}  ${key}`)
    .join('\n');
}

function seedsOption(value: string | undefined): number[] {
  if (value === undefined) return [...TARGET_SEEDS];
  const range = /^(\d+)-(\d+)$/.exec(value);
  const seeds = range ? Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, k) => Number(range[1]) + k) : value.split(',').map(Number);
  if (seeds.length === 0 || seeds.some((n) => !Number.isInteger(n))) fail(`--seeds needs integers as 1-5 or 1,2,3, got "${value}"`);
  return seeds;
}

/** `--targets`: the PLAN §6 report by seed (tools/balance-targets.ts). Exit code 1 when a target fails. */
function targets(seeds: readonly number[], out: string, long: boolean): void {
  mkdirSync(out, { recursive: true });
  const started = performance.now();
  const reports = seeds.map((seed) => {
    const report = seedReport(seed);
    const player = reasonableRun(seed);
    writeFileSync(join(out, `reasonable-seed${seed}.csv`), `${CSV_HEADER}\n${player.months.map(csvRow).join('\n')}\n`);
    console.error(`seed ${seed}: ${seedOk(report) ? 'all targets hold' : 'a target fails'} (hash ${hashState(player.state)})`);
    return report;
  });
  const title = `# PLAN §6 targets of proto-3 and proto-4: reasonable, 64×64, taxes 9%, ${TARGET_YEARS} years\n\n`;
  const table = formatReport(reports);
  writeFileSync(join(out, 'targets.md'), `${title}${table}\n`);
  writeFileSync(join(out, 'targets.json'), `${JSON.stringify({ seeds: reports }, null, 2)}\n`);
  console.log(table);
  let ok = reports.every(seedOk) && strikesOk(reports) && networkSeedsOk(reports).ok;
  if (long) {
    const results: LongResult[] = seeds.map((seed) => {
      const months: MonthRecord[] = [];
      const r = longRun(seed, LONG_YEARS, (m) => months.push(m));
      writeFileSync(join(out, `long-seed${seed}.csv`), `${CSV_HEADER}\n${months.map(csvRow).join('\n')}\n`);
      console.error(`seed ${seed}: ${LONG_YEARS} years, lowest condition ${r.minCondition}%, ${r.explosions} explosions`);
      return r;
    });
    const longTable = formatLong(results);
    writeFileSync(join(out, 'long.md'), `# PLAN §6 long run of proto-4: reasonable, 64×64, ${LONG_YEARS} years\n\n${longTable}\n`);
    writeFileSync(join(out, 'long.json'), `${JSON.stringify({ seeds: results }, null, 2)}\n`);
    console.log(`\n${longTable}`);
    ok = ok && longOk(results);
  }
  console.log(`\n${ok ? 'all targets hold' : 'TARGETS FAIL'} on seeds ${seeds.join(', ')}; files in ${out} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
  if (!ok) process.exitCode = 1;
}

function main(): void {
  const { values } = parseArgs({
    options: {
      strategy: { type: 'string', default: 'reasonable' },
      seed: { type: 'string' },
      size: { type: 'string' },
      preset: { type: 'string', default: 'flat' },
      years: { type: 'string' },
      months: { type: 'string' },
      tax: { type: 'string' },
      name: { type: 'string' },
      csv: { type: 'string' },
      save: { type: 'string' },
      why: { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      targets: { type: 'boolean', default: false },
      seeds: { type: 'string' },
      long: { type: 'boolean', default: false },
      out: { type: 'string', default: 'test-results/proto-4' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (values.targets) {
    targets(seedsOption(values.seeds), values.out, values.long);
    return;
  }
  const name = values.strategy;
  if (!isStrategyName(name)) fail(`unknown strategy "${name}"`);
  const seed = intOption(values.seed, 'seed', 1);
  const size = intOption(values.size, 'size', BALANCE.map.defaultSize);
  if (!isSimMapSize(size)) fail(`--size must be one of ${SIM_MAP_SIZES.join(', ')}`);
  const preset = values.preset;
  if (!isMapPreset(preset)) fail(`--preset must be one of ${MAP_PRESETS.join(', ')}, got "${preset}"`);
  const years = intOption(values.years, 'years', 12);
  const extraMonths = intOption(values.months, 'months', 0);
  const months = years * 12 + extraMonths;
  if (years < 0 || extraMonths < 0 || months < 1) fail('--years and --months must be ≥ 0 and play at least a month');
  const taxes = taxOption(values.tax);

  const player = new Autoplayer({
    seed,
    size,
    preset,
    strategy: createStrategy(name, { taxes }),
    name: values.name,
    createdAt: new Date().toISOString(),
  });
  const quiet = values.quiet;
  if (!quiet) {
    const span = `${years} years${extraMonths ? ` ${extraMonths} months` : ''}`;
    console.log(`${name} (${strategyDescription(name)}), seed ${seed}, ${size}×${size}${preset === 'flat' ? '' : ` ${preset}`}, ${span}`);
    console.log(tableRow(COLUMNS.map(([title]) => title)));
  }
  const started = performance.now();
  const yearEnds: MonthRecord[] = [];
  player.runMonths(months, (record) => {
    const yearEnd = record.month % 12 === 0 || record.month === months;
    if (!yearEnd) return;
    yearEnds.push(record);
    if (!quiet) console.log(tableRow(COLUMNS.map(([, , cell]) => cell(record))));
  });
  const elapsed = performance.now() - started;
  if (!quiet) {
    console.log(`\nBudget, services and waste (the closing month of each year):`);
    console.log(tableRow(SYSTEM_COLUMNS.map(([title]) => title), SYSTEM_COLUMNS));
    for (const r of yearEnds) console.log(tableRow(SYSTEM_COLUMNS.map(([, , cell]) => cell(r)), SYSTEM_COLUMNS));
    console.log(`\nPopulation by developer type — residents of homes, occupied jobs of the rest (demand ±1 000 in brackets; P5-03):`);
    console.log(tableRow(TYPE_COLUMNS.map(([title]) => title), TYPE_COLUMNS));
    for (const r of yearEnds) console.log(tableRow(TYPE_COLUMNS.map(([, , cell]) => cell(r)), TYPE_COLUMNS));
  }

  if (values.csv) writeFileSync(values.csv, `${CSV_HEADER}\n${player.months.map(csvRow).join('\n')}\n`);
  if (values.save) writeFileSync(values.save, `${saveFileText(serialize(player.state, new Date().toISOString()))}\n`);
  if (values.why) console.log(`\nWhy not growing (zoned tiles, one per building):\n${whySummary(player)}`);

  const last = player.months.at(-1)!;
  const commands = player.session.commandLog.length;
  // Refused commands and terrain-cut ones (P5-01) on their own line, so the closing line stays the last one.
  const tally = (m: ReadonlyMap<string, number>): string => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`).join(', ');
  if (player.refused.size > 0 || player.skipped.size > 0) {
    console.log(`refused commands: ${tally(player.refused) || 'none'}; terrain-skipped tiles: ${tally(player.skipped) || 'none'}`);
  }
  console.log(
    `${name}${preset === 'flat' ? '' : ` ${preset}`} seed ${seed}: P ${last.population}, funds ${last.funds}, ${player.state.buildings.length} buildings, ` +
      `${commands} commands, hash ${hashState(player.state)}, ${(elapsed / 1000).toFixed(2)} s`,
  );
}

main();
