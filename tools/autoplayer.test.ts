import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { perType } from '../src/core/types.ts';
import { zoneOfType } from '../src/core/sim/developers.ts';
import { BALANCE } from '../src/core/config/balance.ts';
import { kindsOf, producesFor } from '../src/core/config/civic.ts';
import { HIGHWAY_NET } from '../src/core/rules/roads.ts';
import { labelGrids } from '../src/core/sim/power-grid.ts';
import { createNewGame, type GameState } from '../src/core/state.ts';
import { RoadType, SERVICE_KINDS, type TileCoord } from '../src/core/types.ts';
import { isWaterTile } from '../src/core/world/terrain.ts';
import { createWorld } from '../src/core/world/world.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, isStrategyName, STRATEGY_NAMES } from './strategies/index.ts';
import { blockStreets, createLayout, findHighway, fitStreets, isRough, neighbours, PITCH, rectTiles } from './strategies/layout.ts';
import { PlannerStrategy, REASONABLE, type UtilityPlan } from './strategies/planner.ts';

describe('layout', () => {
  it('finds the highway and cuts both sides into blocks of lots that do not touch it or each other', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { world } = createNewGame({ seed, size: 64 });
      const layout = createLayout(world);
      const { axis, offset } = findHighway(world);
      expect(layout.highway).toEqual({ axis, offset });
      const seen = new Set<number>();
      for (const block of layout.blocks) {
        expect(block.rect.w).toBeLessThanOrEqual(PITCH - 1);
        expect(block.rect.h).toBeLessThanOrEqual(PITCH - 1);
        for (const t of rectTiles(block.rect)) {
          const i = t.y * world.width + t.x;
          expect(world.road[i], `seed ${seed} block ${block.id}`).toBe(RoadType.None);
          expect(seen.has(i)).toBe(false);
          seen.add(i);
        }
      }
      expect(layout.blocks.filter((b) => b.ring === 1).length).toBeGreaterThan(10);
    }
  });

  it('streets of a block give every lot road access; neighbours share a street', () => {
    const state = createNewGame({ seed: 3, size: 64 });
    const player = new Autoplayer({ seed: 3, strategy: createStrategy('reasonable') });
    const layout = createLayout(state.world);
    const block = layout.blocks.find((b) => b.ring === 2 && b.along === 0)!;
    for (const cmd of blockStreets(layout, block)) expect(player.session.dispatch(cmd).ok).toBe(true);
    const { world } = player.state;
    for (const t of rectTiles(block.rect)) expect(world.access[t.y * world.width + t.x]).toBe(1);
    expect(neighbours(layout, block).every((n) => n.side === block.side)).toBe(true);
    expect(neighbours(layout, block)).toHaveLength(4);
    expect(neighbours(layout, block, true).length).toBeGreaterThan(4);
  });
});

