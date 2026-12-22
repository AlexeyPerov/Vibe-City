import { describe, expect, it } from 'vitest';
import { hashState } from './hash.ts';
import { nextU32 } from './rng.ts';
import { newLoan } from './sim/finance.ts';
import { createNewGame } from './state.ts';
import { addBuilding } from './world/buildings.ts';

describe('hashState', () => {
  it('is a 16-hex-digit string, equal for equal states', () => {
    const a = createNewGame({ seed: 3 });
    const b = createNewGame({ seed: 3 });
    expect(hashState(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(hashState(a)).toBe(hashState(b));
  });

  it('ignores createdAt and the derived building index', () => {
    const a = createNewGame({ seed: 3, createdAt: '2026-01-01T00:00:00Z' });
    const b = createNewGame({ seed: 3, createdAt: '2027-05-05T00:00:00Z' });
    b.buildingIndex.set(99, {} as never);
    expect(hashState(a)).toBe(hashState(b));
  });

  it('does not depend on property insertion order', () => {
    const a = createNewGame({ seed: 3 });
    const b = createNewGame({ seed: 3 });
    b.flags = {};
    a.flags = { x: true, y: false };
    b.flags = { y: false, x: true };
    expect(hashState(a)).toBe(hashState(b));
  });

  it('changes with any simulation-relevant field', () => {
    const base = hashState(createNewGame({ seed: 3 }));
    const mutations: ((s: ReturnType<typeof createNewGame>) => void)[] = [
      (s) => (s.tick = 1),
      (s) => void nextU32(s.rng),
      (s) => (s.world.zone[100] = 1),
      (s) => (s.world.desirability[5] = 40),
      (s) => (s.economy.funds -= 0.5),
      (s) => (s.economy.taxRates.IM = 80),
      (s) => (s.meta.name = 'Other'),
      (s) => (s.flags['first_building_R'] = true),
      (s) => (s.cooldowns['funds_low'] = 3),
      (s) => (s.economy.deficitStreak = 2),
      (s) => (s.stats.population = 1),
      (s) => (s.stats.buildingsByStage.C[2] = 1),
      // Proto-2 authoritative state the month close reads and writes (P2-06).
      (s) => void nextU32(s.incidents.rng),
      (s) => (s.options.localFires = false),
      (s) => (s.economy.funding.fire = 50),
      (s) => s.waste.street.push({ tile: 7, amount: 3 }),
      (s) => s.waste.landfill.push({ tile: 9, stored: 3, remainder: 1 }),
      (s) => (s.world.density[100] = 1),
      // Proto-3 storage (P3-00): loans, strikes, tax memory, ordinances, a building's own funding.
      (s) => s.economy.loans.push(newLoan(0, 10_000)),
      (s) => (s.economy.strikes.police = { untilTick: 90 }),
      (s) => (s.economy.taxPeak.R1 = { rate: 120, untilTick: 90 }),
      (s) => s.economy.ordinances.push('curfew'),
      (s) =>
        void addBuilding(s, {
          kind: 'coal_plant',
          x: 0,
          y: 0,
          w: 4,
          h: 4,
          stage: 1,
          variant: 1,
          state: 'active',
          readyAt: 0,
          bornAt: 0,
          troubleMonths: 0,
          funding: 80,
        }),
      (s) =>
        void addBuilding(s, {
          kind: 'C',
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          stage: 1,
          variant: 1,
          state: 'construction',
          readyAt: 20,
          bornAt: 0,
          troubleMonths: 0,
        }),
    ];
    const hashes = mutations.map((mutate) => {
      const state = createNewGame({ seed: 3 });
      mutate(state);
      return hashState(state);
    });
    for (const hash of hashes) expect(hash).not.toBe(base);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('refuses values it cannot hash canonically', () => {
    const state = createNewGame({ seed: 3 });
    (state.flags as Record<string, unknown>)['bad'] = new Set([1]);
    expect(() => hashState(state)).toThrow(/flags\.bad/);
  });
});
