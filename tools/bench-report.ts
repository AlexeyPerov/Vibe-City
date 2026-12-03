// Results of `npm run bench` (tools/bench.ts, T19, P2-13): statistics, the console table and the
// PASS/FAIL rows of the proto-2 PLAN §7 that a Node run checks.

import type { CoverageService } from '../src/core/sim/coverage-field.ts';
import type { ServiceKind } from '../src/core/types.ts';
import type { SimMapSize } from '../src/core/state.ts';
import type { StrategyName } from './strategies/index.ts';

/** Load put on a fixture city before it is timed (P2-13): what the month close must still afford. */
export type Pressure =
  | 'overload'
  | 'backlog'
  | 'landfill-full'
  | 'blackout'
  | 'ordinances'
  | 'lines'
  | 'water-shortage'
  | 'aging'
  | 'incidents'
  | 'treatment';
/**
 * Proto-4 (P4-09): `lines` — power lines over free land (long lines, many tiles); `water-shortage` — the water department
 * at the level that gives ~90 % of the use (the radius shrinks); `aging` — every plant and water building at 90 % of
 * its life (output down, upkeep up); `incidents` — power and water at 40 % (sparks, bursts, sinkholes); `treatment` — a
 * water treatment plant (its −300 over 48 tiles in the water field).
 */
export const PRESSURES: readonly Pressure[] = [
  'overload',
  'backlog',
  'landfill-full',
  'blackout',
  'ordinances',
  'lines',
  'water-shortage',
  'aging',
  'incidents',
  'treatment',
];

/**
 * A city to time: grown by the autoplayer until it saturates (`strategy`), or a save fixture
 * (`fixtures/saves/<fixture>.json`) with an optional pressure.
 */
export interface Scenario {
  size: SimMapSize;
  strategy: StrategyName | null;
  fixture?: string;
  pressure?: Pressure;
}

export function scenarioName(sc: Pick<Scenario, 'size' | 'strategy' | 'fixture' | 'pressure'>): string {
  if (sc.fixture) return `${sc.fixture}${sc.pressure ? `+${sc.pressure}` : ''}`;
  return `${sc.size}×${sc.size} ${sc.strategy}`;
}

export interface Stats {
  n: number;
  mean: number;
  p95: number;
  max: number;
}

export function stats(xs: readonly number[]): Stats {
  if (xs.length === 0) return { n: 0, mean: 0, p95: 0, max: 0 };
  const sorted = [...xs].sort((a, b) => a - b);
  return {
    n: xs.length,
    mean: xs.reduce((a, b) => a + b, 0) / xs.length,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!,
    max: sorted[sorted.length - 1]!,
  };
}

export interface SaturationResult {
  years: number;
  saturated: boolean;
  seconds: number;
  buildings: number;
  population: number;
}

/** The city a fixture scenario starts from (after its pressure, before the warm-up). */
export interface CityResult {
  buildings: number;
  population: number;
  /** Civic buildings of the four services. */
  facilities: number;
  landfillTiles: number;
  /** Units on landfills and in street backlogs (buildings and piles). */
  landfillStored: number;
  streetWaste: number;
}

export interface EditResult {
  name: string;
  ms: Stats;
}

export interface SaveResult {
  bytes: number;
  serializeMs: number;
  loadMs: number;
}

/**
 * The proto-2 parts of the save on their own (P2-13): the density layer, the five new building columns,
 * the 120-month history table and the small JSON parts (waste store, funding, ledger, loan, options,
 * incidents, loans, strikes, tax memory, ordinances) — bytes and their encode / decode time with the save's codecs.
 */
export interface SavePartsResult {
  bytes: number;
  share: number;
  encodeMs: number;
  decodeMs: number;
  parts: Record<string, number>;
}

/** One service of a city: what the allocation has to look at (the criterion "no all-pairs pass"). */
export interface ServicePairs {
  service: ServiceKind;
  facilities: number;
  working: number;
  consumers: number;
  /** Facility–consumer pairs within the radius that the allocation orders (working, road, demand). */
  admissible: number;
  /** facilities × consumers: what an all-pairs pass would visit. */
  allPairs: number;
  demand: number;
  served: number;
  /** One `allocate` of this service, median of 5. */
  ms: number;
}

