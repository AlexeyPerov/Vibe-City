import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ZoneType } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { setZone } from '../world/density.ts';
import { desirabilityTermsAt, recomputeFields } from './fields.ts';
import { fireRiskOf, flammabilityOf } from './fires.ts';
import { homeCrime } from './social.ts';
import { indicatorTerm, penaltyRamp, riskTerm, shortageFactor, socialInputs, socialTermsAt, emptySocialTerms } from './social-field.ts';
import { recomputeUtilities } from './utilities.ts';
import { wasteMonthly } from './waste.ts';

const E = BALANCE.social.effects;
const N = BALANCE.social.neutral;
const ROW = HIGHWAY_ROW + 1;

/** A row of stage-1 houses under the highway (x 4..20), power and water at the right edge. */
function street(): { state: GameState; houses: Building[] } {
  const state = blankGame();
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  const houses: Building[] = [];
  for (let x = 4; x <= 20; x++) houses.push(stampBuilding(state, { kind: 'R', x, y: ROW }));
  recomputeUtilities(state);
  return { state, houses };
}

const at = (state: GameState, x: number, y = ROW) => desirabilityTermsAt(state, x, y);

describe('terms (GAME_DESIGN §3.3)', () => {
  it('the shortage ramp: 0 up to 1 000 residents, linear, full from 5 000; it is the shortage factor', () => {
    expect([0, 1000, 3000, 5000, 9000].map(penaltyRamp)).toEqual([0, 0, 0.5, 1, 1]);
    const state = blankGame();
    state.stats.population = 5000;
    expect(shortageFactor(state)).toBe(1);
    state.stats.population = 3000;
    expect(shortageFactor(state)).toBe(0.5);
  });

  it('indicators give the bonus at 100 and the penalty at 0; risks give their share of the penalty', () => {
    expect(indicatorTerm(N.health, N.health, 6)).toBe(0);
    expect(indicatorTerm(100, N.health, 6)).toBe(6);
    expect(indicatorTerm(0, N.health, 6)).toBe(-6);
    expect(indicatorTerm(75, 50, 6)).toBe(3);
    expect(riskTerm(0, -10)).toBe(0);
    expect(riskTerm(50, -10)).toBe(-5);
  });
});

describe('services and indicators on desirability', () => {
  it('a small town (≤ 1 000 residents) feels no shortage; a big one gets the full penalty; bonuses apply to both', () => {
    const { state, houses } = street();
    for (const h of houses) Object.assign(h, { health: 30, education: 20 });
    state.stats.population = 900;
    const small = at(state, 10);
    expect([small.health, small.education, small.crime, small.fireRisk]).toEqual([0, 0, 0, 0]);
    state.stats.population = 5000;
    const big = at(state, 10);
    expect(big.health).toBeCloseTo(indicatorTerm(30, N.health, E.health.R));
    expect(big.education).toBeCloseTo(indicatorTerm(20, N.education, E.education.R));
    // Crime of these homes: bred by their education 20 without unemployment (P3-05), no police.
    expect(big.crime).toBeCloseTo(riskTerm(Math.round(homeCrime(20, 0)), E.crime.R));
    // Fire risk (P3-06): a stage-1 house with water, flammability 45, no fire station: 18.
    expect(fireRiskOf(flammabilityOf(state, houses[0]!, { waste: false }), 0)).toBe(18);
    expect(big.fireRisk).toBeCloseTo(riskTerm(18, E.fireRisk.R));
    expect(big.total).toBeLessThan(small.total);
    // Healthy, educated homes help even a hamlet.
    for (const h of houses) Object.assign(h, { health: 100, education: 100 });
    state.stats.population = 0;
    const bonus = at(state, 10);
    expect(bonus.health + bonus.education + bonus.socialCap).toBe(Math.min(E.maxBonus, E.health.R + E.education.R));
    expect(bonus.crime).toBe(0);
  });

  it('the neighbourhood: a tile reads the buildings within the radius, industry gets nothing, far land nothing', () => {
    const { state } = street();
    state.stats.population = 5000;
    expect(at(state, 10, ROW + E.radius).crime).toBeLessThan(0); // an empty lot in the district
    expect(at(state, 10, ROW + E.radius + 1).crime).toBe(0);
    setZone(state.world, ROW * state.world.width + 22, ZoneType.I, 'low');
    expect(at(state, 22).weights).toBe('I');
    expect(at(state, 22).crime).toBe(0);
  });

  it('a police station lowers the crime term of the district: at full strength by half (P3-05)', () => {
    const { state } = street();
    state.stats.population = 5000;
    const before = at(state, 12).crime;
    stampPlaceable(state, 'police_station', 10, ROW + 2);
    recomputeUtilities(state);
    const after = at(state, 12).crime;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeCloseTo(before * (1 - BALANCE.crime.suppression.max), 0);
  });

  it('penalties together stop at maxPenalty; the cap shows as its own term', () => {
    const { state, houses } = street();
    state.stats.population = 5000;
    for (const h of houses) Object.assign(h, { health: 0, education: 0, waste: 500 });
    const t = at(state, 10);
    const raw = t.health + t.education + t.crime + t.fireRisk + t.waste;
    expect(raw).toBeLessThan(E.maxPenalty);
    expect(raw + t.socialCap).toBeCloseTo(E.maxPenalty);
  });

  it('the terms add up to the layer value and the inputs are pure (same answer twice, state unchanged)', () => {
    const { state } = street();
    state.stats.population = 3000;
    recomputeFields(state);
    const t = at(state, 10);
    const sum = t.base + t.road + t.trees + t.pollution + t.shops + t.customers + t.highwayNoise + t.logistics +
      t.abandoned + t.parks + t.health + t.education + t.crime + t.fireRisk + t.waste + t.socialCap + t.landfill;
    expect(Math.round(Math.min(100, Math.max(0, sum)))).toBe(state.world.desirability[ROW * state.world.width + 10]);
    const inp = socialInputs(state);
    const a = emptySocialTerms();
    const b = emptySocialTerms();
    expect(socialTermsAt(inp, 10, ROW, 'R', a)).toBe(socialTermsAt(inp, 10, ROW, 'R', b));
    expect(a).toEqual(b);
  });
});

