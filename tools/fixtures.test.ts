// Save fixtures keep their hashes (fixtures/saves/README.md), and the quick recipes still grow the
// same cities: optimisations of the simulation must not change what it computes (T19). A balance
// change legitimately breaks this — rerun the recipes from the README and update the hashes.
// Since P2-07 the autoplayer cities are v2 files: their full state hash is pinned, and the v1
// projection hash with it (the buildings, money and RNG the first prototype would see). e2e-town-32
// and the golden files stay first-prototype v1 files that load through the v1 → v2 migration.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/config/balance.ts';
import type { LocalFireReport } from '../src/core/contracts.ts';
import { EXPENSE_LINES } from '../src/core/config/civic.ts';
import { hashState } from '../src/core/hash.ts';
import { proto2StateIssue } from '../src/core/state-check.ts';
import { defaultFunding } from '../src/core/state.ts';
import { DensityCode, isRciZone } from '../src/core/types.ts';
import { v1Projection } from '../src/core/v1-projection.ts';
import { GameSession } from '../src/game/session.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, type StrategyName } from './strategies/index.ts';

/**
 * Each fixture: the save version of the file, `hashState` of the loaded city (what `__city.hash()` and
 * the console run print) and of its v1 projection (`v1Projection`). The autoplayer cities were regrown
 * when P2-01 limited growth by density (the strategies zone `high`), when P2-06 wired services, waste
 * and fires into the month, by P2-12 (balance, the proto-2 planner, the `demo` strategy with all
 * five systems), after the playtest (P2-D41: the landfill floor only for tiles that take no waste) and
 * when local fires began to follow the population ramp (P2-D56); P2-07 re-saved them as v2. e2e-town-32 is still the v1 file of the first prototype:
 * migrated on load, with the 24-month adaptation.
 */
const FIXTURES: Record<string, { version: 1 | 2; hash: string; v1: string; adaptation: boolean }> = {
  'demo-64': { version: 2, hash: '4cc281c2921788b0', v1: '704213e70eeeb5be', adaptation: false },
  'stress-64': { version: 2, hash: '6d0fd1d6dc5bb2aa', v1: 'c40b93687e29a78d', adaptation: false },
  'stress-128': { version: 2, hash: '271feb8745309e45', v1: 'a7166fb0f6de9875', adaptation: false },
  'e2e-start': { version: 2, hash: '0e558ded9994f557', v1: 'b812dcbc4860673f', adaptation: false },
  'e2e-fire': { version: 2, hash: 'ca7c18bc1ea40a0a', v1: '8ed40f9ce17d63fd', adaptation: false },
  'e2e-town-32': { version: 1, hash: '3884ef2266a1d866', v1: '75d24eb8f8d3727e', adaptation: true },
};

/** The README recipes that take a second or two (stress-128 takes ~4 s and is left to the CLI). */
const RECIPES: { fixture: string; strategy: StrategyName; seed: number; size: 32 | 64; months: number; name: string }[] = [
  { fixture: 'demo-64', strategy: 'demo', seed: 4, size: 64, months: 11 * 12, name: 'Demo City' },
  { fixture: 'stress-64', strategy: 'stress', seed: 4, size: 64, months: 12 * 12, name: 'Stress Town' },
  { fixture: 'e2e-start', strategy: 'starter', seed: 2026, size: 32, months: 8, name: 'Starter Town' },
  { fixture: 'e2e-fire', strategy: 'starter', seed: 2030, size: 32, months: 32, name: 'Fire Town' },
];

const read = (path: string) => readFileSync(new URL(`../fixtures/saves/${path}`, import.meta.url), 'utf8');
const load = (name: string) => deserialize(parseSaveText(read(`${name}.json`)));
const v1Hash = (state: ReturnType<typeof load>) => hashState(v1Projection(state));

