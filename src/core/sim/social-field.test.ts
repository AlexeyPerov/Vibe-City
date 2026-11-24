import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ZoneType, type ZoneKey } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { setZone } from '../world/density.ts';
import { curveTerm, factorTerm, garbageTerm } from './desirability-curves.ts';
import { desirabilityTermsAt, recomputeFields } from './fields.ts';
import { cityCrime, homeCrime, suppressedCrime } from './social.ts';
import { emptySocialTerms, penaltyRamp, shortageFactor, socialInputs, socialTermsAt } from './social-field.ts';
import { recomputeUtilities } from './utilities.ts';
import { wasteMonthly } from './waste.ts';

const D = BALANCE.desirability;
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

describe('curves (GAME_DESIGN proto-3 §8, AP-11)', () => {
  it('0 at the tolerance, the least at `bad`, the same slope towards the most, flat beyond', () => {
    const curve = { tolerance: 20, bad: 80 };
    expect(curveTerm(20, curve, 50, 50)).toBe(0);
    expect(curveTerm(50, curve, 50, 50)).toBe(-25);
    expect(curveTerm(80, curve, 50, 50)).toBe(-50);
    expect(curveTerm(200, curve, 50, 50)).toBe(-50);
    expect(curveTerm(0, curve, 50, 50)).toBeCloseTo(50 / 3);
    expect(curveTerm(-40, curve, 50, 50)).toBe(50);
    expect(curveTerm(-1000, curve, 50, 25)).toBe(50);
    // An indicator: higher is better.
    expect(curveTerm(85, { tolerance: 40, bad: 0 }, 20, 20)).toBe(20);
    expect(curveTerm(25, { tolerance: 40, bad: 0 }, 20, 20)).toBeCloseTo(-7.5);
  });

  it('the ranges of the middle class of each zone (BALANCE §13 P: R§§, Cs§§, IM)', () => {
    const extreme = (factor: 'air' | 'crime' | 'garbage' | 'health' | 'education', zone: ZoneKey): number => factorTerm(factor, zone, factor === 'health' || factor === 'education' ? 0 : 1e6);
    expect((['R', 'C', 'I'] as const).map((z) => extreme('air', z))).toEqual([-50, -15, -5]);
    expect((['R', 'C', 'I'] as const).map((z) => extreme('crime', z))).toEqual([-50, -50, -25]);
    expect((['R', 'C', 'I'] as const).map((z) => extreme('garbage', z))).toEqual([-50, -50, -5]);
    expect((['R', 'C', 'I'] as const).map((z) => extreme('health', z))).toEqual([-8, 0, 0]);
    expect((['R', 'C', 'I'] as const).map((z) => extreme('education', z))).toEqual([-20, 0, 0]);
    // Garbage has no plus: nothing is better than a clean street.
    expect(garbageTerm('R', 0)).toBe(0);
    expect(garbageTerm('R', 10)).toBe(-25);
    expect(garbageTerm('C', 30)).toBe(-50);
  });

  it('the shortage ramp: 0 up to 1 000 residents, linear, full from 5 000; it is the shortage factor', () => {
    expect([0, 1000, 3000, 5000, 9000].map(penaltyRamp)).toEqual([0, 0, 0.5, 1, 1]);
    const state = blankGame();
    state.stats.population = 5000;
    expect(shortageFactor(state)).toBe(1);
    state.stats.population = 3000;
    expect(shortageFactor(state)).toBe(0.5);
  });
});

