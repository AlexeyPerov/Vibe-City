import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlaceable } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { DEVELOPER_TYPES, isDeveloperType, ORDINANCE_IDS, ZoneType, type DeveloperType, type OrdinanceId } from '../types.ts';
import { exactExpenses, operatingExpenses } from './finance.ts';
import {
  exactOrdinanceCost,
  ordinanceAvailability,
  ordinanceBaseOf,
  ordinanceCost,
  ordinanceDemandFactors,
  ORDINANCE_EFFECTS,
  ORDINANCE_REQUIREMENTS,
  ordinanceFactor,
  ordinanceIncome,
  ordinanceLineChange,
  ordinanceNumbers,
  ordinancePreview,
  residentsOf,
  withOrdinance,
  withoutOrdinance,
  type DemandOrdinanceFactors,
} from './ordinances.ts';
import { capacityOf } from './stages.ts';

/** A blank city past its first month (ordinances open from month 2). */
function laterCity(): GameState {
  const state = blankGame();
  state.tick = BALANCE.time.daysPerMonth;
  return state;
}

/**
 * Exactly 10 000 residents (BALANCE §7 D example): 45 merged 2×2 houses (220 each) and 5 stage-2 houses
 * (20 each), all active.
 */
function cityOf10000(): GameState {
  const state = laterCity();
  // Ten towers of stage 8 on 2×2 lots: 1 000 residents each (P5-02, AP-47).
  for (let k = 0; k < 10; k++) stampBuilding(state, { x: 2 * k, y: HIGHWAY_ROW + 2, w: 2, h: 2, stage: 8 });
  return state;
}

describe('ordinance catalog (GAME_DESIGN proto-3 §6, BALANCE §7)', () => {
  it('has the 15 ordinances of proto-3 and Tourism Promotion (P5-04); every number is a whole price or a share', () => {
    expect(Object.keys(BALANCE.ordinances).sort()).toEqual([...ORDINANCE_IDS]);
    for (const id of ORDINANCE_IDS) {
      const n = ordinanceNumbers(id);
      for (const v of [n.enact, n.repeal, n.constant, n.income]) expect(Number.isInteger(v) && v >= 0, id).toBe(true);
      expect(n.rate).toBeGreaterThanOrEqual(0);
      for (const [effect, factor] of Object.entries(n.effects)) {
        expect(ORDINANCE_EFFECTS, id).toContain(effect);
        expect(factor, `${id}.${effect}`).toBeGreaterThan(0);
      }
      for (const r of n.requires) expect(ORDINANCE_REQUIREMENTS).toContain(r);
      for (const [type, factor] of Object.entries(n.demand ?? {})) {
        expect(isDeveloperType(type), `${id}.demand.${type}`).toBe(true);
        expect(factor, `${id}.demand.${type}`).toBeGreaterThan(0);
      }
    }
  });

  it('the SC4 game-file prices: enact / repeal and constant + rate × base (research 02, X10, X12)', () => {
    const table: Record<OrdinanceId, [number, number, number, number, string]> = {
      clean_air: [20, 10, 20, 0.005, 'residents'],
      cpr_training: [10, 10, 50, 0.005, 'residents'],
      curfew: [10, 10, 40, 0.002, 'residents'],
      emission_checks: [20, 10, 20, 0.005, 'residents'],
      free_clinics: [10, 10, 50, 0.005, 'health'],
      gambling: [0, 20, 0, 0, 'residents'],
      landfill_gas: [20, 10, 20, 0.001, 'residents'],
      neighborhood_watch: [10, 10, 10, 0.001, 'residents'],
      paper_reduction: [20, 10, 20, 0.005, 'residents'],
      power_saving: [20, 10, 0, 0.005, 'residents'],
      smoke_detectors: [10, 10, 0, 0.001, 'residents'],
      tire_recycling: [20, 10, 20, 0.001, 'residents'],
      tourism_promotion: [10, 10, 50, 0, 'residents'],
      trash_presort: [20, 10, 20, 0.003, 'recycling'],
      water_saving: [10, 10, 50, 0.005, 'residents'],
      youth_sports: [20, 10, 100, 0.005, 'parks'],
    };
    for (const id of ORDINANCE_IDS) {
      const n = ordinanceNumbers(id);
      expect([n.enact, n.repeal, n.constant, n.rate, n.base], id).toEqual(table[id]);
    }
    expect(ordinanceNumbers('gambling').income).toBe(100);
    expect(ORDINANCE_IDS.filter((id) => ordinanceNumbers(id).income > 0)).toEqual(['gambling']);
  });

  it('four ordinances need buildings: youth sports a park, landfill gas a landfill and a gas plant, the watch police, presorting recycling', () => {
    const needing = ORDINANCE_IDS.filter((id) => ordinanceNumbers(id).requires.length > 0);
    expect(Object.fromEntries(needing.map((id) => [id, ordinanceNumbers(id).requires]))).toEqual({
      landfill_gas: ['landfill', 'gas_plant'],
      neighborhood_watch: ['police'],
      trash_presort: ['recycling_center'],
      youth_sports: ['park'],
    });
  });

  it('the enacted list stays sorted and without repeats', () => {
    expect(withOrdinance(['gambling'], 'curfew')).toEqual(['curfew', 'gambling']);
    expect(withOrdinance(['curfew', 'gambling'], 'curfew')).toEqual(['curfew', 'gambling']);
    expect(withoutOrdinance(['curfew', 'gambling'], 'curfew')).toEqual(['gambling']);
  });
});

