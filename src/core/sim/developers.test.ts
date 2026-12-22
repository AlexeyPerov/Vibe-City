import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { stampBuilding, stampPlaceable, wire } from '../rules/test-helpers.ts';
import { DEVELOPER_TYPES, type DeveloperType } from '../types.ts';
import {
  allowedTypes,
  censusOf,
  displaces,
  isFarmType,
  mapPopulation,
  maxDeclined,
  occupancyShare,
  openStage,
  pickType,
  poorerType,
  stageGate,
  stageThreshold,
  targetShares,
  tooEmpty,
} from './developers.ts';
import { declineBuilding } from './growth-actions.ts';
import { blankGame, lot, openStages, pinTypeDemand, place, roadColumn, setDesirability, zoneBuildings, zoneRect } from './growth-fixtures.ts';
import { declineType, planUpgrade, type ZoneBuilding } from './growth-rules.ts';
import { mayAbsorb } from './lots.ts';
import { capacityOf } from './stages.ts';
import { stepTick, SYSTEMS } from './tick.ts';
import { newContext } from '../rules/test-helpers.ts';

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const round = (xs: readonly number[]): number[] => xs.map((x) => Math.round(x * 10) / 10);

describe('where the types grow (P5-D07, AP-59)', () => {
  it('R any density all homes; C low only shops; I low only farms, medium and high the three industries', () => {
    expect(allowedTypes('R', 'low')).toEqual(['R1', 'R2', 'R3']);
    expect(allowedTypes('C', 'low')).toEqual(['Cs1', 'Cs2', 'Cs3']);
    expect(allowedTypes('C', 'high')).toEqual(['Cs1', 'Cs2', 'Cs3', 'Co2', 'Co3']);
    expect(allowedTypes('I', 'low')).toEqual(['IA']);
    expect(allowedTypes('I', 'medium')).toEqual(['ID', 'IM', 'IHT']);
    expect(allowedTypes('R', 'none')).toEqual([]);
    expect(DEVELOPER_TYPES.filter(isFarmType)).toEqual(['IA']);
  });
});

describe('stage thresholds by the population of the type (GAME_DESIGN proto-5 §4)', () => {
  it('at 299 R§§ only stage 1; at 1 114 stage 4 opens with the shares 27 / 40 / 28 / 5', () => {
    expect(openStage('R2', 299)).toBe(1);
    expect(openStage('R2', 300)).toBe(2);
    expect(openStage('R2', 1113)).toBe(3);
    expect(openStage('R2', 1114)).toBe(4);
    expect(round(targetShares('R2', 1114)).slice(0, 4)).toEqual([27, 40, 28, 5]);
    expect(round(targetShares('R2', 857)).slice(0, 3)).toEqual([30, 45, 25]);
    expect(targetShares('R2', 0)[0]).toBe(100);
    // Above the last row of the table (125 267) the last row (AP-48).
    expect(targetShares('R2', 500_000)).toEqual(targetShares('R2', 125_267));
    for (const p of [0, 300, 700, 2000, 30_000, 200_000]) expect(sum(targetShares('R2', p))).toBeCloseTo(100, 9);
  });

  it('R§ by the Rush Hour step ×1.2: stage 8 from 9 571, and each share of R/Co at its own threshold', () => {
    expect([2, 3, 4, 5, 6, 7, 8].map((s) => stageThreshold('R1', s))).toEqual([300, 432, 746, 1547, 3206, 6647, 9571]);
    expect(openStage('R1', 9570)).toBe(7);
    expect(openStage('R1', 9571)).toBe(8);
    expect(stageThreshold('R1', 9)).toBe(Infinity);
    // R§ at 746 shares what R/Co has at 1 114 (the threshold of the same stage): carried by the thresholds.
    expect(mapPopulation(BALANCE.stages.thresholds.r1, BALANCE.stages.thresholds.base, 746)).toBe(1114);
    expect(targetShares('R1', 746)).toEqual(targetShares('R2', 1114));
    expect(targetShares('R1', 9571)).toEqual(targetShares('R2', 43859));
  });

  it('shops by the Cs anchors, industry by its stage 3 anchors, farms one stage (AP-48, X23)', () => {
    const cs = targetShares('Cs2', 125_267);
    expect(cs[0]).toBeCloseTo(40);
    expect(cs[7]).toBeCloseTo(5);
    expect(sum(cs)).toBeCloseTo(100, 9);
    expect(targetShares('Cs2', 5376)[0]).toBeCloseTo(64);
    const industry = targetShares('IM', 2447);
    expect(industry[2]).toBeCloseTo(1);
    expect(targetShares('IM', 6989)[2]).toBeCloseTo(11);
    expect(targetShares('IHT', 125_267)[2]).toBeCloseTo(70);
    expect(sum(industry)).toBeCloseTo(100, 9);
    expect(openStage('ID', 1289)).toBe(3);
    expect(openStage('IM', 2446)).toBe(2);
    expect(targetShares('IA', 50_000)).toEqual([100, 0, 0, 0, 0, 0, 0, 0]);
    expect(openStage('IA', 50_000)).toBe(1);
  });

  it('a stage is built only below its share of the type\'s buildings (C01 p. 109–113)', () => {
    const state = blankGame();
    for (let k = 0; k < 10; k++) stampBuilding(state, { x: 2 + k, y: 10, kind: 'R', developer: 'R2', stage: 1 });
    const census = censusOf(state);
    expect(stageGate('R2', 2, 299, census)).toEqual({ code: 'stage_threshold', value: 299, required: 300 });
    // At 300 R§§ stage 2 is 5 %: none of ten yet, so one may.
    expect(stageGate('R2', 2, 300, census)).toBeNull();
    stampBuilding(state, { x: 2, y: 12, kind: 'R', developer: 'R2', stage: 2 });
    const one = censusOf(state);
    expect(stageGate('R2', 2, 300, one)).toEqual({ code: 'stage_share', value: (100 * 1) / 11, required: 5 });
    // A type counts only its own buildings.
    expect(stageGate('R1', 2, 300, one)).toBeNull();
  });
});