describe('services and indicators on desirability', () => {
  it('a small town (≤ 1 000 residents) feels no shortage; a big one gets the full penalty; bonuses apply to both', () => {
    const { state, houses } = street();
    for (const h of houses) Object.assign(h, { health: 30, education: 20 });
    state.stats.population = 900;
    const small = at(state, 10);
    expect([small.health, small.education, small.crime]).toEqual([0, 0, 0]);
    state.stats.population = 5000;
    const big = at(state, 10);
    expect(big.health).toBeCloseTo(factorTerm('health', 'R', 30));
    expect(big.education).toBeCloseTo(factorTerm('education', 'R', 20));
    // Crime of these homes: bred by their education 20 without unemployment (P3-05), no police.
    expect(big.crime).toBeCloseTo(factorTerm('crime', 'R', Math.round(homeCrime(20, 0))));
    expect(big.crime).toBeLessThan(-15);
    expect(big.total).toBeLessThan(small.total);
    // Healthy, educated homes help even a hamlet: the whole SC4 range of schools, most of health's.
    for (const h of houses) Object.assign(h, { health: 100, education: 100 });
    state.stats.population = 0;
    const bonus = at(state, 10);
    expect(bonus.education).toBe(D.range.R.education.plus);
    expect(bonus.health).toBe(D.range.R.health.plus);
    // Their crime is low (education 100: no criminals): a plus, not ramped.
    expect(bonus.crime).toBeCloseTo(factorTerm('crime', 'R', 0));
    expect(bonus.crime).toBeGreaterThan(0);
  });

  it('the district: a tile reads the buildings within the radius; shops and industry ignore homes\' health; far land nothing', () => {
    const { state } = street();
    state.stats.population = 5000;
    expect(at(state, 10, ROW + D.district).crime).toBeLessThan(0); // an empty lot in the district
    expect(at(state, 10, ROW + D.district + 1).crime).toBe(0);
    setZone(state.world, ROW * state.world.width + 22, ZoneType.I, 'low');
    expect(at(state, 22).weights).toBe('I');
    expect(at(state, 22).crime).toBeCloseTo(factorTerm('crime', 'I', Math.round(homeCrime(BALANCE.social.neutral.education, 0))));
    expect(at(state, 22).health).toBe(0);
    setZone(state.world, ROW * state.world.width + 22, ZoneType.C, 'low');
    expect(at(state, 22).education).toBe(0);
  });

  it('a police station lowers the crime of the district: at full strength by half (P3-05)', () => {
    const { state, houses } = street();
    state.stats.population = 5000;
    const before = cityCrime(state).byId.get(houses[8]!.id)!;
    stampPlaceable(state, 'police_station', 10, ROW + 2);
    recomputeUtilities(state);
    const after = cityCrime(state).byId.get(houses[8]!.id)!;
    expect(after).toBe(suppressedCrime(homeCrime(N.education, 0), 200));
    expect(at(state, 12).crime).toBeGreaterThan(factorTerm('crime', 'R', before));
  });

  it('the terms add up to the layer value and the inputs are pure (same answer twice, state unchanged)', () => {
    const { state } = street();
    state.stats.population = 3000;
    recomputeFields(state);
    const { total, weights, ...terms } = at(state, 10);
    expect(weights).toBe('R');
    const sum = Object.values(terms).reduce((a, b) => a + b, 0);
    expect(Math.round(Math.min(100, Math.max(0, sum)))).toBe(state.world.desirability[ROW * state.world.width + 10]);
    expect(total).toBe(state.world.desirability[ROW * state.world.width + 10]);
    const inp = socialInputs(state);
    const a = emptySocialTerms();
    const b = emptySocialTerms();
    expect(socialTermsAt(inp, 10, ROW, 'R', a)).toBe(socialTermsAt(inp, 10, ROW, 'R', b));
    expect(a).toEqual(b);
  });
});

