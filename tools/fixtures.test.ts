// Save fixtures keep their hashes (fixtures/saves/README.md), and the quick recipes still grow the
// same cities: optimisations of the simulation must not change what it computes (T19). A balance
// change legitimately breaks this — rerun the recipes from the README and update the hashes.
// Since P4-00 every fixture is a v4 file (the only version the game reads, DECISIONS proto-3 P3-D02, proto-4 P4-D03):
// the autoplayer cities by their recipes, e2e-town-32 by its commands; the golden v1 saves are gone.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/config/balance.ts';
import type { LocalFireReport } from '../src/core/contracts.ts';
import { EXPENSE_LINES, kindsOf, kindsOfRole } from '../src/core/config/civic.ts';
import { hashState } from '../src/core/hash.ts';
import { fireHazard } from '../src/core/sim/fires.ts';
import { stateIssue } from '../src/core/state-check.ts';
import { defaultFunding } from '../src/core/state.ts';
import { DensityCode, isRciZone } from '../src/core/types.ts';
import { GameSession } from '../src/game/session.ts';
import { deserialize, parseSaveText } from '../src/persistence/format.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy, type StrategyName } from './strategies/index.ts';

/**
 * Each fixture: `hashState` of the loaded city (what `__city.hash()` and the console run print). The
 * autoplayer cities were regrown under the proto-3 catalog by P3-00 (SC4 prices and the 100 000 start,
 * the proto-2 rules through the bridge, DECISIONS P3-D09), again by P3-01 (SC4 zoning, road and landfill
 * prices, P3-D13) and by every later task that changed what they grow (P3-05: police as a field, crime
 * from homes, P3-D17; P3-06: fire as a field, fires by flammability and hotspots, every building drawing
 * from the incident stream each month, P3-D18; P3-07: schools and clinics with SC4 places within a radius
 * of their centre, working without a road, power and water, P3-D19; P3-08: SC4 growth, P3-D20; P3-09: SC4 waste —
 * landfills of 300 a tile in 2×2 blocks with a NIMBY of 32 tiles, P3-D21); P3-11 re-saved them with the same cities
 * (the hotspot notification's cooldown slot is new state); P3-15 regrew them with the proto-3 player (every kind,
 * building funding, loans, ordinances) and the tuned income (AP-01), `e2e-fire` with a fire hotspot. P4-00 re-saved
 * them in the v4 format (power line and pipe layers, wear, the power and water departments, utility strikes) by the
 * same recipes: the proto-3 rules, the same cities, new hashes (the new zero fields are hashed). P4-01 (power by lines,
 * buildings and zones, never along roads; the planner lays lines) regrew them: other cities, `e2e-fire` from a new
 * search (seed 2033, 15 months), `e2e-town-32` with a power line from its plant to the town. P4-02 (water only
 * through pipes; the planner lays them) regrew them again, `e2e-town-32` with pipes in its recipe. P4-03 (wear of
 * plants and water buildings: their output falls and upkeep grows with age) regrew them by the same recipes, and so
 * did P4-04 (water pollution: homes' health, pumps over dirty water stop).
 */
const FIXTURES: Record<string, { hash: string }> = {
  'demo-64': { hash: '043631b7de843db7' },
  'stress-64': { hash: 'b0269f0ce70fd0dc' },
  'stress-128': { hash: '1dc8df4919e49541' },
  'e2e-start': { hash: '24c90a0b8d0c7300' },
  'e2e-fire': { hash: '42fd3be0e8821f38' },
  'e2e-town-32': { hash: '20bdf91354ddc818' },
};

/** The README recipes that take a second or two (stress-128 takes ~5 s and is left to the CLI). */
const RECIPES: { fixture: string; strategy: StrategyName; seed: number; size: 32 | 64; months: number; name: string }[] = [
  { fixture: 'demo-64', strategy: 'demo', seed: 4, size: 64, months: 11 * 12, name: 'Demo City' },
  { fixture: 'stress-64', strategy: 'stress', seed: 4, size: 64, months: 12 * 12, name: 'Stress Town' },
  { fixture: 'e2e-start', strategy: 'starter', seed: 2026, size: 32, months: 8, name: 'Starter Town' },
  { fixture: 'e2e-fire', strategy: 'starter', seed: 2033, size: 32, months: 15, name: 'Fire Town' },
];

const read = (path: string) => readFileSync(new URL(`../fixtures/saves/${path}`, import.meta.url), 'utf8');
const load = (name: string) => deserialize(parseSaveText(read(`${name}.json`)));

describe('save fixtures', () => {
  for (const [name, f] of Object.entries(FIXTURES)) {
    it(`${name} is a v4 file and loads with hash ${f.hash}`, () => {
      const data = parseSaveText(read(`${name}.json`)) as { version: number; state: { version: number } };
      expect([data.version, data.state.version]).toEqual([4, 4]);
      const state = deserialize(data);
      expect(hashState(state)).toBe(f.hash);
      expect(stateIssue(state)).toBeNull();
    });
  }

  for (const r of RECIPES) {
    // stress-64 grows ~2 800 buildings in twelve years: a few seconds, more under a parallel run.
    it(`the ${r.fixture} recipe grows the same city`, { timeout: 60_000 }, () => {
      const player = new Autoplayer({ seed: r.seed, size: r.size, strategy: createStrategy(r.strategy), name: r.name });
      player.runMonths(r.months);
      // The full state, but for `meta.createdAt` (the hash leaves it out), is the same as the saved file.
      expect(hashState(player.state)).toBe(FIXTURES[r.fixture]!.hash);
    });
  }
});