describe('save fixtures', () => {
  for (const [name, f] of Object.entries(FIXTURES)) {
    it(`${name} is a v${f.version} file and loads with hash ${f.hash} (v1 projection ${f.v1})`, () => {
      const data = parseSaveText(read(`${name}.json`)) as { version: number; state: { version: number } };
      expect([data.version, data.state.version]).toEqual([f.version, f.version]);
      const state = deserialize(data);
      expect(hashState(state)).toBe(f.hash);
      expect(v1Hash(state)).toBe(f.v1);
      expect(state.adaptation !== null).toBe(f.adaptation);
      expect(proto2StateIssue(state)).toBeNull();
    });
  }

  for (const r of RECIPES) {
    it(`the ${r.fixture} recipe grows the same city`, () => {
      const player = new Autoplayer({ seed: r.seed, size: r.size, strategy: createStrategy(r.strategy), name: r.name });
      player.runMonths(r.months);
      expect(v1Hash(player.state)).toBe(FIXTURES[r.fixture]!.v1);
      // The full state too, but for `meta.createdAt` (the hash leaves it out) the same as the saved file.
      expect(hashState(player.state)).toBe(FIXTURES[r.fixture]!.hash);
    });
  }
});

describe('what the v2 fixtures show (P2-12, P2-14)', () => {
  it('demo-64 has all five proto-2 systems: densities, parks, services, budget and waste', () => {
    const state = load('demo-64');
    const kinds = new Set(state.buildings.map((b) => b.kind));
    const densities = new Set<number>();
    for (let i = 0; i < state.world.zone.length; i++) if (isRciZone(state.world.zone[i] ?? 0)) densities.add(state.world.density[i] ?? 0);
    expect([...densities].sort()).toEqual([DensityCode.medium, DensityCode.high]);
    for (const kind of ['plaza', 'police_station', 'fire_station', 'school', 'hospital', 'recycling_center', 'incinerator'] as const) {
      expect(kinds.has(kind), kind).toBe(true);
    }
    expect(state.economy.loan?.outstanding).toBeGreaterThan(0);
    expect(state.economy.history.length).toBe(BALANCE.finance.historyMonths);
    expect(state.waste.landfill.reduce((a, c) => a + c.stored, 0)).toBeGreaterThan(5000);
  });

  it('e2e-fire: fires on, past the start of the ramp, and the month after it loads a local fire burns out house 69 at (12, 30) (P2-14, P2-D56)', () => {
    // The fire e2e (tests/e2e/systems.spec.ts) steps one month and looks for this fire in the log and the
    // inspector: a regrown fixture that burns another building, or none, fails here first.
    const state = load('e2e-fire');
    expect(state.options.localFires).toBe(true);
    expect(state.tick % 30).toBe(0); // on a month boundary: one `step(30)` closes the next month
    // Fires follow the population ramp: the town has more than 1 000 residents and no fire station.
    expect(state.stats.population).toBeGreaterThan(BALANCE.social.effects.penaltyRamp.from);
    expect(state.buildings.some((b) => b.kind === 'fire_station')).toBe(false);
    const house = state.buildingIndex.get(69)!;
    expect(house).toMatchObject({ kind: 'R', x: 12, y: 30, w: 1, state: 'active' });
    const session = new GameSession(state, { speed: 0 });
    const fires: LocalFireReport[] = [];
    session.onEvents((events) => {
      for (const e of events) if (e.kind === 'localFire') fires.push(e.fire);
    });
    session.step(30);
    expect(fires).toEqual([expect.objectContaining({ buildingId: 69, tile: 30 * 32 + 12, outcome: 'damaged' })]);
    expect(session.state.buildingIndex.get(69)).toMatchObject({ state: 'abandoned', abandonCause: 'fire' });
  });

  it('the stress cities carry many services, landfills and waste plants', () => {
    for (const [name, services, landfillCells] of [['stress-64', 15, 20], ['stress-128', 60, 100]] as const) {
      const state = load(name);
      const count = (k: string): number => state.buildings.filter((b) => b.kind === k).length;
      expect(count('police_station') + count('fire_station') + count('school') + count('hospital'), name).toBeGreaterThanOrEqual(services);
      expect(count('recycling_center') + count('incinerator'), name).toBe(2);
      expect(state.waste.landfill.length, name).toBeGreaterThanOrEqual(landfillCells);
    }
  });
});