/** One full rebuild of a coverage field of the city (P3-05): stations, the tiles their circles cover, time. */
export interface FieldResult {
  service: CoverageService;
  sources: number;
  /** Σ π r² of the stations: the tiles a rebuild visits. */
  tiles: number;
  /** One rebuild (sources and field), median of 9. */
  ms: number;
}

/**
 * The fire hazard of the city (P3-06, PLAN proto-3 §8): hot tiles and hotspots, a full search of the
 * hotspots (what a change of the hot tiles costs) and the whole `fireHazard` of one moment (flammability
 * of every building and the hot-tile key; the hotspots kept).
 */
export interface HotspotResult {
  hot: number;
  hotspots: number;
  /** One `findHotspots` over the city's hot tiles, median of 9. */
  ms: number;
  /** One `fireHazard` with the hotspots already kept, median of 9. */
  hazardMs: number;
}

export interface ScenarioResult extends Scenario {
  name: string;
  seed: number | null;
  saturation: SaturationResult | null;
  city: CityResult;
  warmup: number;
  ticks: number;
  /** Every tick. */
  tick: Stats;
  /** Ticks without a month end (PLAN §7 "ordinary tick"). */
  ordinary: Stats;
  /** Month ends: the whole tick of the last day of a month. */
  monthTick: Stats;
  /** All monthly steps of a month end together. */
  month: Stats;
  daily: Record<string, Stats>;
  monthly: Record<string, Stats>;
  services: ServicePairs[];
  fields: FieldResult[];
  hotspots: HotspotResult;
  edits: EditResult[];
  /** Proto-4 (P4-09): the networks recomputed after each network edit, and a rebuild of the water pollution field. */
  networks: NetworkBench;
  save: SaveResult;
  saveParts: SavePartsResult;
  hash: string;
}

/**
 * The networks of a city (P4-09, PLAN proto-4 §8): `recompute` — the power and water recompute (`recomputeUtilities`)
 * after each network edit (a line or a pipe of 30 tiles, a zone strip that conducts, a line tile bulldozed, a plant
 * placed); `waterField` — a full rebuild of the water pollution field (what a source change costs); the city's line and
 * pipe tiles.
 */
export interface NetworkBench {
  recompute: Stats;
  waterField: number;
  lineTiles: number;
  pipeTiles: number;
}

/** Allocation of one service on a synthetic map with many facilities (P2-13): pairs grow with the radius, not with F × C. */
export interface ScalingResult {
  size: number;
  facilities: number;
  consumers: number;
  admissible: number;
  allPairs: number;
  ms: number;
}

const ms = (s: Stats): string => `${s.mean.toFixed(3).padStart(8)} ${s.p95.toFixed(3).padStart(8)} ${s.max.toFixed(3).padStart(8)}`;
const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