describe('what the fixtures show (P2-12, P2-14, P3-00, P3-15)', () => {
  it('demo-64: densities, parks, the four services, budget history and waste, a loan, ordinances, both waste plants', () => {
    const state = load('demo-64');
    const kinds = new Set<string>(state.buildings.map((b) => b.kind));
    const densities = new Set<number>();
    for (let i = 0; i < state.world.zone.length; i++) if (isRciZone(state.world.zone[i] ?? 0)) densities.add(state.world.density[i] ?? 0);
    expect([...densities].sort()).toEqual([DensityCode.medium, DensityCode.high]);
    for (const kind of [
      'plaza', 'police_station', 'police_post', 'fire_station', 'primary_school', 'clinic', 'recycling_center', 'waste_to_energy',
      'wind_turbine', 'coal_plant', 'water_tower', 'water_pump',
    ]) {
      expect(kinds.has(kind), kind).toBe(true);
    }
    expect(state.economy.history.length).toBe(BALANCE.finance.historyMonths);
    expect(state.waste.landfill.reduce((a, c) => a + c.stored, 0)).toBeGreaterThan(5000);
    // Proto-3 (P3-15): ordinances in force, schools or clinics funded below 100 % to their users. Since P4-01 the demo
    // player no longer borrows in its eleven years (no loan outstanding; the budget e2e take their own).
    expect(state.economy.ordinances.length).toBeGreaterThanOrEqual(5);
    expect(state.buildings.some((b) => (kindsOf('education').includes(b.kind as never) || kindsOf('health').includes(b.kind as never)) && b.funding < 100)).toBe(true);
  });

  it('e2e-fire: fires on, no fire station, a fire hotspot, and the month after it loads a local fire burns out house 153 at (25, 24) (P2-14, P3-06, P4-01)', () => {
    // The fire e2e (tests/e2e/systems.spec.ts) steps one month and looks for this fire in the log and the
    // inspector: a regrown fixture that burns another building, or none, fails here first.
    const state = load('e2e-fire');
    expect(state.options.localFires).toBe(true);
    expect(state.tick % 30).toBe(0); // on a month boundary: one `step(30)` closes the next month
    // Fires break out at any size since P3-06 (no population ramp); the town has no fire station.
    expect(state.buildings.some((b) => kindsOf('fire').includes(b.kind as never))).toBe(false);
    expect(fireHazard(state).hotspots.length).toBeGreaterThan(0);
    const house = state.buildingIndex.get(153)!;
    expect(house).toMatchObject({ kind: 'R', x: 25, y: 24, w: 1, state: 'active' });
    const session = new GameSession(state, { speed: 0 });
    const fires: LocalFireReport[] = [];
    session.onEvents((events) => {
      for (const e of events) if (e.kind === 'localFire') fires.push(e.fire);
    });
    session.step(30);
    // Beyond every station's radius: strength 0, nothing to put it out.
    expect(fires).toEqual([expect.objectContaining({ buildingId: 153, tile: 24 * 32 + 25, outcome: 'damaged', strength: 0, extinguishChance: 0 })]);
    expect(session.state.buildingIndex.get(153)).toMatchObject({ state: 'abandoned', abandonCause: 'fire' });
  });

  it('the stress cities carry many services, landfills and a recycling center', () => {
    // stress-128: since P3-05 its player reaches its police target with fewer stations (a field, not 2 500
    // places each) and spends on the dearer schools and clinics sooner: a smaller city; since P4-01 (power lines)
    // 49 service buildings, since P4-03 (wear) 43, since P4-04 (water pollution) more again.
    for (const [name, services, landfillCells] of [['stress-64', 15, 20], ['stress-128', 40, 60]] as const) {
      const state = load(name);
      const count = (kinds: readonly string[]): number => state.buildings.filter((b) => kinds.includes(b.kind)).length;
      const services4 = [...kindsOf('police'), ...kindsOf('fire'), ...kindsOf('education'), ...kindsOf('health')];
      expect(count(services4), name).toBeGreaterThanOrEqual(services);
      expect(count(['recycling_center']), name).toBe(1);
      expect(count(kindsOfRole('waste')), name).toBeGreaterThanOrEqual(1);
      expect(state.waste.landfill.length, name).toBeGreaterThanOrEqual(landfillCells);
    }
  });

  it('e2e-town-32 is the small commands-built town of saves.spec.ts: name, size, date, residents', () => {
    const state = load('e2e-town-32');
    expect(state.meta.name).toBe('Fixture Falls');
    expect([state.world.width, state.tick]).toEqual([32, 400]);
    expect(state.stats.population).toBeGreaterThan(300);
  });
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
      expect(report.population).toBe(report.populationEnd);
      expect(report.populationForTaxes).toBeGreaterThanOrEqual(report.populationEnd);
    }
    expect(state.economy.history.some((r) => r.expenses.waste > 0)).toBe(true);
    expect(stateIssue(state)).toBeNull();
    expect(hashState(state)).toMatch(/^[0-9a-f]{16}$/);
  });
});
