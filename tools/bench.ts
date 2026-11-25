// `npm run bench` (T19, P2-13): simulation benchmark without a browser (proto-2 PLAN §7). Two kinds of
// cities:
// - grown: the autoplayer grows a city until it saturates (a year with < 2 % more buildings and < 5 %
//   more people, or `--max-years`);
// - fixtures: a save of `fixtures/saves/` (demo-64 has all five proto-2 systems, stress-64 and
//   stress-128 are the dense worst cases with services, waste plants and loaded landfills), optionally
//   under pressure (P2-13): `overload` — the four service departments at 25 % funding, every facility
//   at its limit (and on strike sooner or later, P3-02); `backlog` — waste collection unfunded, street backlogs
//   grow everywhere; `landfill-full` — every landfill tile full, nothing is accepted beyond what decomposes
//   (P3-09: no landfill air); P3-16: `blackout` — the power plants funded to ~80 % of the demand, a rolling
//   blackout every month (P3-10); `ordinances` — every ordinance the city may enact in force (P3-04).
// Then `--warmup` untimed days (JIT, caches), then `--ticks` days with every system timed: the whole
// tick, ordinary ticks apart from month ends (PLAN §7 budgets p95 of both), each daily system and each
// monthly step. Then the service allocation of the city (facilities, admissible pairs against
// facilities × consumers, time), one-tile edits, save / load and the proto-2 parts of the save on their
// own. A synthetic allocation-scaling table and the PASS/FAIL table against PLAN §7 close the run; the
// exit code is 1 when a row fails. 256×256 is measured without a budget.
//
//   npm run bench                              # grown 64/64/128/256 + demo-64, stress-64, stress-128 with pressures
//   npm run bench -- --size 256                # one grown map size (its default strategy)
//   npm run bench -- --size 64 --strategy stress --seed 3 --ticks 7200
//   npm run bench -- --fixtures stress-128 --pressure all     # fixtures only (also `--pressure none`)
//   npm run bench -- --json                    # also test-results/bench/<label>.json (history of runs)
//
// `reasonable` is the baseline player; on 128 and 256 it does not fill the map within decades, so the
// bigger maps use the `stress` player, which zones every block — the dense worst case.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { kindsOf, placeableSpec, producesFor } from '../src/core/config/civic.ts';
import { BALANCE } from '../src/core/config/balance.ts';
import { hashState } from '../src/core/hash.ts';
import type { Command } from '../src/core/rules/commands.ts';
import { computeStats } from '../src/core/sim/economy.ts';
import { hasFleet, hasOwnFunding } from '../src/core/sim/funding.ts';
import { hasRoadAccess } from '../src/core/sim/growth-rules.ts';
import { allocate, withinRadius, type AllocationConsumer, type AllocationFacility } from '../src/core/sim/service-allocation.ts';
import { buildField, COVERAGE_SERVICES, coverageSources } from '../src/core/sim/coverage-field.ts';
import { findHotspots, fireHazard } from '../src/core/sim/fires.ts';
import { serviceDemandOf, serviceFacilities } from '../src/core/sim/services.ts';
import { stepTick, SYSTEMS, type MonthlyStep, type SimSystem } from '../src/core/sim/tick.ts';
import { isSimMapSize, SIM_MAP_SIZES, type GameState, type SimMapSize } from '../src/core/state.ts';
import { ALLOCATED_SERVICES, isZoneKey, ORDINANCE_IDS, SERVICE_KINDS, ZoneType, type OrdinanceId, type PlaceableKind } from '../src/core/types.ts';
import { GameSession } from '../src/game/session.ts';
import { deserialize, parseSaveText, saveFileText, serialize } from '../src/persistence/format.ts';
import { decodeHistory, encodeHistory } from '../src/persistence/history-table.ts';
import { copyJson } from '../src/persistence/json.ts';
import { decodeTable, encodeTable } from '../src/persistence/table.ts';
import { decodeTyped, encodeTyped } from '../src/persistence/typed.ts';
import { Autoplayer } from './autoplayer.ts';
import {
  checks,
  PRESSURES,
  printScaling,
  printScenario,
  scenarioName,
  stats,
  type CityResult,
  type EditResult,
  type Pressure,
  type SaturationResult,
  type SavePartsResult,
  type SaveResult,
  type ScalingResult,
  type Scenario,
  type ScenarioResult,
  type ServicePairs,
  type FieldResult,
  type HotspotResult,
} from './bench-report.ts';
import { createStrategy, isStrategyName, type StrategyName } from './strategies/index.ts';