describe('layout on terrain (P5-01)', () => {
  /** A 24×5 strip of land at 30 m with water level 20, heights and water set per column of row 2. */
  function strip(columns: (number | 'water')[] = []): { world: ReturnType<typeof createWorld>; map: { waterLevel: number } } {
    const world = createWorld(24, 5);
    world.elevation.fill(30);
    columns.forEach((h, x) => {
      if (h !== undefined) for (let y = 0; y < 5; y++) world.elevation[y * 24 + x] = h === 'water' ? 10 : h;
    });
    return { world, map: { waterLevel: 20 } };
  }
  const row = (x0: number, x1: number): TileCoord[] => Array.from({ length: x1 - x0 + 1 }, (_, k) => ({ x: x0 + k, y: 2 }));
  const xs = (pieces: TileCoord[][]): number[][] => pieces.map((p) => p.map((t) => t.x));

  it('finds the highway over the river bridge; a flat map is not rough', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const state = createNewGame({ seed, size: 64, preset: 'river' });
      const h = findHighway(state.world);
      const line = Array.from({ length: 64 }, (_, k) => (h.axis === 'horizontal' ? h.offset * 64 + k : k * 64 + h.offset));
      expect(line.some((i) => isWaterTile(state, i)), `seed ${seed}`).toBe(true);
      expect(isRough(state)).toBe(true);
      expect(isRough(createNewGame({ seed, size: 64 }))).toBe(false);
    }
  });

  it('keeps a street whole on gentle land and leaves a gap at a cliff, so no road meets another over it', () => {
    expect(xs(fitStreets(strip(), [row(0, 9)]))).toEqual([row(0, 9).map((t) => t.x)]);
    const cliff = strip([30, 32, 34, 36, 38, 48, 48, 50, 52, 54]);
    expect(xs(fitStreets(cliff, [row(0, 9)]))).toEqual([[0, 1, 2, 3, 4], [6, 7, 8, 9]]);
  });

  it('bridges a short run of water between land on the line, carries a street that ends in water over to the land', () => {
    const river = strip([30, 30, 30, 'water', 'water', 'water', 30, 30]);
    expect(xs(fitStreets(river, [row(0, 7)]))).toEqual([[0, 1, 2, 3, 4, 5, 6, 7]]);
    expect(xs(fitStreets(river, [row(0, 4)]))).toEqual([[0, 1, 2, 3, 4, 5, 6]]);
    // Longer than a bridge may be: the land on both sides only.
    const lake = strip([30, ...Array<'water'>(17).fill('water'), 30, 30]);
    expect(xs(fitStreets(lake, [row(0, 19)]))).toEqual([[0], [18, 19]]);
  });
});