export function printScenario(r: ScenarioResult, log: (s: string) => void): void {
  const c = r.city;
  log(
    `  city: ${c.buildings} buildings, ${c.population} people, ${c.facilities} service buildings, ${c.landfillTiles} landfill tiles ` +
      `(${c.landfillStored} units), street waste ${c.streetWaste}; warm-up ${r.warmup} ticks`,
  );
  log(`  ${r.ticks} ticks (${r.month.n} month ends), ms       mean      p95      max`);
  log(`  tick                         ${ms(r.tick)}`);
  log(`  ordinary tick                ${ms(r.ordinary)}`);
  for (const [name, s] of Object.entries(r.daily)) log(`    daily ${name.padEnd(20)} ${ms(s)}`);
  log(`  month-end tick               ${ms(r.monthTick)}`);
  log(`  month end (all monthly)      ${ms(r.month)}`);
  for (const [name, s] of Object.entries(r.monthly)) log(`    monthly ${name.padEnd(18)} ${ms(s)}`);
  for (const s of r.services) {
    log(
      `  ${s.service.padEnd(9)} ${String(s.facilities).padStart(3)} facilities (${s.working} working), ${s.consumers} consumers: ` +
        `${s.admissible} pairs of ${s.allPairs} all-pairs, served ${s.served} of ${s.demand}, allocate ${s.ms.toFixed(2)} ms`,
    );
  }
  for (const f of r.fields) {
    log(`  ${f.service.padEnd(9)} field: ${String(f.sources).padStart(3)} stations, ~${f.tiles} tiles, rebuild ${f.ms.toFixed(3)} ms`);
  }
  for (const e of r.edits) log(`  edit ${e.name.padEnd(23)} ${ms(e.ms)}   (${e.ms.n} edits)`);
  const n = r.networks;
  log(`  networks: ${n.lineTiles} line, ${n.pipeTiles} pipe tiles; recompute after an edit ${ms(n.recompute)}   (${n.recompute.n}); water field rebuild ${n.waterField.toFixed(3)} ms`);
  log(`  save ${r.save.serializeMs.toFixed(1)} ms, load ${r.save.loadMs.toFixed(1)} ms, ${Math.round(r.save.bytes / 1024)} KB; hash ${r.hash}`);
  const p = r.saveParts;
  log(
    `    proto-2 parts ${kb(p.bytes)} (${(p.share * 100).toFixed(0)}%): encode ${p.encodeMs.toFixed(2)} ms, decode ${p.decodeMs.toFixed(2)} ms — ` +
      Object.entries(p.parts).map(([k, v]) => `${k} ${kb(v)}`).join(', '),
  );
}

export function printScaling(rows: readonly ScalingResult[], log: (s: string) => void): void {
  log('\nAllocation scaling (one service, synthetic map, catalogue clinics)');
  log('  map    facilities  consumers  admissible pairs   all-pairs    allocate ms');
  for (const r of rows) {
    log(
      `  ${`${r.size}×${r.size}`.padEnd(8)} ${String(r.facilities).padStart(8)} ${String(r.consumers).padStart(10)} ${String(r.admissible).padStart(17)} ` +
        `${String(r.allPairs).padStart(11)} ${r.ms.toFixed(2).padStart(13)}`,
    );
  }
}

export interface Check {
  metric: string;
  budget: string;
  actual: string;
  /** `null`: measured without a budget (256×256, PLAN §7). */
  pass: boolean | null;
}

/**
 * Save file budget of a dense 64×64 in KB: 200 in the first prototype; proto-2 grew it with the density
 * layer and building columns (P2-D12) and a 120-month budget history (P2-D18, provisionally 320–340 KB).
 * The v2 format writes the history as a column table (P2-07): the stress 64×64 save is ~210 KB, the
 * synthetic dense city of `format.test.ts` ~206 KB; 240 KB is the final v2 budget (DECISIONS P2-D22,
 * proto-2 PLAN §7). `format.test.ts` checks the synthetic city against the same number. Proto-3 (P3-16): PLAN §8
 * allowed 260 KB for the v3 fields; the v3 files stay within 240 — the densest 64×64 is demo-64 at 213 KB (loans,
 * ordinances, strikes and building funding add a few KB), the bench cities 188–207 KB —, so the budget stays 240.
 */
export const SAVE_BUDGET_KB_64 = 240;

/** proto-2 PLAN §7: p95 of an ordinary tick and of a month end, by map size. */
export const TICK_BUDGET_MS: Partial<Record<SimMapSize, number>> = { 64: 1, 128: 4 };
export const MONTH_BUDGET_MS: Partial<Record<SimMapSize, number>> = { 64: 10, 128: 40 };

/** p95 of a month end on 64×64 (proto-2 PLAN §7: the close now allocates services, waste and fires). */
export const MONTH_BUDGET_MS_64 = MONTH_BUDGET_MS[64]!;
/** PLAN proto-4 §8: the networks after an edit, p95 — 2 ms on 64, 6 on 128; the water pollution field rebuild — 3 and 10. */
export const NETWORK_BUDGET_MS: Partial<Record<SimMapSize, number>> = { 64: 2, 128: 6 };
export const WATER_FIELD_BUDGET_MS: Partial<Record<SimMapSize, number>> = { 64: 3, 128: 10 };