describe('waste on desirability (GAME_DESIGN proto-3 §8, §13)', () => {
  it('street backlog over the threshold lowers the tiles of its building, not the district; collecting it restores them', () => {
    const { state, houses } = street();
    const clean = at(state, 10).total;
    for (const h of houses) h.waste = BALANCE.waste.street.freePerBuilding;
    expect(at(state, 10).garbage).toBe(0); // at the threshold: harmless
    for (const h of houses) h.waste = BALANCE.waste.street.freePerBuilding + 6;
    const dirty = at(state, 10);
    // P3-09: by the amount at the building (BALANCE §16 P «не по радиусу»): 6 units too many on its own tile.
    expect(dirty.garbage).toBe(garbageTerm('R', 6));
    expect(dirty.total).toBeLessThan(clean);
    expect(at(state, 10, ROW + 1).garbage).toBe(0); // the lot below: clean
    houses[6]!.waste = 30; // x 10: 26 too many — the whole minus, its neighbours keep theirs
    expect(at(state, 10).garbage).toBe(-D.range.R.garbage.minus);
    expect(at(state, 11).garbage).toBe(garbageTerm('R', 6));
    // A landfill by the highway takes the backlog: the tiles recover (its NIMBY is a term of its own).
    expect(run(state, { type: 'zoneLandfill', rect: { x: 4, y: ROW + 2, w: 8, h: 2 } }).result.ok).toBe(true);
    wasteMonthly(state);
    expect(houses.every((h) => h.waste === 0)).toBe(true);
    const after = at(state, 10);
    expect(after.garbage).toBe(0);
    expect(after.landfill).toBeLessThan(0);
    expect(after.total).toBe(Math.round(clean + after.landfill));
  });

  it('a street pile counts where it lies', () => {
    const { state } = street();
    state.waste.street.push({ tile: (ROW + 2) * state.world.width + 25, amount: 30 });
    expect(at(state, 25, ROW + 2).garbage).toBeLessThan(0);
    expect(at(state, 25, ROW + 3).garbage).toBe(0);
    expect(at(state, 10).garbage).toBe(0);
  });

  it('a landfill is a NIMBY of R and C (−100 within 32, BALANCE §13 P), summed with the parks and capped like them', () => {
    const state = blankGame();
    expect(run(state, { type: 'zoneLandfill', rect: { x: 0, y: 0, w: 2, h: 2 } }).result.ok).toBe(true);
    const { strength, radius } = BALANCE.sanitation.landfill.nimby;
    const cap = BALANCE.parks.cap;
    // Along row 1, x tiles from its edge at x 1: at the floor −24 up to ~24 tiles, then −100 · (1 − d / 32).
    expect(at(state, 20, 1).landfill).toBe(-cap.R);
    expect(at(state, 27, 1).landfill).toBeCloseTo(strength * (1 - 26 / radius), 9);
    expect(at(state, 29, 1).landfill).toBeCloseTo(strength * (1 - 28 / radius), 9);
    expect(at(state, 31, 1).landfill).toBeCloseTo(strength * (1 - 30 / radius), 9);
    expect(at(state, 31, 31).landfill).toBe(0); // 42 tiles away
    // Shops floor at −20, industry feels none.
    setZone(state.world, 1 * state.world.width + 20, ZoneType.C, 'low');
    setZone(state.world, 1 * state.world.width + 21, ZoneType.I, 'low');
    expect(at(state, 20, 1).landfill).toBe(-cap.C);
    expect(at(state, 21, 1).landfill).toBe(0);
    // A park lifts what the landfill takes, in one capped sum: where both reach, the park makes up for part.
    stampBuilding(state, { kind: 'park', x: 29, y: ROW });
    recomputeUtilities(state);
    const nearPark = at(state, 29, ROW);
    expect(nearPark.parks).toBe(cap.R);
    expect(nearPark.landfill).toBeCloseTo(strength * (1 - Math.hypot(28, ROW - 1) / radius), 9);
    expect(nearPark.parks + nearPark.landfill).toBeGreaterThan(0);
    // Gone with the zone.
    expect(run(state, { type: 'dezone', rect: { x: 0, y: 0, w: 2, h: 2 } }).result.ok).toBe(true);
    expect(at(state, 27, 1).landfill).toBe(0);
  });
});