const OUT_DIR = 'test-results/bench';
const FIXTURE_DIR = 'fixtures/saves';

const GROWN: readonly Scenario[] = [
  { size: 64, strategy: 'reasonable' },
  { size: 64, strategy: 'stress' },
  { size: 128, strategy: 'stress' },
  { size: 256, strategy: 'stress' },
];
const DEFAULT_FIXTURES = ['demo-64', 'stress-64', 'stress-128'];
/** Fixtures that are also timed under every pressure by default (the dense ones). */
const PRESSURED_FIXTURES = new Set(['stress-64', 'stress-128']);
const DEFAULT_STRATEGY: Record<SimMapSize, StrategyName> = { 32: 'reasonable', 64: 'reasonable', 128: 'stress', 256: 'stress' };
const MAX_YEARS: Record<SimMapSize, number> = { 32: 20, 64: 30, 128: 25, 256: 20 };

interface Timings {
  tick: number[];
  ordinary: number[];
  monthTick: number[];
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
  const t: Timings = { tick: [], ordinary: [], monthTick: [], month: [], daily: {}, monthly: {} };
  const systems = timedSystems(t);
  for (let i = 0; i < ticks; i++) {
    const before = Object.values(t.monthly).reduce((n, xs) => n + xs.length, 0);
    const t0 = performance.now();
    stepTick(state, [], systems);
    const dt = performance.now() - t0;
    t.tick.push(dt);
    const monthly = Object.values(t.monthly);
    if (monthly.reduce((n, xs) => n + xs.length, 0) > before) {
      t.month.push(monthly.reduce((sum, xs) => sum + xs.at(-1)!, 0));
      t.monthTick.push(dt);
    } else {
      t.ordinary.push(dt);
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

/** A fixture city under pressure, made through ordinary commands where the game has one. */
function applyPressure(state: GameState, pressure: Pressure): void {
  const session = new GameSession(state, { speed: 0 });
  const fund = (department: 'police' | 'fire' | 'education' | 'health' | 'waste', level: number): void => {
    if (!session.dispatch({ type: 'setFunding', department, level }).ok) throw new Error(`setFunding ${department} ${level} refused`);
  };
  if (pressure === 'overload') for (const d of ['police', 'fire', 'education', 'health'] as const) fund(d, 25);
  if (pressure === 'backlog') fund('waste', 0);
  if (pressure === 'blackout') {
    const plants = state.buildings.filter((b) => b.state === 'active' && producesFor(b.kind) === 'power');
    const full = plants.reduce((a, b) => a + (placeableSpec(b.kind as PlaceableKind).output?.amount ?? 0), 0);
    if (full === 0) throw new Error('blackout: the city has no power plant');
    const level = Math.max(0, Math.floor(((0.8 * computeStats(state).powerDemand) / full) * 20) * 5);
    for (const b of plants) {
      if (!session.dispatch({ type: 'setBuildingFunding', id: b.id, funding: level }).ok) throw new Error(`setBuildingFunding ${b.id} refused`);
    }
  }
  if (pressure === 'ordinances') {
    // From the second month (an ordinance waits for the city's first month to pass): every one it may enact.
    for (const id of ORDINANCE_IDS) if (!state.economy.ordinances.includes(id)) session.dispatch({ type: 'enactOrdinance', id });
    if (state.economy.ordinances.length < ORDINANCE_IDS.length - 2) throw new Error(`ordinances: only ${state.economy.ordinances.length} in force`);
  }
  if (pressure === 'landfill-full') {
    // No command fills a landfill: the store is set directly (a bench-only city). Every landfill tile
    // holds its capacity, so nothing is accepted and every tile pollutes at full strength.
    const { zone, width } = state.world;
    const full = BALANCE.sanitation.landfill.capacityPerTile;
    state.waste.landfill = [];
    for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) state.waste.landfill.push({ tile: i, stored: full, remainder: 0 });
    if (state.waste.landfill.length === 0) throw new Error(`landfill-full: the city (${width}×${width}) has no landfill`);
  }
}

function cityOf(state: GameState): CityResult {
  const kinds = new Set<string>(SERVICE_KINDS.flatMap(kindsOf));
  let streetWaste = 0;
  for (const b of state.buildings) streetWaste += b.waste;
  for (const p of state.waste.street) streetWaste += p.amount;
  let landfillTiles = 0;
  for (const z of state.world.zone) if (z === ZoneType.Landfill) landfillTiles++;
  return {
    buildings: state.buildings.length,
    population: computeStats(state).population,
    facilities: state.buildings.filter((b) => kinds.has(b.kind)).length,
    landfillTiles,
    landfillStored: state.waste.landfill.reduce((s, c) => s + c.stored, 0),
    streetWaste,
  };
}

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

function timeIt(run: () => unknown, times = 5): number {
  const out: number[] = [];
  for (let k = 0; k < times; k++) {
    const t0 = performance.now();
    run();
    out.push(performance.now() - t0);
  }
  return median(out);
}

/** The allocation of each allocated service: facilities, pairs it orders against an all-pairs pass, time. */
function servicePairs(state: GameState): ServicePairs[] {
  const zone = state.buildings.filter((b) => b.state === 'active' && isZoneKey(b.kind));
  const road = zone.map((b) => hasRoadAccess(state, b));
  return ALLOCATED_SERVICES.map((service) => {
    const facilities = serviceFacilities(state, service);
    const consumers: AllocationConsumer[] = zone.map((b, k) => ({ id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, demand: serviceDemandOf(b, service), road: road[k]! }));
    let admissible = 0;
    for (const f of facilities) {
      if (f.status !== 'working' || f.effective === 0) continue;
      for (const c of consumers) if (c.road && c.demand > 0 && withinRadius(f, c, f.radius)) admissible++;
    }
    const a = allocate(service, facilities, consumers);
    return {
      service,
      facilities: facilities.length,
      working: facilities.filter((f) => f.status === 'working').length,
      consumers: consumers.length,
      admissible,
      allPairs: facilities.length * consumers.length,
      demand: a.demand,
      served: a.served,
      ms: timeIt(() => allocate(service, facilities, consumers)),
    };
  });
}

/**
 * A full rebuild of each coverage field of the city (P3-05, PLAN proto-3 §8): the stations as sources and
 * the field summed over the map — what a building, funding, strike or road change costs between two ticks
 * (`coverageField` keeps the field otherwise): police since P3-05, fire since P3-06.
 */
function fieldRebuilds(state: GameState): FieldResult[] {
  const { width, height } = state.world;
  return COVERAGE_SERVICES.map((service) => {
    const sources = coverageSources(state, service);
    let tiles = 0;
    for (const s of sources) tiles += Math.PI * s.radius * s.radius;
    return {
      service,
      sources: sources.length,
      tiles: Math.round(tiles),
      ms: timeIt(() => buildField(service, width, height, coverageSources(state, service)), 9),
    };
  });
}

/** The fire hazard of the city (P3-06): a full hotspot search over its hot tiles and one `fireHazard`. */
function hotspotSearch(state: GameState): HotspotResult {
  const { width, height } = state.world;
  const hazard = fireHazard(state);
  let hot = 0;
  for (const h of hazard.hot) hot += h;
  return {
    hot,
    hotspots: hazard.hotspots.length,
    ms: timeIt(() => findHotspots(width, height, hazard.hot), 9),
    hazardMs: timeIt(() => fireHazard(state), 9),
  };
}

/** A deterministic generator for synthetic layouts. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * One service on a synthetic map: a consumer (10 units) on 60 % of the tiles, `facilities` clinics of the
 * catalogue at random places (radius 24 from the centre, P3-07; police and fire have no places) — with 25 every clinic is over capacity,
 * with 400 their reaches overlap many times. The admissible pairs follow facilities × the consumers within
 * their radius, not facilities × all consumers.
 */
function allocationScaling(): ScalingResult[] {
  const out: ScalingResult[] = [];
  const spec = placeableSpec('clinic');
  for (const size of [128, 256]) {
    const rnd = lcg(size);
    const consumers: AllocationConsumer[] = [];
    for (let i = 0; i < size * size; i++) if (rnd() < 0.6) consumers.push({ id: i + 1, x: i % size, y: Math.floor(i / size), w: 1, h: 1, demand: 10, road: true });
    for (const count of [25, 100, 400]) {
      const facilities: AllocationFacility[] = Array.from({ length: count }, (_, k) => ({
        id: 1_000_000 + k,
        x: Math.floor(rnd() * (size - 2)),
        y: Math.floor(rnd() * (size - 2)),
        w: 2,
        h: 2,
        status: 'working',
        nominal: spec.places,
        places: spec.places,
        effective: spec.places,
        radius: spec.radius,
      }));
      let admissible = 0;
      for (const f of facilities) for (const c of consumers) if (withinRadius(f, c, f.radius)) admissible++;
      allocate('health', facilities, consumers);
      out.push({
        size,
        facilities: count,
        consumers: consumers.length,
        admissible,
        allPairs: count * consumers.length,
        ms: timeIt(() => allocate('health', facilities, consumers)),
      });
    }
  }
  return out;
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
    {
      name: 'funding change',
      ms: stats(
        make(() => {
          const out: Command[] = [];
          for (const level of [50, 100, 75, 0, 100]) for (const department of ['police', 'parks', 'waste', 'education'] as const) out.push({ type: 'setFunding', department, level });
          return out;
        }),
      ),
    },
    // Proto-3 (P3-16): the commands of the new systems, each a field, network or price recompute at most.
    {
      name: 'building funding',
      ms: stats(
        make((s) => {
          const out: Command[] = [];
          const own = s.buildings.filter((b) => b.state === 'active' && hasOwnFunding(b.kind)).slice(0, 10);
          for (const level of [50, 120]) for (const b of own) out.push({ type: 'setBuildingFunding', id: b.id, funding: level, ...(hasFleet(b.kind) ? { fleetFunding: level } : {}) });
          return out;
        }),
      ),
    },
    {
      name: 'police kiosk',
      ms: stats(make(() => tiles((i) => world.road[i] === 0 && world.building[i] === 0 && world.access[i] === 1).map((t) => ({ type: 'placeBuilding', kind: 'police_post', x: t.x, y: t.y }) as Command))),
    },
    { name: 'loan', ms: stats(make(() => Array.from({ length: 10 }, () => ({ type: 'takeLoan', amount: 5000 }) as Command))) },
    {
      name: 'ordinance',
      ms: stats(
        make((s) => {
          const out: Command[] = [];
          const ids: OrdinanceId[] = ['curfew', 'clean_air', 'smoke_detectors', 'power_saving', 'water_saving', 'paper_reduction', 'cpr_training', 'emission_checks', 'tire_recycling', 'gambling'];
          const toggle = (id: OrdinanceId, enact: boolean): Command => (enact ? { type: 'enactOrdinance', id } : { type: 'repealOrdinance', id });
          for (const id of ids) out.push(toggle(id, !s.economy.ordinances.includes(id)));
          for (const id of ids) out.push(toggle(id, s.economy.ordinances.includes(id)));
          return out;
        }),
      ),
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
  return { bytes: Buffer.byteLength(text), serializeMs: median(save), loadMs: median(load) };
}

/** The proto-2 parts of the save on their own, through the same codecs and pretty JSON as the file. */
function runSaveParts(state: GameState, totalBytes: number): SavePartsResult {
  const { world, buildings, economy } = state;
  const columns = buildings.map((b) => ({ education: b.education, health: b.health, waste: b.waste, wasteRemainder: b.wasteRemainder, abandonCause: b.abandonCause }));
  const small = {
    waste: state.waste,
    funding: economy.funding,
    ledger: economy.ledger,
    loans: economy.loans,
    strikes: economy.strikes,
    taxPeak: economy.taxPeak,
    ordinances: economy.ordinances,
    options: state.options,
    incidents: state.incidents,
  };
  const text = (v: unknown): string => JSON.stringify(v, null, 2);
  const encode = (): Record<string, string> => ({
    density: text(encodeTyped(world.density)),
    buildingColumns: text(encodeTable(columns, 'buildings', copyJson)),
    history: text(encodeHistory(economy.history, 'history')),
    other: text(copyJson(small, '')),
  });
  const parts = encode();
  const decode = (): void => {
    decodeTyped(JSON.parse(parts.density!), 'density', { length: world.density.length });
    decodeTable(JSON.parse(parts.buildingColumns!), 'buildings');
    decodeHistory(JSON.parse(parts.history!), 'history');
    JSON.parse(parts.other!);
  };
  const bytes = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Buffer.byteLength(v)]));
  const sum = Object.values(bytes).reduce((a, b) => a + b, 0);
  return { bytes: sum, share: sum / totalBytes, encodeMs: timeIt(encode), decodeMs: timeIt(decode), parts: bytes };
}

