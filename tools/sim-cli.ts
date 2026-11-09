// Console run of the simulation (T16): `npm run sim -- --strategy reasonable --seed 1 --years 12`.
// The autoplayer plays a city without rendering; a table by year goes to stdout, optionally a
// monthly CSV and a save file (fixtures/saves/*.json are made this way, see its README).

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { BALANCE } from '../src/core/config/balance.ts';
import { hashState } from '../src/core/hash.ts';
import { getDevelopmentBlockers } from '../src/core/sim/blockers.ts';
import type { PerZone, StageCounts } from '../src/core/state.ts';
import { isSimMapSize, SIM_MAP_SIZES } from '../src/core/state.ts';
import { ZONE_KEYS, zoneKeyOf } from '../src/core/types.ts';
import { getBuildingAt } from '../src/core/world/buildings.ts';
import { saveFileText, serialize } from '../src/persistence/format.ts';
import { Autoplayer, type MonthRecord } from './autoplayer.ts';
import { createStrategy, isStrategyName, STRATEGY_NAMES, strategyDescription } from './strategies/index.ts';

const HELP = `Usage: npm run sim -- [options]

  --strategy <name>   ${STRATEGY_NAMES.join(', ')} (default: reasonable)
  --seed <n>          map and simulation seed (default: 1)
  --size <n>          map side: ${SIM_MAP_SIZES.join(', ')} (default: 64; 256 only here and in the bench)
  --years <n>         years to play (default: 12)
  --months <n>        extra months after the years (e.g. --years 0 --months 8)
  --tax R,C,I         tax rates in percent instead of the strategy's (e.g. 9,7,7)
  --name <text>       city name
  --csv <file>        monthly CSV: date, P, Jc, Ji, demand, funds, income, expenses, buildings by stage
  --save <file>       save file of the final city (the game's save format)
  --why               what holds the zoned tiles back at the end (the inspector's reasons)
  --quiet             only the final line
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
  const { min, max } = BALANCE.economy.tax;
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < min || n > max)) {
    fail(`--tax needs three integer rates ${min}..${max} as R,C,I, got "${value}"`);
  }
  return { R: parts[0]!, C: parts[1]!, I: parts[2]! };
}

function stages(s: StageCounts): string {
  return `${s[1]}/${s[2]}/${s[3]}/${s.big}`;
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
  ['R 1/2/3/2x2', 15, (r) => stages(r.buildingsByLevel.R)],
  ['C 1/2/3/2x2', 14, (r) => stages(r.buildingsByLevel.C)],
  ['I 1/2/3/2x2', 14, (r) => stages(r.buildingsByLevel.I)],
  ['aband', 5, (r) => r.abandoned.R + r.abandoned.C + r.abandoned.I],
  ['power', 9, (r) => `${r.powerDemand}/${r.powerSupply}`],
  ['water', 9, (r) => `${r.waterDemand}/${r.waterSupply}`],
];

function tableRow(cells: (string | number)[]): string {
  return cells.map((c, i) => pad(c, COLUMNS[i]![1])).join(' ');
}

const CSV_HEADER = [
  'month', 'date', 'P', 'Jc', 'Ji', 'demandR', 'demandC', 'demandI', 'funds', 'income', 'expenses', 'net',
  ...ZONE_KEYS.flatMap((z) => [`${z}1`, `${z}2`, `${z}3`, `${z}2x2`]),
  'abandoned', 'powerSupply', 'powerDemand', 'waterSupply', 'waterDemand',
].join(',');

function csvRow(r: MonthRecord): string {
  const levels = ZONE_KEYS.flatMap((z) => {
    const s = r.buildingsByLevel[z];
    return [s[1], s[2], s[3], s.big];
  });
  return [
    r.month, r.date, r.population, r.jobsC, r.jobsI,
    r.demand.R.toFixed(2), r.demand.C.toFixed(2), r.demand.I.toFixed(2),
    r.funds, r.income, r.expenses, r.net, ...levels,
    r.abandoned.R + r.abandoned.C + r.abandoned.I, r.powerSupply, r.powerDemand, r.waterSupply, r.waterDemand,
  ].join(',');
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
      const what = b ? `${zone}${b.w > 1 ? '2x2' : b.level}` : `${zone} lot`;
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

function main(): void {
  const { values } = parseArgs({
    options: {
      strategy: { type: 'string', default: 'reasonable' },
      seed: { type: 'string' },
      size: { type: 'string' },
      years: { type: 'string' },
      months: { type: 'string' },
      tax: { type: 'string' },
      name: { type: 'string' },
      csv: { type: 'string' },
      save: { type: 'string' },
      why: { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const name = values.strategy;
  if (!isStrategyName(name)) fail(`unknown strategy "${name}"`);
  const seed = intOption(values.seed, 'seed', 1);
  const size = intOption(values.size, 'size', BALANCE.map.defaultSize);
  if (!isSimMapSize(size)) fail(`--size must be one of ${SIM_MAP_SIZES.join(', ')}`);
  const years = intOption(values.years, 'years', 12);
  const extraMonths = intOption(values.months, 'months', 0);
  const months = years * 12 + extraMonths;
  if (years < 0 || extraMonths < 0 || months < 1) fail('--years and --months must be ≥ 0 and play at least a month');
  const taxes = taxOption(values.tax);

  const player = new Autoplayer({
    seed,
    size,
    strategy: createStrategy(name, { taxes }),
    name: values.name,
    createdAt: new Date().toISOString(),
  });
  const quiet = values.quiet;
  if (!quiet) {
    const span = `${years} years${extraMonths ? ` ${extraMonths} months` : ''}`;
    console.log(`${name} (${strategyDescription(name)}), seed ${seed}, ${size}×${size}, ${span}`);
    console.log(tableRow(COLUMNS.map(([title]) => title)));
  }
  const started = performance.now();
  player.runMonths(months, (record) => {
    const yearEnd = record.month % 12 === 0 || record.month === months;
    if (!quiet && yearEnd) console.log(tableRow(COLUMNS.map(([, , cell]) => cell(record))));
  });
  const elapsed = performance.now() - started;

  if (values.csv) writeFileSync(values.csv, `${CSV_HEADER}\n${player.months.map(csvRow).join('\n')}\n`);
  if (values.save) writeFileSync(values.save, `${saveFileText(serialize(player.state, new Date().toISOString()))}\n`);
  if (values.why) console.log(`\nWhy not growing (zoned tiles, one per building):\n${whySummary(player)}`);

  const last = player.months.at(-1)!;
  const commands = player.session.commandLog.length;
  console.log(
    `${name} seed ${seed}: P ${last.population}, funds ${last.funds}, ${player.state.buildings.length} buildings, ` +
      `${commands} commands, hash ${hashState(player.state)}, ${(elapsed / 1000).toFixed(2)} s`,
  );
}

main();