describe('ordinance availability (BALANCE §7 E)', () => {
  it('none in the first month of a city, even those without a condition', () => {
    const state = blankGame();
    for (const tick of [0, 15, BALANCE.time.daysPerMonth - 1]) {
      state.tick = tick;
      for (const id of ORDINANCE_IDS) expect(ordinanceAvailability(state, id), `${id} on day ${tick}`).toMatchObject({ available: false, block: 'first_month' });
    }
    state.tick = BALANCE.time.daysPerMonth;
    expect(ordinanceAvailability(state, 'curfew')).toEqual({ available: true, block: null, missing: [] });
  });

  it('after it: twelve at once (Tourism Promotion too), four once their buildings stand (finished, not a construction site)', () => {
    const state = laterCity();
    const open = ORDINANCE_IDS.filter((id) => ordinanceAvailability(state, id).available);
    expect(open).toHaveLength(12);
    expect(ordinanceAvailability(state, 'neighborhood_watch')).toEqual({ available: false, block: 'requires', missing: ['police'] });

    const post = stampPlaceable(state, 'police_post', 2, HIGHWAY_ROW + 1, { state: 'construction' });
    expect(ordinanceAvailability(state, 'neighborhood_watch').missing).toEqual(['police']);
    post.state = 'active';
    expect(ordinanceAvailability(state, 'neighborhood_watch').available).toBe(true);

    expect(ordinanceAvailability(state, 'youth_sports').missing).toEqual(['park']);
    stampPlaceable(state, 'lawn', 4, HIGHWAY_ROW + 1);
    expect(ordinanceAvailability(state, 'youth_sports').available).toBe(true);

    expect(ordinanceAvailability(state, 'landfill_gas').missing).toEqual(['landfill', 'gas_plant']);
    state.world.zone[(HIGHWAY_ROW + 2) * state.world.width + 10] = ZoneType.Landfill;
    expect(ordinanceAvailability(state, 'landfill_gas').missing).toEqual(['gas_plant']);
    stampPlaceable(state, 'gas_plant', 20, HIGHWAY_ROW + 1);
    expect(ordinanceAvailability(state, 'landfill_gas').available).toBe(true);

    expect(ordinanceAvailability(state, 'trash_presort').missing).toEqual(['recycling_center']);
    stampPlaceable(state, 'recycling_center', 10, HIGHWAY_ROW + 6);
    expect(ORDINANCE_IDS.every((id) => ordinanceAvailability(state, id).available)).toBe(true);
  });

  it('one in force is not available again', () => {
    const state = laterCity();
    state.economy.ordinances = ['curfew'];
    expect(ordinanceAvailability(state, 'curfew')).toEqual({ available: false, block: 'in_force', missing: [] });
  });
});

