// Save fixtures keep their hashes (fixtures/saves/README.md), and the quick recipes still grow the
// same cities: optimisations of the simulation must not change what it computes (T19). A balance
// change legitimately breaks this — rerun the recipes from the README and update the hashes.
// The fixtures are v1 files. Proto-2 state (P2-00) is filled with neutral values on load and is not
// part of these hashes: they are of the v1 projection, equal to what the T20 code computed.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/config/balance.ts';
import { EXPENSE_LINES } from '../src/core/config/civic.ts';
import { hashState } from '../src/core/hash.ts';
import { proto2StateIssue } from '../src/core/state-check.ts';
import { defaultFunding } from '../src/core/state.ts';
import { v1Projection } from '../src/core/v1-projection.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, type StrategyName } from './strategies/index.ts';

/**
 * Hashes of the v1 projection (`v1Projection`) of each loaded fixture. The autoplayer cities were
 * regrown when P2-01 limited growth by density (the strategies zone `high`) and again when P2-06 wired
 * services, waste and fires into the month (the planner zones landfill and builds services);
 * e2e-town-32 is still the v1 file of the first prototype.
 */
const HASHES: Record<string, string> = {
  'demo-64': '8a463370c423f0ed',
  'stress-64': '88e5ea580e96f123',
  'stress-128': '70cf4dfad2ea33cb',
  'e2e-start': '92add168c08a0936',
  'e2e-town-32': '75d24eb8f8d3727e',
};

/** The README recipes that take well under a second (stress-128 takes ~2 s and is left to the CLI). */
const RECIPES: { fixture: string; strategy: StrategyName; seed: number; size: 32 | 64; months: number; name: string }[] = [
  { fixture: 'demo-64', strategy: 'reasonable', seed: 4, size: 64, months: 9 * 12, name: 'Demo City' },
  { fixture: 'stress-64', strategy: 'stress', seed: 4, size: 64, months: 12 * 12, name: 'Stress Town' },
  { fixture: 'e2e-start', strategy: 'starter', seed: 2026, size: 32, months: 8, name: 'Starter Town' },
];

const read = (path: string) => readFileSync(new URL(`../fixtures/saves/${path}`, import.meta.url), 'utf8');
const load = (name: string) => deserialize(parseSaveText(read(`${name}.json`)));
const v1Hash = (state: ReturnType<typeof load>) => hashState(v1Projection(state));

describe('save fixtures', () => {
  for (const [name, hash] of Object.entries(HASHES)) {
    it(`${name} loads with v1 hash ${hash}`, () => {
      expect(v1Hash(load(name))).toBe(hash);
    });
  }

  for (const r of RECIPES) {
    it(`the ${r.fixture} recipe grows the same city`, () => {
      const player = new Autoplayer({ seed: r.seed, size: r.size, strategy: createStrategy(r.strategy), name: r.name });
      player.runMonths(r.months);
      expect(v1Hash(player.state)).toBe(HASHES[r.fixture]);
    });
  }
});

/**
 * The immutable v1 cities (fixtures/saves/legacy/README.md): byte copies of demo-64 and e2e-town-32
 * taken at commit 3f1d656, before proto-2 changed the writer. Never re-saved: P2-07 migrates them.
 */
const GOLDEN: { file: string; sha256: string; hash: string; tick: number; buildings: number; funds: number }[] = [
  { file: 'golden-v1.json', sha256: '6de37498a73360cd96157e0c45aad6b6082623ce050d95b6d4733761b19147fa', hash: '7c3ff984b4fbfa60', tick: 3240, buildings: 777, funds: 226407 },
  { file: 'golden-v1-midmonth.json', sha256: 'a9a06fe22d6216c578942f77909e2b24733ba1fa37208e0f92c91e7d74ffcf5f', hash: '75d24eb8f8d3727e', tick: 400, buildings: 120, funds: 8512 },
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