interface Opts {
  seed: number;
  ticks: number;
  warmup: number;
  maxYears: number | undefined;
}

function runScenario(sc: Scenario, opts: Opts, log: (s: string) => void): ScenarioResult {
  const name = scenarioName(sc);
  let state: GameState;
  let saturation: SaturationResult | null = null;
  if (sc.fixture) {
    state = deserialize(parseSaveText(readFileSync(join(FIXTURE_DIR, `${sc.fixture}.json`), 'utf8')));
    if (sc.pressure) applyPressure(state, sc.pressure);
    log(`${name}: fixture ${state.world.width}×${state.world.height}, hash ${hashState(state)}`);
  } else {
    const player = new Autoplayer({ seed: opts.seed, size: sc.size, strategy: createStrategy(sc.strategy!), createdAt: '2000-01-01T00:00:00.000Z' });
    saturation = saturate(player, opts.maxYears ?? MAX_YEARS[sc.size]);
    state = player.state;
    log(
      `${name} seed ${opts.seed}: ${saturation.saturated ? 'saturated' : 'stopped'} after ${saturation.years} years ` +
        `(${saturation.seconds.toFixed(1)} s), ${saturation.buildings} buildings, ${saturation.population} people`,
    );
  }
  const city = cityOf(state);
  for (let i = 0; i < opts.warmup; i++) stepTick(state);
  const t = runTicks(state, opts.ticks);
  const save = runSaveLoad(state);
  const result: ScenarioResult = {
    ...sc,
    size: state.world.width as SimMapSize,
    name,
    seed: sc.fixture ? null : opts.seed,
    saturation,
    city,
    warmup: opts.warmup,
    ticks: opts.ticks,
    tick: stats(t.tick),
    ordinary: stats(t.ordinary),
    monthTick: stats(t.monthTick),
    month: stats(t.month),
    daily: Object.fromEntries(Object.entries(t.daily).map(([k, v]) => [k, stats(v)])),
    monthly: Object.fromEntries(Object.entries(t.monthly).map(([k, v]) => [k, stats(v)])),
    services: servicePairs(state),
    fields: fieldRebuilds(state),
    hotspots: hotspotSearch(state),
    edits: runEdits(state),
    save,
    saveParts: runSaveParts(state, save.bytes),
    hash: hashState(state),
  };
  printScenario(result, log);
  return result;
}