describe('ordinance prices (GAME_DESIGN §6, P3-D04)', () => {
  it('at 10 000 residents the watch costs 20 a month and emission checks 70 (BALANCE §7 D)', () => {
    const state = cityOf10000();
    expect(residentsOf(state)).toBe(10_000);
    expect(ordinanceCost(state, 'neighborhood_watch')).toBe(20);
    expect(ordinanceCost(state, 'emission_checks')).toBe(70);
    expect(ordinanceCost(state, 'gambling')).toBe(0);
    expect(ordinanceCost(state, 'curfew')).toBe(60);
    expect(ordinanceCost(state, 'water_saving')).toBe(100);
  });

  it('residents are those of active houses: a construction site or an abandoned house pays no rate', () => {
    const state = laterCity();
    stampBuilding(state, { x: 0, y: 8, stage: 7 });
    stampBuilding(state, { x: 1, y: 8, stage: 7, state: 'abandoned' });
    stampBuilding(state, { x: 2, y: 8, stage: 1, state: 'construction' });
    const residents = capacityOf({ kind: 'R', stage: 7, w: 1, h: 1 }); // 110 (AP-47)
    expect(residentsOf(state)).toBe(residents);
    expect(exactOrdinanceCost(state, 'clean_air')).toBeCloseTo(20 + 0.005 * residents, 9);
  });

  it('a § of department funding: the month\'s exact expense of the group at its funding', () => {
    const state = laterCity();
    stampPlaceable(state, 'clinic', 0, 8);
    stampPlaceable(state, 'medical_center', 4, 8);
    stampPlaceable(state, 'recycling_center', 10, 8);
    stampPlaceable(state, 'park', 15, 8);
    stampPlaceable(state, 'large_plaza', 17, 8);
    const health = 400 + 1_200;
    expect(ordinanceBaseOf(state, 'health')).toBe(health);
    expect(ordinanceBaseOf(state, 'recycling')).toBe(350);
    expect(ordinanceBaseOf(state, 'parks')).toBe(5 + 35);
    expect(exactOrdinanceCost(state, 'free_clinics')).toBeCloseTo(50 + 0.005 * health, 9);
    expect(exactOrdinanceCost(state, 'trash_presort')).toBeCloseTo(20 + 0.003 * 350, 9);
    expect(exactOrdinanceCost(state, 'youth_sports')).toBeCloseTo(100 + 0.005 * 40, 9);
    // Funding moves the base: health at 50 % halves the clinics' expense.
    for (const b of state.buildings) if (b.kind === 'clinic' || b.kind === 'medical_center') b.funding = b.fleetFunding = 50;
    expect(ordinanceBaseOf(state, 'health')).toBe(health / 2);
  });

  it('the ordinances line sums the exact prices and rounds once (P3-D04); repeal takes the price away', () => {
    const state = laterCity();
    for (let x = 0; x < 30; x++) stampBuilding(state, { x, y: 10, stage: 3 }); // 240 residents (8 a stage-3 house)
    state.economy.ordinances = ['neighborhood_watch', 'smoke_detectors', 'tire_recycling'];
    // 10.24 + 0.24 + 20.24 = 30.72 exactly, rounded once: 31 (each alone would round to 10 + 0 + 20 = 30).
    expect(exactExpenses(state).ordinances).toBeCloseTo(30.72, 9);
    expect(operatingExpenses(state).ordinances).toBe(31);
    state.economy.ordinances = ['smoke_detectors', 'tire_recycling'];
    expect(operatingExpenses(state).ordinances).toBe(20);
    state.economy.ordinances = [];
    expect(operatingExpenses(state).ordinances).toBe(0);
  });

  it('the preview: one-off prices, the price a month and the change of the rounded line', () => {
    const state = laterCity();
    for (let x = 0; x < 30; x++) stampBuilding(state, { x, y: 10, stage: 3 }); // 240 residents (8 a stage-3 house)
    state.economy.ordinances = ['smoke_detectors', 'tire_recycling']; // 0.24 + 20.24 → 20
    expect(ordinancePreview(state, 'neighborhood_watch')).toEqual({
      id: 'neighborhood_watch',
      enacted: false,
      available: false,
      block: 'requires',
      missing: ['police'],
      enactCost: 10,
      repealCost: 10,
      monthlyCost: 10,
      lineChange: 11, // 30.72 → 31
      income: 0,
    });
    expect(ordinanceLineChange(state, 'tire_recycling')).toBe(-20); // 20.48 → 0.24: 20 → 0
    expect(ordinancePreview(state, 'gambling')).toMatchObject({ available: true, enactCost: 0, repealCost: 20, monthlyCost: 0, lineChange: 0, income: 100 });
  });

  it('only gambling brings money: 100 a month while in force', () => {
    const state = laterCity();
    expect(ordinanceIncome(state)).toBe(0);
    state.economy.ordinances = ['curfew', 'gambling'];
    expect(ordinanceIncome(state)).toBe(100);
  });
});