/**
 * PLAN rows a Node run checks (proto-2 PLAN §7): p95 of an ordinary tick ≤ 1 ms on 64 and ≤ 4 ms on 128,
 * p95 of a month end ≤ 10 ms on 64 and ≤ 40 ms on 128; the save of a 64×64 ≤ 200 ms and ≤ 240 KB (128×128:
 * the same scaled by the area, for information). 256×256 is reported without a budget.
 */
export function checks(results: readonly ScenarioResult[]): Check[] {
  const out: Check[] = [];
  const f = (n: number): string => n.toFixed(3);
  for (const r of results) {
    const tick = TICK_BUDGET_MS[r.size];
    const month = MONTH_BUDGET_MS[r.size];
    out.push({
      metric: `Ordinary tick p95, ${r.name}`,
      budget: tick === undefined ? 'no budget' : `≤ ${tick} ms`,
      actual: `${f(r.ordinary.p95)} ms (mean ${f(r.ordinary.mean)})`,
      pass: tick === undefined ? null : r.ordinary.p95 <= tick,
    });
    out.push({
      metric: `Month end p95, ${r.name}`,
      budget: month === undefined ? 'no budget' : `≤ ${month} ms`,
      actual: `${f(r.month.p95)} ms (max ${f(r.month.max)})`,
      pass: month === undefined ? null : r.month.p95 <= month,
    });
    // A coverage field is rebuilt within one tick when a station, its funding, a strike or its road changes
    // (PLAN proto-3 §8: by change, not every tick): the rebuild must fit the ordinary tick budget.
    for (const field of r.fields) {
      if (field.sources === 0) continue;
      out.push({
        metric: `${field.service[0]!.toUpperCase()}${field.service.slice(1)} field rebuild, ${r.name}`,
        budget: tick === undefined ? 'no budget' : `≤ ${tick} ms`,
        actual: `${f(field.ms)} ms (${field.sources} stations)`,
        pass: tick === undefined ? null : field.ms <= tick,
      });
    }
    // Hotspots are searched again only when the hot tiles change (PLAN proto-3 §8), at most once in a tick.
    out.push({
      metric: `Fire hotspots search, ${r.name}`,
      budget: tick === undefined ? 'no budget' : `≤ ${tick} ms`,
      actual: `${f(r.hotspots.ms)} ms (${r.hotspots.hot} hot tiles, ${r.hotspots.hotspots} hotspots; hazard ${f(r.hotspots.hazardMs)} ms)`,
      pass: tick === undefined ? null : r.hotspots.ms + r.hotspots.hazardMs <= tick,
    });
    const net = NETWORK_BUDGET_MS[r.size];
    out.push({
      metric: `Networks after an edit p95, ${r.name}`,
      budget: net === undefined ? 'no budget' : `≤ ${net} ms`,
      actual: `${f(r.networks.recompute.p95)} ms (${r.networks.recompute.n} edits; ${r.networks.lineTiles} line, ${r.networks.pipeTiles} pipe tiles)`,
      pass: net === undefined ? null : r.networks.recompute.p95 <= net,
    });
    const field = WATER_FIELD_BUDGET_MS[r.size];
    out.push({
      metric: `Water pollution field rebuild, ${r.name}`,
      budget: field === undefined ? 'no budget' : `≤ ${field} ms`,
      actual: `${f(r.networks.waterField)} ms`,
      pass: field === undefined ? null : r.networks.waterField <= field,
    });
    if (r.size === 64 || r.size === 128) {
      const scale = r.size === 128 ? 4 : 1;
      const note = scale > 1 ? ' (×4 area)' : '';
      out.push({
        metric: `Save / load, ${r.name}`,
        budget: `≤ ${200 * scale} ms, ≤ ${SAVE_BUDGET_KB_64 * scale} KB${note}`,
        actual: `${r.save.serializeMs.toFixed(1)} / ${r.save.loadMs.toFixed(1)} ms, ${Math.round(r.save.bytes / 1024)} KB`,
        pass: r.save.serializeMs <= 200 * scale && r.save.loadMs <= 200 * scale && r.save.bytes <= SAVE_BUDGET_KB_64 * 1024 * scale,
      });
    }
  }
  return out;
}