describe('autoplayer', () => {
  it('knows every strategy of the task; tax overrides are applied with commands', () => {
    for (const name of ['reasonable', 'high-tax', 'zero-tax', 'no-power', 'no-water', 'disconnected', 'overzone-c', 'industry-next-to-homes']) {
      expect(isStrategyName(name), name).toBe(true);
    }
    expect(isStrategyName('nope')).toBe(false);
    expect(STRATEGY_NAMES).toContain('stress');
    const player = new Autoplayer({ seed: 1, strategy: createStrategy('reasonable', { taxes: { R: 9, C: 3, I: 12 } }) });
    player.runMonths(1);
    // P5-03: the zone's rate (whole percent) sets each of its types, kept in tenths (the bridge until P5-06).
    expect(player.state.economy.taxRates).toEqual(perType((t) => ({ R: 90, C: 30, I: 120 })[zoneOfType(t)]));
    expect(player.session.commandLog.some(({ cmd }) => cmd.type === 'setTaxRate')).toBe(true);
  });

  it('plays the reasonable plan: a district and a power plant at once, water in year 2, a record per month', () => {
    // Proto-3 (P3-08): nothing is built without power, stage 2 needs water. P3-15: the kind that is cheapest per
    // unit the town draws — a wind turbine and a water tower while it is small.
    const player = new Autoplayer({ seed: 2, strategy: createStrategy('reasonable') });
    player.runMonths(1);
    const strategy = player.strategy as PlannerStrategy;
    // P4-08: a plant site (2×2 blocks) and its buffer are reserved at the start, built only when a fuel plant comes.
    const uses = [...strategy.uses.values()];
    expect(uses.filter((u) => u !== 'plant' && u !== 'buffer').sort()).toEqual(['C', 'I', 'R', 'R', 'utility']);
    expect(uses.filter((u) => u === 'plant')).toHaveLength(4);
    const kinds = (resource: 'power' | 'water'): string[] => player.state.buildings.map((b) => b.kind).filter((k) => producesFor(k) === resource);
    expect(kinds('power')).toEqual(['wind_turbine']);
    player.runMonths(11);
    expect(kinds('water')).toEqual([]);
    expect(player.state.stats.population).toBeGreaterThan(0);
    // From month 13 water, within the year.
    player.runMonths(12);
    expect(kinds('water')).toContain('water_tower');
    player.runMonths(12);
    expect(player.months).toHaveLength(36);
    const last = player.months.at(-1)!;
    expect(last).toMatchObject({ month: 36, date: '2002-12', population: player.state.stats.population, funds: player.state.economy.funds });
    expect(last.net).toBe(last.income - last.expenses);
    expect(player.endOfYear(2)).toBe(player.months[23]);
  });

  // Fifteen years of a city that the SC4 start lets grow larger than before (P3-00): more than vitest's 5 s under load.
  it('plays proto-3 with commands only: density, services, plazas, landfill, funding, ordinances; records the systems', { timeout: 60_000 }, () => {
    const player = new Autoplayer({ seed: 3, strategy: createStrategy('reasonable') });
    player.runYears(15);
    const used = new Set<string>(player.session.commandLog.map(({ cmd }) => (cmd.type === 'placeBuilding' ? cmd.kind : cmd.type)));
    // P4-01: power lines join its plants to the districts. P5-02: SC4 lot capacities (AP-47), P5-09 retunes — the city
    // draws about half proto-4's power and water per resident (`stageFigures.use`), so its cheapest kinds stay the small
    // ones (P3-15): wind turbines and water towers, no coal plant or pump in 15 years.
    for (const what of ['setZoneDensity', 'plaza', 'zoneLandfill', 'setBuildingFunding', 'enactOrdinance', 'wind_turbine', 'water_tower', 'buildPowerLine']) {
      expect(used.has(what), what).toBe(true);
    }
    // Every service by one of its kinds (P3-15: the most per § of upkeep where it is short).
    for (const s of SERVICE_KINDS) expect(kindsOf(s).some((k) => used.has(k)), s).toBe(true);
    // No service building before the city has 1 000 residents (PLAN §6).
    const first = player.months.find((m) => m.population >= 1000)!;
    expect(Object.values(first.facilities).reduce((a, b) => a + b, 0)).toBe(0);
    const last = player.months.at(-1)!;
    expect(last.cashflow).toBe(last.net + last.loanDraws - last.capital - last.principal);
    expect(last.debt).toBe(player.state.economy.loans.reduce((debt, loan) => debt + loan.outstanding, 0));
    expect(last.waste).not.toBeNull();
    expect(last.coverage.police).toBeGreaterThan(0);
    expect(last.education).toBeGreaterThan(0);
    expect(last.ordinances).toBe(player.state.economy.ordinances.length);
    expect(last.ordinances).toBeGreaterThan(0);
    // The demo strategy adds a recycling center; the low-density one never raises a block. P5-02: SC4 lot capacities
    // (AP-47), P5-09 retunes — the demo city's monthly net (≤ ~550) no longer carries the waste-to-energy plant's upkeep
    // (1 000), so it builds no waste-to-energy plant in 11 years.
    const demo = new Autoplayer({ seed: 4, strategy: createStrategy('demo') });
    demo.runYears(11);
    const kinds = new Set(demo.state.buildings.map((b) => b.kind));
    expect(kinds.has('recycling_center')).toBe(true);
    const low = new Autoplayer({ seed: 4, strategy: createStrategy('low-density') });
    low.runYears(4);
    expect(low.session.commandLog.some(({ cmd }) => cmd.type === 'setZoneDensity')).toBe(false);
  });

  it('plays the networks of proto-4 (P4-08): a fuel plant in its site joined by a line, a pipe under every second street, old plants replaced', { timeout: 60_000 }, () => {
    // P5-02: SC4 lot capacities (AP-47), P5-09 retunes — a city draws about half the power per resident it drew in
    // proto-4 (`stageFigures.use`), so the reasonable player's 10-year city stays on wind turbines. This one starts as
    // the reasonable player and from year 2 may build only fuel plants, as the reasonable one did at proto-4's draw.
    const power: UtilityPlan = { ...REASONABLE.power! };
    const player = new Autoplayer({ seed: 1, strategy: new PlannerStrategy({ ...REASONABLE, power }) });
    player.runMonths(12);
    power.kinds = ['coal_plant', 'gas_plant', 'oil_plant'];
    player.runMonths(9 * 12);
    const strategy = player.strategy as PlannerStrategy;
    const { state } = player;
    const { world } = state;
    // The coal plant stands in a plant block, away from homes, and reaches the zones only through power line tiles.
    const coal = state.buildings.find((b) => b.kind === 'coal_plant' && b.state === 'active')!;
    expect(coal).toBeDefined();
    const block = strategy.layout.blocks.find((b) => b.rect.x <= coal.x && coal.x < b.rect.x + b.rect.w + 1 && b.rect.y <= coal.y && coal.y < b.rect.y + b.rect.h + 1)!;
    expect(strategy.uses.get(block.id)).toBe('plant');
    const label = (lines: boolean): Int32Array | Uint16Array | Uint32Array | number[] =>
      labelGrids(lines ? world : { ...world, powerLine: new Uint8Array(world.powerLine.length) }).label;
    const zonesIn = (labels: ReturnType<typeof label>, g: number): number => labels.filter((l, i) => l === g && world.zone[i]! >= 1 && world.zone[i]! <= 3).length;
    const at = coal.y * world.width + coal.x;
    expect(zonesIn(label(false), label(false)[at]!)).toBe(0);
    expect(zonesIn(label(true), label(true)[at]!)).toBeGreaterThan(0);
    // Pipes: far fewer tiles than streets (one pipe waters the blocks on both sides of it), and every home watered.
    const record = player.months.at(-1)!;
    let roads = 0;
    for (const r of world.road) if (r === RoadType.Road) roads += 1;
    expect(record.networks.pipeTiles).toBeLessThan(roads / 2);
    expect(record.networks.dry).toBe(0);
    // An old plant (a test poke, as `debugSetWear` would do): a new one is built beside it, the old one bulldozed once
    // the new one works — power never fails for it.
    (player.session.state as GameState).buildings.find((b) => b.id === coal.id)!.wear = Math.round(0.95 * BALANCE.wear.scale);
    player.runMonths(12);
    expect(player.state.buildings.some((b) => b.id === coal.id)).toBe(false);
    expect(player.state.buildings.some((b) => b.kind === 'coal_plant' && b.state === 'active')).toBe(true);
    expect(player.months.slice(-12).every((m) => m.networks.unpowered === 0 && m.networks.explosions === 0)).toBe(true);
  });

  it('the isolated district never touches the highway network', () => {
    const player = new Autoplayer({ seed: 5, strategy: createStrategy('disconnected') });
    player.runMonths(6);
    const { world } = player.state;
    let roads = 0;
    for (let i = 0; i < world.road.length; i++) {
      if (world.road[i] !== RoadType.Road) continue;
      roads += 1;
      expect(world.roadNet[i]).not.toBe(HIGHWAY_NET);
    }
    expect(roads).toBeGreaterThan(20);
  });

  it('borrows when the funds run short: an SC4 loan of what it needs, in steps of 5 000 (P3-15)', { timeout: 30_000 }, () => {
    const player = new Autoplayer({ seed: 2, strategy: createStrategy('reasonable') });
    player.runMonths(36);
    expect(player.state.economy.loans).toHaveLength(0);
    // A city whose money is gone (a test poke: the strategy itself only dispatches).
    (player.session.state as GameState).economy.funds = 100;
    player.runMonths(1);
    const loans = player.session.commandLog.filter(({ cmd }) => cmd.type === 'takeLoan').map(({ cmd }) => (cmd.type === 'takeLoan' ? cmd.amount : 0));
    expect(loans.length).toBeGreaterThan(0);
    for (const amount of loans) expect(amount % BALANCE.loans.step).toBe(0);
    expect(player.months.at(-1)!.loanDraws).toBe(loans.reduce((a, b) => a + b, 0));
    expect(player.state.economy.funds).toBeGreaterThanOrEqual(0);
  });

  it('plays terrain (P5-01): river and hill cities grow with no command refused, streets bridge the river and never climb a cliff', { timeout: 60_000 }, () => {
    for (const preset of ['river', 'hills'] as const) {
      const player = new Autoplayer({ seed: 1, size: 64, preset, strategy: createStrategy('reasonable') });
      player.runYears(4);
      expect(player.state.stats.population, preset).toBeGreaterThan(2000);
      expect([...player.refused], preset).toEqual([]);
      expect([...player.skipped].filter(([k]) => k.startsWith('buildRoad')), preset).toEqual([]);
      const { world } = player.state;
      let bridges = 0;
      for (let i = 0; i < world.road.length; i++) {
        if (world.road[i] !== RoadType.Road) continue;
        expect(world.roadNet[i], `${preset}: road ${i} joined`).toBe(HIGHWAY_NET);
        if (isWaterTile(player.state, i)) bridges += 1;
        else if (i % world.width < world.width - 1 && world.road[i + 1] === RoadType.Road && !isWaterTile(player.state, i + 1)) {
          expect(Math.abs((world.elevation[i] ?? 0) - (world.elevation[i + 1] ?? 0))).toBeLessThanOrEqual(BALANCE.terrain.slope.road);
        }
      }
      if (preset === 'river') expect(bridges).toBeGreaterThan(0);
    }
  });

  it('spends no money it does not have', () => {
    const player = new Autoplayer({ seed: 1, strategy: createStrategy('zero-tax') });
    // Broke in its 6th year (P3-03: the SC4 tax term grows a 0 % city a little slower; P4-08: pipes under every second
    // street and a plant site cost less, so the money lasts a few months longer).
    player.runYears(6);
    // Broke from some point on: nothing is built after the treasury hits zero, and no loan comes (no taxes to repay
    // it from); funding changes cost nothing.
    const broke = player.months.findIndex((m) => m.funds < 0);
    expect(broke).toBeGreaterThan(0);
    const paid = (): number => player.session.commandLog.filter(({ cmd }) => cmd.type !== 'setBuildingFunding' && cmd.type !== 'setFunding').length;
    const before = paid();
    player.runYears(1);
    expect(paid()).toBe(before);
  });
});

