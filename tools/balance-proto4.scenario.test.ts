// PLAN §6 balance targets of proto-3 (K19) and proto-4 (K17, K18), seed by seed: the reasonable autoplayer on 64×64
// maps with taxes 9% for 15 years, paired scenarios branched off its city, and the `stress` and `no-fire` players
// (tools/balance-targets.ts). Every seed must hold every target on its own — no averages across seeds — except the
// counts PLAN §6 states over the five seeds (the police strike; sparks, bursts and the power strike). Replaces P3-15's
// balance-proto3.scenario.test.ts (P4-08). `npm run sim -- --targets` prints the same numbers as a table
// (test-results/proto-4/targets.md); the 60-year runs are `--targets --long`, outside `npm test`.

import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/core/config/balance.ts';
import { ORDINANCE_IDS, SERVICE_KINDS } from '../src/core/types.ts';
import {
  allOrdinancesScenario,
  annuityOverpayment,
  booksOf,
  financeOf,
  fireScenario,
  fundingScenario,
  incidentScenario,
  growthOf,
  loanScenario,
  neighbourScenario,
  NETWORK_SEEDS_MIN,
  networksOf,
  ordinanceScenario,
  powerScenario,
  reasonableRun,
  shrinkScenario,
  STRIKE_SEEDS_MIN,
  strikeScenario,
  TARGET_SEEDS,
  wasteScenario,
  waterPollutionScenario,
} from './balance-targets.ts';

const SLOW = { timeout: 180_000 };

