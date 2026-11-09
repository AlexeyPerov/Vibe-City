// Save fixtures keep their hashes (fixtures/saves/README.md), and the quick recipes still grow the
// same cities: optimisations of the simulation must not change what it computes (T19). A balance
// change legitimately breaks this — rerun the recipes from the README and update the hashes.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hashState } from '../src/core/hash.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, type StrategyName } from './strategies/index.ts';

const HASHES: Record<string, string> = {
  'demo-64': '7c3ff984b4fbfa60',
  'stress-64': 'bb16a3720d62d80e',
  'stress-128': 'ceaa10b2c5971997',
  'e2e-start': '1dbd808c184458d6',
  'e2e-town-32': '75d24eb8f8d3727e',
};

/** The README recipes that take well under a second (stress-128 takes ~2 s and is left to the CLI). */
const RECIPES: { fixture: string; strategy: StrategyName; seed: number; size: 32 | 64; months: number; name: string }[] = [
  { fixture: 'demo-64', strategy: 'reasonable', seed: 4, size: 64, months: 9 * 12, name: 'Demo City' },
  { fixture: 'stress-64', strategy: 'stress', seed: 4, size: 64, months: 12 * 12, name: 'Stress Town' },
  { fixture: 'e2e-start', strategy: 'starter', seed: 2026, size: 32, months: 8, name: 'Starter Town' },
];

const load = (name: string) => deserialize(parseSaveText(readFileSync(new URL(`../fixtures/saves/${name}.json`, import.meta.url), 'utf8')));

describe('save fixtures', () => {
  for (const [name, hash] of Object.entries(HASHES)) {
    it(`${name} loads with hash ${hash}`, () => {
      expect(hashState(load(name))).toBe(hash);
    });
  }

  for (const r of RECIPES) {
    it(`the ${r.fixture} recipe grows the same city`, () => {
      const player = new Autoplayer({ seed: r.seed, size: r.size, strategy: createStrategy(r.strategy), name: r.name });
      player.runMonths(r.months);
      expect(hashState(player.state)).toBe(HASHES[r.fixture]);
    });
  }
});