/**
 * The immutable v1 cities (fixtures/saves/legacy/README.md): byte copies of demo-64 and e2e-town-32
 * taken at commit 3f1d656, before proto-2 changed the writer. Never re-saved: they load through the
 * v1 → v2 migration (P2-07) and get the 24-month adaptation from the start of their month.
 */
const GOLDEN: { file: string; sha256: string; hash: string; tick: number; buildings: number; funds: number; adaptation: [number, number] }[] = [
  { file: 'golden-v1.json', sha256: '6de37498a73360cd96157e0c45aad6b6082623ce050d95b6d4733761b19147fa', hash: '7c3ff984b4fbfa60', tick: 3240, buildings: 777, funds: 226407, adaptation: [3240, 3960] },
  { file: 'golden-v1-midmonth.json', sha256: 'a9a06fe22d6216c578942f77909e2b24733ba1fa37208e0f92c91e7d74ffcf5f', hash: '75d24eb8f8d3727e', tick: 400, buildings: 120, funds: 8512, adaptation: [390, 1110] },
];

describe('golden v1 saves', () => {
  for (const g of GOLDEN) {
    it(`${g.file} is the untouched v1 file and loads as the same city`, () => {
      const text = read(`legacy/${g.file}`);
      expect(createHash('sha256').update(text).digest('hex')).toBe(g.sha256);
      const data = JSON.parse(text) as { version: number; state: { version: number; world: { layers: object } } };
      expect(data.version).toBe(1);
      expect(data.state.version).toBe(1);
      expect(Object.keys(data.state.world.layers)).not.toContain('density');
      const state = deserialize(data);
      expect(v1Hash(state)).toBe(g.hash);
      expect([state.tick, state.buildings.length, state.economy.funds]).toEqual([g.tick, g.buildings, g.funds]);
      expect(state.version).toBe(2);
      expect(state.adaptation).toEqual({ startTick: g.adaptation[0], endTick: g.adaptation[1] });
    });
  }
});

describe('proto-2 in a growing city (P2-06)', () => {
  it('two years: waste is made and collected, indicators move, the records stay consistent', () => {
    const player = new Autoplayer({ seed: 5, size: 32, strategy: createStrategy('reasonable') });
    player.runMonths(24);
    const { state } = player;
    expect(state.buildings.length).toBeGreaterThan(20);
    expect(state.economy.funding).toEqual(defaultFunding());
    // The planner zoned landfill rows; collected waste lies there, little stays on the street.
    expect(state.waste.landfill.length).toBeGreaterThan(0);
    const homes = state.buildings.filter((b) => b.kind === 'R' && b.state === 'active');
    expect(homes.some((b) => b.education !== BALANCE.social.neutral.education)).toBe(true);
    for (const b of state.buildings) expect(b.waste).toBeLessThanOrEqual(BALANCE.waste.street.freePerBuilding);
    for (const report of state.economy.history) {
      expect(Object.keys(report.expenses).sort()).toEqual([...EXPENSE_LINES].sort());
      expect(report.legacy).toBe(false);
      expect(report.population).toBe(report.populationEnd);
      expect(report.populationForTaxes).toBeGreaterThanOrEqual(report.populationEnd);
    }
    expect(state.economy.history.some((r) => r.expenses.waste > 0)).toBe(true);
    expect(proto2StateIssue(state)).toBeNull();
    expect(hashState(state)).toMatch(/^[0-9a-f]{16}$/);
  });
});