describe('ordinanceFactor (GAME_DESIGN §6)', () => {
  it('is 1 for every effect without ordinances', () => {
    const state = laterCity();
    for (const effect of ORDINANCE_EFFECTS) expect(ordinanceFactor(state, effect)).toBe(1);
  });

  it('three against crime give 0.95³; gambling multiplies by 1.20', () => {
    const state = laterCity();
    state.economy.ordinances = ['curfew', 'neighborhood_watch', 'youth_sports'];
    expect(ordinanceFactor(state, 'crime')).toBeCloseTo(0.95 ** 3, 12);
    state.economy.ordinances = ['curfew', 'gambling', 'neighborhood_watch', 'youth_sports'];
    expect(ordinanceFactor(state, 'crime')).toBeCloseTo(0.95 ** 3 * 1.2, 12);
    state.economy.ordinances = ['gambling'];
    expect(ordinanceFactor(state, 'crime')).toBe(1.2);
  });

  it('each effect multiplies only its own ordinances (all 16 in force)', () => {
    const state = laterCity();
    state.economy.ordinances = [...ORDINANCE_IDS];
    const expected: Record<string, number> = {
      crime: 0.95 ** 3 * 1.2,
      flammability: 0.95,
      airPollution: 0.9 * 0.9,
      landfillAir: 0.97,
      garbage: 0.9 * 0.97 * 0.97,
      power: 0.9,
      water: 0.9,
      healthTarget: 1.1 * 1.1,
    };
    for (const effect of ORDINANCE_EFFECTS) expect(ordinanceFactor(state, effect), effect).toBeCloseTo(expected[effect]!, 12);
  });

  it('the demand ordinances act on their own developer types (P5-04, research 02 X11)', () => {
    const state = laterCity();
    state.economy.ordinances = [...ORDINANCE_IDS];
    const expected: Record<DeveloperType, DemandOrdinanceFactors> = {
      R1: { down: 1, up: 1 },
      R2: { down: 1, up: 1 },
      R3: { down: 1, up: 1 },
      Cs1: { down: 1, up: 1.0033 },
      Cs2: { down: 1, up: 1.0033 },
      Cs3: { down: 1, up: 1.0033 },
      Co2: { down: 0.9967, up: 1 },
      Co3: { down: 0.9983, up: 1 },
      IA: { down: 0.9917, up: 1 },
      ID: { down: 0.9967 * 0.995 * 0.995, up: 1 },
      IM: { down: 0.995 * 0.9967, up: 1 },
      IHT: { down: 0.995 * 0.9983, up: 1 },
    };
    for (const t of DEVELOPER_TYPES) {
      const f = ordinanceDemandFactors(state, t);
      expect(f.down, t).toBeCloseTo(expected[t].down, 12);
      expect(f.up, t).toBeCloseTo(expected[t].up, 12);
    }
    state.economy.ordinances = [];
    for (const t of DEVELOPER_TYPES) expect(ordinanceDemandFactors(state, t)).toEqual({ down: 1, up: 1 });
  });
});