describe('who displaces whom (research 03, C01 p. 118)', () => {
  it('only a richer type: R§§ takes R§ and not the other way; Co§§§ takes Cs§§; IHT takes IM and ID', () => {
    expect(displaces('R2', 'R1')).toBe(true);
    expect(displaces('R1', 'R2')).toBe(false);
    expect(displaces('R3', 'R1')).toBe(true);
    expect(displaces('Co3', 'Cs2')).toBe(true);
    expect(displaces('Cs3', 'Co2')).toBe(true);
    expect(displaces('Co2', 'Cs1')).toBe(true);
    expect(displaces('Co2', 'Cs2')).toBe(false);
    expect(displaces('IHT', 'IM')).toBe(true);
    expect(displaces('IHT', 'ID')).toBe(true);
    expect(displaces('IM', 'IHT')).toBe(false);
    expect(displaces('IHT', 'IA')).toBe(false);
  });

  it('a larger lot absorbs lower buildings of its own type or of a type it displaces, never a richer one', () => {
    const state = blankGame();
    const r2 = stampBuilding(state, { x: 2, y: 10, kind: 'R', developer: 'R2', stage: 3 });
    const at = (developer: DeveloperType, stage: number, extra = {}) =>
      stampBuilding(state, { x: 10 + stage, y: 12 + DEVELOPER_TYPES.indexOf(developer), kind: 'R', developer, stage: stage as 1, ...extra });
    expect(mayAbsorb(r2, at('R1', 2), 4)).toBe(true); // poorer and lower
    expect(mayAbsorb(r2, at('R2', 3), 4)).toBe(true); // its own type, lower
    expect(mayAbsorb(r2, at('R2', 4), 4)).toBe(false); // not lower
    expect(mayAbsorb(r2, at('R3', 1), 4)).toBe(false); // richer
    expect(mayAbsorb(r2, at('R1', 1, { x: 20, y: 20, state: 'construction' }), 4)).toBe(false);
    expect(mayAbsorb(r2, at('R3', 2, { x: 22, y: 20, state: 'abandoned' }), 4)).toBe(true); // empty
  });

  it('a building may grow into a richer type that displaces its own, drawn by demand (P5-03)', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    place(state, 'water_pump', 22, 3);
    zoneRect(state, 'R', 3, 5, 2, 2);
    const house = lot(state, 3, 5, { stage: 3, w: 2, h: 2, developer: 'R1' });
    wire(state);
    setDesirability(state, 90, 3, 5);
    pinTypeDemand(state, { R1: 0, R2: 600, R3: 300 });
    // R§ itself wants nothing: the richer types that displace it may still rebuild it a stage up.
    expect(planUpgrade(state, house).candidates).toEqual([
      { type: 'R2', weight: 600 },
      { type: 'R3', weight: 300 },
    ]);
    expect(pickType(planUpgrade(state, house).candidates, 0.5)).toBe('R2');
    expect(pickType(planUpgrade(state, house).candidates, 0.7)).toBe('R3');
  });
});