function fixtureSize(name: string): SimMapSize {
  const m = /-(\d+)$/.exec(name);
  const size = m ? Number(m[1]) : NaN;
  if (!isSimMapSize(size)) throw new Error(`fixture "${name}": cannot tell its map size from the name`);
  return size;
}

function options() {
  const { values } = parseArgs({
    options: {
      size: { type: 'string' },
      strategy: { type: 'string' },
      fixtures: { type: 'string' },
      pressure: { type: 'string' },
      seed: { type: 'string', default: '1' },
      ticks: { type: 'string', default: '3600' },
      warmup: { type: 'string', default: '360' },
      'max-years': { type: 'string' },
      'no-scaling': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      label: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(
      'Usage: npm run bench -- [--size 64|128|256] [--strategy <name>] [--fixtures a,b] [--pressure none|all|overload,backlog,landfill-full]\n' +
        '                        [--seed n] [--ticks n] [--warmup n] [--max-years n] [--no-scaling] [--json] [--label name]',
    );
    process.exit(0);
  }
  const grownOnly = values.size !== undefined || values.strategy !== undefined;
  const fixturesOnly = values.fixtures !== undefined || values.pressure !== undefined;
  let grown: readonly Scenario[] = fixturesOnly && !grownOnly ? [] : GROWN;
  if (values.size !== undefined) {
    const size = Number(values.size);
    if (!isSimMapSize(size)) throw new Error(`--size must be one of ${SIM_MAP_SIZES.join(', ')}`);
    grown = [{ size, strategy: DEFAULT_STRATEGY[size] }];
  }
  if (values.strategy !== undefined) {
    const strategy = values.strategy;
    if (!isStrategyName(strategy)) throw new Error(`unknown strategy "${strategy}"`);
    grown = [...new Set(grown.map((s) => s.size))].map((size) => ({ size, strategy }));
  }
  const fixtureNames = grownOnly && !fixturesOnly ? [] : values.fixtures ? values.fixtures.split(',').filter(Boolean) : DEFAULT_FIXTURES;
  const pressureArg = values.pressure;
  const pressuresOf = (name: string): readonly Pressure[] => {
    if (pressureArg === undefined) return PRESSURED_FIXTURES.has(name) ? PRESSURES : [];
    if (pressureArg === 'none') return [];
    if (pressureArg === 'all') return PRESSURES;
    const list = pressureArg.split(',').filter(Boolean);
    for (const p of list) if (!(PRESSURES as readonly string[]).includes(p)) throw new Error(`unknown pressure "${p}"`);
    return list as Pressure[];
  };
  const fixtures: Scenario[] = fixtureNames.flatMap((fixture) => {
    const size = fixtureSize(fixture);
    return [{ size, strategy: null, fixture }, ...pressuresOf(fixture).map((pressure) => ({ size, strategy: null, fixture, pressure }))];
  });
  const label = values.label ?? `bench-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
  return {
    scenarios: [...grown, ...fixtures],
    seed: Number(values.seed),
    ticks: Number(values.ticks),
    warmup: Number(values.warmup),
    maxYears: values['max-years'] === undefined ? undefined : Number(values['max-years']),
    scaling: !values['no-scaling'],
    json: values.json,
    label,
  };
}

function main(): void {
  const opts = options();
  const log = (s: string): void => console.log(s);
  log(`node ${process.version}, ${process.platform}/${process.arch}`);
  const results = opts.scenarios.map((sc) => runScenario(sc, opts, log));
  const scaling = opts.scaling ? allocationScaling() : [];
  if (scaling.length > 0) printScaling(scaling, log);
  const table = checks(results);
  log('\nproto-2 PLAN §7 (simulation, Node)');
  for (const c of table) {
    const verdict = c.pass === null ? 'info' : c.pass ? 'PASS' : 'FAIL';
    log(`  ${verdict.padEnd(4)}  ${c.metric.padEnd(44)} ${c.budget.padEnd(30)} ${c.actual}`);
  }
  if (opts.json) {
    mkdirSync(OUT_DIR, { recursive: true });
    const file = join(OUT_DIR, `${opts.label}.json`);
    const report = { label: opts.label, takenAt: new Date().toISOString(), node: process.version, platform: `${process.platform}/${process.arch}`, results, scaling, checks: table };
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    log(`report: ${file}`);
  }
  if (table.some((c) => c.pass === false)) process.exitCode = 1;
}

main();