describe.each(TARGET_SEEDS)('PLAN §6 on 64×64, taxes 9%, seed %i', (seed) => {
  it('5 000 residents by year 10, 10 000 by year 15, and no loan before 2 000', SLOW, () => {
    const g = growthOf(reasonableRun(seed).months);
    expect(g.month5000).not.toBeNull();
    expect(g.month5000!).toBeLessThanOrEqual(10 * 12);
    expect(g.month10000).not.toBeNull();
    expect(g.month10000!).toBeLessThanOrEqual(15 * 12);
    expect(g.month2000).not.toBeNull();
    expect(g.loansBefore2000).toBe(0);
  });

  it('years 8–12: covered city, operating surplus 5–25% of taxes, services the largest line after power', SLOW, () => {
    const f = financeOf(reasonableRun(seed).months);
    expect(f.coverage.education).toBeGreaterThanOrEqual(0.8);
    expect(f.coverage.health).toBeGreaterThanOrEqual(0.8);
    expect(f.coverage.police).toBeGreaterThanOrEqual(0.8);
    expect(f.surplusShare).toBeGreaterThanOrEqual(0.05);
    expect(f.surplusShare).toBeLessThanOrEqual(0.25);
    expect(f.services).toBeGreaterThan(f.largestOther.amount);
  });

  it.each(SERVICE_KINDS)('%s funding 0 / 50 / 100 / 120: monotone cost and effect, 120 % costs +20 % for at most +10 %', { timeout: SLOW.timeout }, (department) => {
    const r = fundingScenario(seed, department);
    for (let k = 1; k < r.upkeep.length; k++) {
      expect(r.upkeep[k]).toBeGreaterThanOrEqual(r.upkeep[k - 1]!);
      expect(r.capacity[k]).toBeGreaterThanOrEqual(r.capacity[k - 1]!);
      expect(r.coverage[k]).toBeGreaterThanOrEqual(r.coverage[k - 1]!);
    }
    expect(r.costRatio).toBeCloseTo(1.2, 2);
    expect(r.effectRatio).toBeGreaterThan(1);
    expect(r.effectRatio).toBeLessThanOrEqual(1.1);
  });

  it('police at 100 % does not strike in 24 months', SLOW, () => {
    expect(strikeScenario(seed).at100).toBeNull();
  });

  it('the stress player borrows when short and repays every loan by schedule, ≈ 48.8 % overpaid', SLOW, () => {
    const l = loanScenario(seed);
    expect(l.draws.length).toBeGreaterThan(0);
    expect(l.debtAtEnd).toBe(0);
    expect(l.principal).toBe(l.draws.reduce((a, d) => a + d.amount, 0));
    expect(l.interest).toBe(l.scheduledInterest);
    // The game rounds each payment down (X18: 49.5 % on 10 000); small 5 000 loans round more (P4-01's stress city on
    // seed 4 borrows 10 000 and twice 5 000: 49.8 %).
    expect(Math.abs(l.overpayment - annuityOverpayment())).toBeLessThanOrEqual(0.015);
  });

  it('three crime ordinances cut home crime by 10–20 % in 12 months', SLOW, () => {
    const o = ordinanceScenario(seed);
    expect(o.drop).toBeGreaterThanOrEqual(0.1);
    expect(o.drop).toBeLessThanOrEqual(0.2);
  });

  it('all 15 ordinances: the city keeps an operating surplus every month at 9 %', SLOW, () => {
    const a = allOrdinancesScenario(seed);
    expect(a.enacted).toBe(ORDINANCE_IDS.length);
    expect(a.worstNet).toBeGreaterThanOrEqual(0);
  });

  it('fires: with fire cover over 80 % of the city, at most a third of the buildings burn', SLOW, () => {
    const f = fireScenario(seed);
    expect(f.covered).toBeGreaterThanOrEqual(0.8);
    // Three times fewer burnt with fire cover (P4-08's cities hold it again: 4.0–5.6×, DECISIONS proto-4 P4-D21).
    expect(f.burnt[1]).toBeGreaterThanOrEqual(3 * f.burnt[0]);
  });

  it('waste: no street waste in the mature city, recycling −20 %, the waste-to-energy plant gives what it burns', SLOW, () => {
    const w = wasteScenario(seed);
    expect(w.street.max).toBe(0);
    expect(Math.abs(w.recyclingDrop - w.recyclingExpected)).toBeLessThanOrEqual(0.01);
    expect(w.recyclingExpected).toBe(BALANCE.sanitation.recycling.share);
    expect(w.wteOutput).toBeGreaterThan(0);
    expect(w.wteOutput).toBe(w.wteFromBurnt);
    expect(w.wteUnfunded).toBe(0);
  });

  it('power at 90 % of demand for a year: rolling blackouts, nobody dark more than 2 months running', SLOW, () => {
    const p = powerScenario(seed);
    expect(p.supplyShare).toBeLessThanOrEqual(0.9);
    expect(p.blackoutMonths).toBeGreaterThan(0);
    expect(p.longestDark).toBeLessThanOrEqual(2);
  });

  it('a coal plant next to homes takes ≥ 15 desirability, a large park gives ≥ 10 within the cap of 24', SLOW, () => {
    const n = neighbourScenario(seed);
    expect(n.coalDrop).toBeGreaterThanOrEqual(15);
    // ≥ 10, or up to the cap where parks by the block already give most of it (P4-01: seed 3's young city).
    expect(n.parkRiseTarget).toBeGreaterThan(0);
    expect(n.parkRise).toBeGreaterThanOrEqual(n.parkRiseTarget);
    expect(n.parkTermMax).toBeLessThanOrEqual(BALANCE.parks.cap.R);
  });

  it('the books add up and a save/load copy continues the same city', SLOW, () => {
    const b = booksOf(seed);
    expect(b.moneyIssues).toBe(0);
    expect(b.massIssues).toBe(0);
    expect(b.continuation).toBe(true);
  });

  // ---------------------------------------------------------------- proto-4 (P4-08)

  it('networks are cheap: lines and pipes ≤ 3 % of the operating expenses in years 8–12', SLOW, () => {
    expect(networksOf(seed).upkeepShare).toBeLessThanOrEqual(0.03);
  });

  it('power by SC4: a plant reached only by its line, ≤ 10 % of R lots in fuel plants\' air, ≤ 1 % unpowered', SLOW, () => {
    const n = networksOf(seed);
    expect(n.lineOnlyGrids).toBeGreaterThanOrEqual(1);
    expect(n.homesInAir).toBeLessThanOrEqual(0.1);
    expect(n.unpoweredShare).toBeLessThanOrEqual(0.01);
  });

  it('water only through pipes: ≤ 1 % of stage 2+ building-months dry in years 3–15', SLOW, () => {
    expect(networksOf(seed).dryShare).toBeLessThanOrEqual(0.01);
  });

  it('water at ~90 %: the radius shrinks — nobody dry is nearer the pipes than somebody watered', SLOW, () => {
    const w = shrinkScenario(seed);
    expect(w.share).toBeGreaterThanOrEqual(0.85);
    expect(w.share).toBeLessThanOrEqual(0.95);
    expect(w.dry).toBeGreaterThan(0);
    expect(w.violations).toBe(0);
  });

  it('wear in 15 years: every plant and water building at ≥ 70 %, upkeep ≤ +5 %, no explosion', SLOW, () => {
    const n = networksOf(seed);
    expect(n.minCondition).toBeGreaterThanOrEqual(70);
    expect(n.maxUpkeepFactor).toBeLessThanOrEqual(1.05);
    expect(n.explosions).toBe(0);
  });

  it('the autoplayer provokes no incident: power and water at ≥ 100 %, no spark, burst or utility strike', SLOW, () => {
    const n = networksOf(seed);
    expect(n.minFunding).toBeGreaterThanOrEqual(100);
    expect(n.incidents).toBe(0);
    expect(n.utilityStrikeMonths).toBe(0);
  });

  it('water pollution: a coal plant by homes ≥ 100, a treatment plant ≤ 0 and +5 health; a pump over 512 stops until treated', SLOW, () => {
    const w = waterPollutionScenario(seed);
    expect(w.pollution).toBeGreaterThanOrEqual(100);
    expect(w.treated).toBeLessThanOrEqual(0);
    expect(w.health[0] - w.health[1]).toBeGreaterThanOrEqual(5);
    // Coal, oil and waste-to-energy give at most 430 together (BALANCE §14 P): a fourth plant takes it over 512 (P4-D21).
    expect(w.pumpThree).toBeLessThanOrEqual(BALANCE.waterPollution.pumpStopsAbove);
    expect(w.pump).toBeGreaterThan(BALANCE.waterPollution.pumpStopsAbove);
    expect(w.pumpStopped).toBe(true);
    expect(w.pumpWorks).toBe(true);
  });

  it('incidents: no spark, burst or utility strike at 50 % and up; a strike lasts ≤ 12 closes; repairs at 95 %', SLOW, () => {
    const i = incidentScenario(seed);
    expect(i.lineTiles).toBeGreaterThanOrEqual(50);
    expect(i.sparks.slice(1)).toEqual([0, 0]);
    expect(i.bursts.slice(1)).toEqual([0, 0]);
    expect(i.brokenAfterRepair).toBe(0);
    expect(i.strikeAt100).toBeNull();
    expect(i.longestStrike).toBeLessThanOrEqual(BALANCE.utilityStrikes.months);
  });
});

describe('PLAN §6 over the five seeds', () => {
  it(`police at 50 % strikes within 24 months on at least ${STRIKE_SEEDS_MIN} seeds of five`, SLOW, () => {
    const struck = TARGET_SEEDS.filter((seed) => strikeScenario(seed).at50 !== null);
    expect(struck.length).toBeGreaterThanOrEqual(STRIKE_SEEDS_MIN);
  });

  it(`power at 40 % sparks, water at 40 % bursts, power at 50 % strikes — each on at least ${NETWORK_SEEDS_MIN} seeds`, SLOW, () => {
    const runs = TARGET_SEEDS.map((seed) => incidentScenario(seed));
    expect(runs.filter((r) => r.sparks[0] > 0).length).toBeGreaterThanOrEqual(NETWORK_SEEDS_MIN);
    expect(runs.filter((r) => r.bursts[0] > 0).length).toBeGreaterThanOrEqual(NETWORK_SEEDS_MIN);
    expect(runs.filter((r) => r.strikeAt50 !== null).length).toBeGreaterThanOrEqual(NETWORK_SEEDS_MIN);
  });
});
