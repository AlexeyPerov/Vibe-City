import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/config/balance.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf } from '../src/core/config/civic.ts';
import { HIGHWAY_NET } from '../src/core/rules/roads.ts';
import { createNewGame } from '../src/core/state.ts';
import { RoadType, SERVICE_KINDS } from '../src/core/types.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, isStrategyName, STRATEGY_NAMES } from './strategies/index.ts';
import { blockStreets, createLayout, findHighway, neighbours, PITCH, rectTiles } from './strategies/layout.ts';
import type { PlannerStrategy } from './strategies/planner.ts';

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

describe('autoplayer', () => {
  it('knows every strategy of the task; tax overrides are applied with commands', () => {
    for (const name of ['reasonable', 'high-tax', 'zero-tax', 'no-power', 'no-water', 'disconnected', 'overzone-c', 'industry-next-to-homes']) {
      expect(isStrategyName(name), name).toBe(true);
    }
    expect(isStrategyName('nope')).toBe(false);
    expect(STRATEGY_NAMES).toContain('stress');
    const player = new Autoplayer({ seed: 1, strategy: createStrategy('reasonable', { taxes: { R: 9, C: 3, I: 12 } }) });
    player.runMonths(1);
    expect(player.state.economy.taxRates).toEqual({ R: 9, C: 3, I: 12 });
    expect(player.session.commandLog.some(({ cmd }) => cmd.type === 'setTaxRate')).toBe(true);
  });

  it('plays the reasonable plan: a district and a power plant at once, water in year 2, a record per month', () => {
    // Proto-3 (P3-08): nothing is built without power, stage 2 needs water.
    const player = new Autoplayer({ seed: 2, strategy: createStrategy('reasonable') });
    player.runMonths(1);
    const strategy = player.strategy as PlannerStrategy;
    expect([...strategy.uses.values()].sort()).toEqual(['C', 'I', 'R', 'R', 'utility']);
    const kinds = (): string[] => player.state.buildings.map((b) => b.kind).filter((k) => k === DEFAULT_POWER_KIND || k === DEFAULT_WATER_KIND);
    expect(kinds()).toEqual([DEFAULT_POWER_KIND]);
    player.runMonths(11);
    expect(kinds()).toEqual([DEFAULT_POWER_KIND]);
    expect(player.state.stats.population).toBeGreaterThan(0);
    // From month 13 the pump, within the year.
    player.runMonths(12);
    expect(kinds()).toContain(DEFAULT_WATER_KIND);
    player.runMonths(12);
    expect(player.months).toHaveLength(36);
    const last = player.months.at(-1)!;
    expect(last).toMatchObject({ month: 36, date: '2002-12', population: player.state.stats.population, funds: player.state.economy.funds });
    expect(last.net).toBe(last.income - last.expenses);
    expect(player.endOfYear(2)).toBe(player.months[23]);
  });

  // Fifteen years of a city that the SC4 start lets grow larger than before (P3-00): more than vitest's 5 s under load.
  it('plays proto-2 with commands only: density, services, plazas, landfill, funding; records the systems (P2-12)', { timeout: 60_000 }, () => {
    // The planner cuts funding and borrows only when money runs short. With power from the first month and only
    // desirable lots counted as room (P3-08) the reasonable cities of seeds 1–12 grow to ~30 000 in 15 years and
    // never run short: no `setFunding` or `takeLoan` here until P3-15 retunes the balance and the planner.
    const player = new Autoplayer({ seed: 3, strategy: createStrategy('reasonable') });
    player.runYears(15);
    const used = new Set<string>(player.session.commandLog.map(({ cmd }) => (cmd.type === 'placeBuilding' ? cmd.kind : cmd.type)));
    for (const what of ['setZoneDensity', ...SERVICE_KINDS.map(defaultKindOf), 'plaza', 'zoneLandfill']) {
      expect(used.has(what), what).toBe(true);
    }
    // No service building before the city has 1 000 residents (PLAN §6).
    const first = player.months.find((m) => m.population >= 1000)!;
    expect(Object.values(first.facilities).reduce((a, b) => a + b, 0)).toBe(0);
    const last = player.months.at(-1)!;
    expect(last.cashflow).toBe(last.net + last.loanDraws - last.capital - last.principal);
    expect(last.debt).toBe(player.state.economy.loans.reduce((debt, loan) => debt + loan.outstanding, 0));
    expect(last.waste).not.toBeNull();
    expect(last.coverage.police).toBeGreaterThan(0);
    expect(last.education).toBeGreaterThan(0);
    // The demo strategy adds a waste plant; the low-density one never raises a block.
    const demo = new Autoplayer({ seed: 4, strategy: createStrategy('demo') });
    demo.runYears(11);
    const kinds = new Set(demo.state.buildings.map((b) => b.kind));
    // The SC4 waste-to-energy plant (25 000, 1 000 a month) is beyond this budget until P3-09/P3-15.
    expect(kinds.has('recycling_center')).toBe(true);
    const low = new Autoplayer({ seed: 4, strategy: createStrategy('low-density') });
    low.runYears(4);
    expect(low.session.commandLog.some(({ cmd }) => cmd.type === 'setZoneDensity')).toBe(false);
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

  it('spends no money it does not have', () => {
    const player = new Autoplayer({ seed: 1, strategy: createStrategy('zero-tax') });
    player.runYears(5); // broke in its 5th year (P3-03: the SC4 tax term grows a 0 % city a little slower)
    // Broke from some point on: nothing is built after the treasury hits zero.
    const broke = player.months.findIndex((m) => m.funds < 0);
    expect(broke).toBeGreaterThan(0);
    const before = player.session.commandLog.length;
    player.runYears(1);
    expect(player.session.commandLog.length).toBe(before);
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
      expect(out).toMatch(/^ year +taxes +opex +opNet +op% +cash +debt +cov P\/F\/E\/H %/m);
      expect(out).toMatch(/starter seed 7: P \d+/);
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
      expect(state.economy.taxRates).toEqual({ R: 8, C: 7, I: 6 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unknown strategies and bad options', () => {
    for (const args of [['--strategy', 'nope'], ['--size', '50'], ['--tax', '7,7'], ['--years', 'x']]) {
      expect(() => execFileSync(process.execPath, ['tools/sim-cli.ts', ...args], { stdio: 'pipe' }), args.join(' ')).toThrow();
    }
  });
});