describe('wealth decline (GAME_DESIGN proto-5 §2, BALANCE §9 P)', () => {
  it('one level down: homes and shops, offices to offices, industry IHT → IM → ID; none for the poorest', () => {
    expect(['R3', 'R2', 'Cs3', 'Cs2', 'Co3', 'IHT', 'IM'].map((t) => poorerType(t as DeveloperType))).toEqual(['R2', 'R1', 'Cs2', 'Cs1', 'Co2', 'IM', 'ID']);
    for (const t of ['R1', 'Cs1', 'Co2', 'IA', 'ID'] as const) expect(poorerType(t), t).toBeNull();
    expect(maxDeclined('R1')).toBe(2);
    expect(maxDeclined('R2')).toBe(1);
    expect(maxDeclined('R3')).toBe(0);
    expect(maxDeclined('ID')).toBe(2);
  });

  it('a poorer type takes over a home its own type likes less than 50: +40 % capacity, −25 % value a level', () => {
    const state = blankGame();
    zoneRect(state, 'R', 3, 5, 2, 2);
    const house = lot(state, 3, 5, { stage: 3, w: 2, h: 2, developer: 'R3' }) as ZoneBuilding;
    setDesirability(state, 60, 3, 5);
    expect(declineType(state, house)).toBeNull(); // liked
    setDesirability(state, 40, 3, 5);
    // Until P5-05 every type of a zone reads the zone's desirability (P5-D17): no poorer type likes it either.
    expect(declineType(state, house)).toBeNull();
    const before = capacityOf(house);
    declineBuilding(state, newContext(), house, 'R2');
    expect(house).toMatchObject({ developer: 'R2', declined: 1, stage: 3 });
    expect(capacityOf(house)).toBe(Math.round(before * 1.4));
    expect(BALANCE.wealthTaxes.wealthDecline).toBe(0.75);
  });
});

describe('occupancy (AP-55)', () => {
  it('proportional to desirability, full from 80; under 30 % (below 24) the building empties', () => {
    expect(occupancyShare(80)).toBe(1);
    expect(occupancyShare(120)).toBe(1);
    expect(occupancyShare(60)).toBe(0.75);
    expect(occupancyShare(0)).toBe(0);
    expect(tooEmpty(24)).toBe(false);
    expect(tooEmpty(23)).toBe(true);
  });

  it('a new building does not empty for 90 days; then one under 30 % is abandoned', () => {
    const state = blankGame();
    openStages(state);
    place(state, 'coal_plant', 24, 5);
    zoneRect(state, 'R', 3, 5, 1, 2);
    const house = lot(state, 3, 5, { w: 1, h: 2, developer: 'R1' });
    wire(state);
    pinTypeDemand(state, { R1: 500 });
    const systems = SYSTEMS.filter((s) => s.name === 'growth');
    const days = (n: number): void => {
      for (let d = 0; d < n; d++) {
        setDesirability(state, 10, 3, 5, 1, 2);
        stepTick(state, [], systems);
      }
    };
    days(BALANCE.occupancy.newGraceDays - 1);
    expect(house.state).toBe('active');
    days(60);
    expect(house).toMatchObject({ state: 'abandoned', abandonCause: 'decline' });
    // Wanted and liked again, it is filled before it would be cleared (C01 p. 119).
    for (let d = 0; d < 360 && house.state === 'abandoned'; d++) {
      setDesirability(state, 80, 3, 5, 1, 2);
      stepTick(state, [], systems);
    }
    expect(state.buildingIndex.get(house.id)).toMatchObject({ state: 'active', abandonCause: 'none' });
  });
});

describe('the choice of a type', () => {
  it('only types with positive demand, chance ∝ demand (research 03, C01 p. 117)', () => {
    const c = [
      { type: 'R1' as const, weight: 300 },
      { type: 'R2' as const, weight: 100 },
    ];
    expect(pickType(c, 0)).toBe('R1');
    expect(pickType(c, 0.749)).toBe('R1');
    expect(pickType(c, 0.75)).toBe('R2');
    expect(pickType([], 0.5)).toBeNull();
    let r1 = 0;
    for (let k = 0; k < 1000; k++) if (pickType(c, k / 1000) === 'R1') r1 += 1;
    expect(r1).toBe(750);
  });
});

describe('high tech needs educated residents (GAME_DESIGN proto-5 §2, §5)', () => {
  /** Homes of medium wealth by the highway, an industrial block, power and water; schools if asked; four years. */
  function town(schools: boolean) {
    const state = blankGame();
    state.options.localFires = false;
    place(state, 'gas_plant', 27, 5);
    stampPlaceable(state, 'water_pump', 26, 3);
    for (let x = 1; x < 24; x++) for (let y = 5; y < 8; y++) stampBuilding(state, { x, y, kind: 'R', developer: 'R2', stage: 2 });
    roadColumn(state, 24, 5, 18); // a street from the highway: access, and a pipe under it
    zoneRect(state, 'I', 16, 9, 8, 9, 'medium');
    if (schools) {
      stampPlaceable(state, 'primary_school', 2, 1);
      stampPlaceable(state, 'secondary_school', 12, 1);
    }
    wire(state);
    for (let m = 0; m < 48 * BALANCE.time.daysPerMonth; m++) stepTick(state, []);
    return state;
  }

  it('without schools no IHT is built; with two schools it is', { timeout: 60_000 }, () => {
    const plain = town(false);
    const schooled = town(true);
    const iht = (s: ReturnType<typeof town>) => zoneBuildings(s).filter((b) => b.developer === 'IHT').length;
    expect(plain.economy.typeDemand.IHT).toBeLessThanOrEqual(0);
    expect(iht(plain)).toBe(0);
    expect(schooled.economy.typeDemand.IHT).toBeGreaterThan(0);
    expect(iht(schooled)).toBeGreaterThan(0);
  });
});
