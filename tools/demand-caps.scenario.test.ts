// The demand caps in a played city (proto-5 P5-04, PLAN §6 «Потолки работают»): without parks the medium-wealth homes
// stop at their cap of 2 000 residents (relieved only by 20 a clinic) with demand ≈ 0 there, while low-wealth homes go
// on growing; the reasonable player's plazas lift the cap and its R$$ grows past 2 000. The share of seeds the target
// asks of the reasonable player (4 of 5 by year 15) is P5-09's; here seed 1.

import { describe, expect, it } from 'vitest';
import { demandCaps } from '../src/core/sim/demand-caps.ts';
import { Autoplayer } from './autoplayer.ts';
import { createStrategy } from './strategies/index.ts';

const SLOW = { timeout: 120_000 };
const YEARS = 12;

function play(strategy: 'no-parks' | 'reasonable', seed: number): Autoplayer {
  const player = new Autoplayer({ seed, strategy: createStrategy(strategy) });
  player.runMonths(YEARS * 12);
  return player;
}

describe('demand caps in a played city (P5-04)', () => {
  it('without parks R$$ stops at its cap with demand about 0; with plazas it grows past 2 000', SLOW, () => {
    const bare = play('no-parks', 1);
    const { state } = bare;
    const cap = demandCaps(state, state.stats).types.R2!;
    expect(cap.relief.parks).toBe(0);
    expect(cap.cap).toBeLessThan(2200); // 2 000 and 20 a clinic
    // The last two years: R$$ within a few buildings of its cap, its demand held at about 0.
    for (const month of bare.months.slice(-24)) {
      expect(month.typePopulation.R2).toBeLessThanOrEqual(cap.cap * 1.05);
      expect(month.typePopulation.R2).toBeGreaterThan(cap.cap * 0.9);
    }
    expect(Math.abs(state.economy.typeDemand.R2)).toBeLessThan(20);
    // Low-wealth homes are not capped at that size: they took the land.
    expect(state.stats.typePopulation.R1).toBeGreaterThan(3000);

    const parks = play('reasonable', 1);
    expect(demandCaps(parks.state, parks.state.stats).types.R2!.relief.parks).toBeGreaterThan(0);
    expect(parks.state.stats.typePopulation.R2).toBeGreaterThan(2000);
  });
});