describe('sim-cli', () => {
  it('plays, prints a table by year, writes the CSV and a save file the game loads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-cli-'));
    try {
      const csv = join(dir, 'run.csv');
      const save = join(dir, 'city.json');
      const out = execFileSync(
        process.execPath,
        ['tools/sim-cli.ts', '--strategy', 'starter', '--seed', '7', '--size', '32', '--years', '1', '--months', '2', '--tax', '8,7,6', '--csv', csv, '--save', save, '--name', 'CLI Town'],
        { encoding: 'utf8' },
      );
      expect(out).toMatch(/^ year +date +P/m);
      expect(out).toMatch(/^ year +taxes +opex +opNet +op% +cash +debt +loans +ord +strk +cov P\/F\/E\/H %/m);
      expect(out).toMatch(/starter seed 7: P \d+/);
      const hills = execFileSync(process.execPath, ['tools/sim-cli.ts', '--strategy', 'starter', '--preset', 'hills', '--size', '32', '--years', '0', '--months', '1'], { encoding: 'utf8' });
      expect(hills).toMatch(/32×32 hills, 0 years 1 months/);
      expect(hills).toMatch(/starter hills seed 1: P \d+/);
      const rows = readFileSync(csv, 'utf8').trim().split('\n');
      expect(rows[0]).toMatch(/^month,date,P,Jc,Ji,demandR,demandC,demandI,funds,income,expenses,net,R1,/);
      for (const column of ['cashflow', 'debt', 'exp_police', 'funding_waste', 'cov_health', 'education', 'crime', 'waste_generated', 'waste_street', 'fires']) {
        expect(rows[0]!.split(','), column).toContain(column);
      }
      expect(rows[1]!.split(',')).toHaveLength(rows[0]!.split(',').length);
      expect(rows).toHaveLength(1 + 14);
      const state = deserialize(parseSaveText(readFileSync(save, 'utf8')));
      expect(state.meta.name).toBe('CLI Town');
      expect(state.world.width).toBe(32);
      expect(state.tick).toBe(14 * BALANCE.time.daysPerMonth);
      expect(state.economy.taxRates).toEqual(perType((t) => ({ R: 80, C: 70, I: 60 })[zoneOfType(t)]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unknown strategies and bad options', () => {
    for (const args of [['--strategy', 'nope'], ['--size', '50'], ['--tax', '7,7'], ['--years', 'x'], ['--preset', 'mars']]) {
      expect(() => execFileSync(process.execPath, ['tools/sim-cli.ts', ...args], { stdio: 'pipe' }), args.join(' ')).toThrow();
    }
  });
});