describe('waste on desirability (GAME_DESIGN §5.1, §5.3)', () => {
  it('street backlog over the threshold lowers the district; collecting it restores the value', () => {
    const { state, houses } = street();
    const clean = at(state, 10).total;
    for (const h of houses) h.waste = BALANCE.waste.street.freePerBuilding;
    expect(at(state, 10).waste).toBe(0); // at the threshold: harmless
    for (const h of houses) h.waste = BALANCE.waste.street.freePerBuilding + 6;
    const dirty = at(state, 10);
    expect(dirty.waste).toBe(6 * BALANCE.waste.street.desirabilityPer);
    expect(dirty.total).toBeLessThan(clean);
    // A landfill by the highway takes the backlog: the district recovers.
    expect(run(state, { type: 'zoneLandfill', rect: { x: 4, y: ROW + 2, w: 8, h: 1 } }).result.ok).toBe(true);
    wasteMonthly(state);
    expect(houses.every((h) => h.waste === 0)).toBe(true);
    expect(at(state, 10).waste).toBe(0);
    expect(at(state, 18).total).toBeGreaterThan(dirty.total);
  });

  it('a street pile counts where it lies', () => {
    const { state } = street();
    state.waste.street.push({ tile: (ROW + 2) * state.world.width + 25, amount: 30 });
    expect(at(state, 25, ROW + 2).waste).toBeLessThan(0);
    expect(at(state, 10).waste).toBe(0);
  });

  it('landfill zoning is a local nuisance of R and C, falling with distance, gone when dezoned', () => {
    const state = blankGame();
    const y = ROW + 8;
    expect(run(state, { type: 'zoneLandfill', rect: { x: 10, y, w: 1, h: 1 } }).result.ok).toBe(true);
    const L = BALANCE.waste.landfill.desirability;
    const values = [1, 2, 3, 4].map((d) => at(state, 10 + d, y).landfill);
    expect(values[0]).toBeCloseTo((L.penalty * L.radius) / (L.radius + 1));
    expect(values[3]).toBe(0);
    expect(values[0]!).toBeLessThan(values[1]!);
    setZone(state.world, y * state.world.width + 12, ZoneType.I, 'low');
    expect(at(state, 12, y).landfill).toBe(0);
    expect(run(state, { type: 'dezone', rect: { x: 10, y, w: 1, h: 1 } }).result.ok).toBe(true);
    expect(at(state, 11, y).landfill).toBe(0);
  });
});
