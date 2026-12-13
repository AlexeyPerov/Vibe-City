import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import type { CivicKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { coverageField, footprintStrength } from './coverage-field.ts';
import { capacityOf } from './economy.ts';
import { desirabilityTermsAt } from './fields.ts';
import { fireRiskOf, flammabilityOf } from './fires.ts';
import { allocateServices } from './services.ts';
import {
  cityCrime,
  cityRisks,
  criminality,
  educationTarget,
  grownIndicators,
  healthTarget,
  homeCrime,
  mergedIndicators,
  servicesSystem,
  socialMonthly,
  socialSystem,
  stepIndicator,
  suppressedCrime,
  suppression,
  unemploymentCrime,
} from './social.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';
import { waterHealthTerm, waterPollutionAt } from './water-pollution.ts';

const S = BALANCE.social;
const T = BALANCE.places.target;
const ROW = HIGHWAY_ROW + 1;
const DAYS = BALANCE.time.daysPerMonth;

/** The month close of these systems (P2-06): utilities, services and education, health (no growth, no economy). */
const MONTH: SimSystem[] = [utilitiesSystem, servicesSystem, socialSystem];

function closeMonth(state: GameState, commands: Command[] = []): void {
  for (let d = 0; d < DAYS; d++) stepTick(state, d === 0 ? commands : [], MONTH);
}

function civic(state: GameState, kind: CivicKind, x: number, y: number): Building {
  const { w, h } = placeableSpec(kind);
  return stampBuilding(state, { kind, x, y, w, h });
}

/** Houses at 1..9 tiles from a primary school and a clinic, power and water from the right edge. */
function serviceTown(): { state: GameState; houses: Building[]; pump: Building } {
  const state = blankGame();
  stampPlant(state);
  const pump = stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  civic(state, 'primary_school', 2, ROW);
  civic(state, 'clinic', 2, ROW + 2);
  const houses = [5, 7, 9, 11].map((x) => stampBuilding(state, { kind: 'R', x, y: ROW, stage: 3 }));
  recomputeUtilities(state);
  return { state, houses, pump };
}

function isMonotone(values: readonly number[], direction: 1 | -1): boolean {
  return values.every((v, k) => k === 0 || (v - values[k - 1]!) * direction >= 0);
}

describe('targets (GAME_DESIGN §3.3, proto-3 §12, AP-15)', () => {
  it('education goes from unserved to served with coverage, whole points', () => {
    expect([0, 0.5, 1].map(educationTarget)).toEqual([T.education.unserved, 55, T.education.served]);
    expect(educationTarget(1 / 3)).toBe(45);
    expect(educationTarget(-1)).toBe(25);
    expect(educationTarget(2)).toBe(85);
  });

  it('health: coverage, minus 0.1 a point of SC4 air (P3-08, AP-12), plus extra; never below the floor', () => {
    expect(BALANCE.air.healthPer).toBe(-0.1);
    expect(healthTarget(0, 0)).toBe(T.health.unserved);
    expect(healthTarget(1, 0)).toBe(T.health.served);
    expect(healthTarget(1, 200)).toBe(65); // on a coal plant's footprint: −20
    expect(healthTarget(0, 200)).toBe(25);
    expect(healthTarget(0, 200, -50)).toBe(S.target.health.min);
    expect(healthTarget(0.5, 20, -4.4)).toBe(Math.round(65 - 2 - 4.4));
  });

  it('the health ordinances multiply the target before pollution and street waste, never above 100', () => {
    expect(healthTarget(1, 0, 0, 1.1)).toBe(94); // 85 · 1.1 = 93.5
    expect(healthTarget(1, 0, 0, 1.1 * 1.1)).toBe(100); // 102.85, capped
    expect(healthTarget(0, 0, 0, 1.1)).toBe(50); // 49.5: also the share without a clinic (CPR training)
    expect(healthTarget(1, 100, -5, 1.1)).toBe(Math.round(93.5 - 10 - 5));
  });
});

describe('stepIndicator (P2-D13)', () => {
  it('closes `rate` of the gap a month, at least 1, never past the target, within 0..100', () => {
    expect(stepIndicator(40, 85, 0.08)).toBe(44); // 3.6 → 4
    expect(stepIndicator(84, 85, 0.08)).toBe(85); // 0.08 → at least 1
    expect(stepIndicator(85, 85, 0.08)).toBe(85);
    expect(stepIndicator(50, 85, 1)).toBe(85);
    expect(stepIndicator(50, 85, 3)).toBe(85); // never past the target
    expect(stepIndicator(0, 0, 0.5)).toBe(0);
    expect(stepIndicator(100, 100, 0.5)).toBe(100);
    for (let value = 0; value <= 100; value += 7) {
      for (const target of [0, 13, 50, 99, 100]) {
        for (const rate of [0.08, 0.25, 0.5]) {
          const next = stepIndicator(value, target, rate);
          expect(Number.isInteger(next)).toBe(true);
          expect(Math.abs(target - next)).toBeLessThanOrEqual(Math.abs(target - value));
          if (value !== target) expect(next).not.toBe(value);
          // Mirror symmetry: a fall takes the same steps as a rise.
          expect(stepIndicator(100 - value, 100 - target, rate)).toBe(100 - next);
        }
      }
    }
  });

  it('health reacts within months, education within one or two years', () => {
    const run = (start: number, target: number, rate: number, months: number): number[] => {
      const out = [start];
      for (let m = 0; m < months; m++) out.push(stepIndicator(out.at(-1)!, target, rate));
      return out;
    };
    const health = run(S.neutral.health, 85, S.rate.health, 6);
    expect(health[3]).toBeGreaterThanOrEqual(70); // most of the way within 3 months
    const education = run(S.neutral.education, 85, S.rate.education, 24);
    expect(education[12]).toBeGreaterThanOrEqual(65);
    expect(education[12]).toBeLessThan(80);
    expect(education[24]).toBeGreaterThanOrEqual(78);
  });
});

describe('education and health over time in a city', () => {
  it('a school raises education gradually; unfunding lowers it, funding again raises it — within 0..100', () => {
    const { state, houses } = serviceTown();
    const series: number[] = [houses[0]!.education];
    for (let m = 0; m < 18; m++) {
      closeMonth(state);
      series.push(houses[0]!.education);
    }
    expect(series[0]).toBe(S.neutral.education);
    expect(isMonotone(series, 1)).toBe(true);
    expect(series[1]! - series[0]!).toBeLessThanOrEqual(5); // gradual
    expect(series[18]).toBeGreaterThan(70);

    const off: number[] = [series[18]!];
    closeMonth(state, [{ type: 'setFunding', department: 'education', level: 0 }]);
    off.push(houses[0]!.education);
    for (let m = 0; m < 11; m++) {
      closeMonth(state);
      off.push(houses[0]!.education);
    }
    expect(isMonotone(off, -1)).toBe(true);
    expect(off.at(-1)!).toBeLessThan(off[0]!);
    expect(off.at(-1)!).toBeGreaterThanOrEqual(T.education.unserved);

    const on: number[] = [off.at(-1)!];
    closeMonth(state, [{ type: 'setFunding', department: 'education', level: 100 }]);
    on.push(houses[0]!.education);
    for (let m = 0; m < 5; m++) {
      closeMonth(state);
      on.push(houses[0]!.education);
    }
    expect(isMonotone(on, 1)).toBe(true);
    expect(on.at(-1)!).toBeGreaterThan(on[0]!);
    for (const b of houses) {
      expect(b.education).toBeGreaterThanOrEqual(0);
      expect(b.education).toBeLessThanOrEqual(100);
    }
  });

  it('losing water does not stop the clinic (P3-07); unfunding does: health falls towards the unserved target, recovers when funded', () => {
    const { state, houses, pump } = serviceTown();
    for (let m = 0; m < 6; m++) closeMonth(state);
    const served = houses[1]!.health;
    expect(served).toBeGreaterThanOrEqual(78);

    closeMonth(state, [{ type: 'bulldoze', rect: { x: pump.x, y: pump.y, w: 1, h: 1 } }]);
    expect(allocateServices(state).health.facilities[0]?.status).toBe('working');
    expect(houses[1]!.health).toBeGreaterThanOrEqual(served);

    const before = houses[1]!.health;
    closeMonth(state, [{ type: 'setFunding', department: 'health', level: 0 }]);
    expect(allocateServices(state).health.facilities[0]?.status).toBe('unfunded');
    const down: number[] = [before, houses[1]!.health];
    for (let m = 0; m < 5; m++) {
      closeMonth(state);
      down.push(houses[1]!.health);
    }
    expect(isMonotone(down, -1)).toBe(true);
    expect(down.at(-1)!).toBeLessThan(60);
    expect(down.at(-1)!).toBeGreaterThanOrEqual(T.health.unserved);

    const up: number[] = [down.at(-1)!];
    closeMonth(state, [{ type: 'setFunding', department: 'health', level: 100 }]);
    up.push(houses[1]!.health);
    for (let m = 0; m < 5; m++) {
      closeMonth(state);
      up.push(houses[1]!.health);
    }
    expect(isMonotone(up, 1)).toBe(true);
    expect(up.at(-1)!).toBeGreaterThanOrEqual(78);
  });

  it('a health ordinance raises the health homes tend to (cpr_training: ×1.10), from the month it is in force', () => {
    const { state, houses } = serviceTown();
    for (let m = 0; m < 12; m++) closeMonth(state);
    expect(houses[1]!.health).toBe(T.health.served);
    state.economy.ordinances = ['cpr_training'];
    for (let m = 0; m < 12; m++) closeMonth(state);
    // The homes' own water pollution (AP-31, P4-04) takes a fraction of a point off (AP-32).
    const water = waterHealthTerm(waterPollutionAt(state, houses[1]!.x, houses[1]!.y));
    expect(water).toBeLessThan(0);
    expect(houses[1]!.health).toBe(Math.round(T.health.served * 1.1 + water));
    state.economy.ordinances = ['cpr_training', 'free_clinics'];
    for (let m = 0; m < 12; m++) closeMonth(state);
    expect(houses[1]!.health).toBe(100);
  });

  it('only active R records move; sites, abandoned houses, C/I and civic buildings keep their values', () => {
    const { state } = serviceTown();
    const site = stampBuilding(state, { kind: 'R', x: 13, y: ROW, state: 'construction', readyAt: 9999 });
    const ruin = stampBuilding(state, { kind: 'R', x: 15, y: ROW, state: 'abandoned', abandonCause: 'decline' });
    const shop = stampBuilding(state, { kind: 'C', x: 17, y: ROW });
    for (let m = 0; m < 3; m++) closeMonth(state);
    for (const b of [site, ruin, shop, ...state.buildings.filter((x) => x.kind === 'primary_school' || x.kind === 'clinic')]) {
      expect([b.education, b.health]).toEqual([S.neutral.education, S.neutral.health]);
    }
  });

  it('without services housing drifts to the unserved targets; an empty city closes months without errors', () => {
    const state = blankGame();
    const house = stampBuilding(state, { kind: 'R', x: 6, y: ROW });
    for (let m = 0; m < 24; m++) closeMonth(state);
    expect(house.education).toBe(T.education.unserved);
    expect(house.health).toBe(T.health.unserved);

    const empty = createNewGame({ seed: 3, size: 32 });
    const services = socialMonthly(empty);
    expect(services.education.demand).toBe(0);
    expect(cityRisks(empty)).toEqual([]);
    expect(cityCrime(empty).byId.size).toBe(0);
  });

  it('is deterministic: the same city and commands give the same hash; allocation alone changes nothing', () => {
    const play = (): string => {
      const { state } = serviceTown();
      for (let m = 0; m < 4; m++) closeMonth(state, m === 2 ? [{ type: 'setFunding', department: 'health', level: 35 }] : []);
      return hashState(state);
    };
    expect(play()).toBe(play());
    const { state } = serviceTown();
    const before = hashState(state);
    allocateServices(state);
    cityRisks(state);
    expect(hashState(state)).toBe(before);
  });
});

describe('crime and fire risk (GAME_DESIGN §3.3)', () => {
  it('fire risk (P3-06): flammability on the 0–255 scale, times the fires the strength would not put out; bounded 0..100', () => {
    expect(fireRiskOf(45, 0)).toBe(18);
    expect(fireRiskOf(80, 0)).toBe(31);
    expect(fireRiskOf(80, 100)).toBe(2);
    expect(fireRiskOf(255, 0)).toBe(100);
    expect(fireRiskOf(400, 0)).toBe(100);
    expect(fireRiskOf(0, 0)).toBe(0);
  });

  it('in the city: a fire station lowers the fire risk of what its field reaches, more near it', () => {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'fire_station', 2, ROW + 2);
    const near = stampBuilding(state, { kind: 'R', x: 6, y: ROW });
    const shop = stampBuilding(state, { kind: 'C', x: 8, y: ROW });
    const farHouse = stampBuilding(state, { kind: 'R', x: 22, y: ROW });
    recomputeUtilities(state);
    const risks = new Map(cityRisks(state).map((r) => [r.id, r]));
    expect(risks.get(near.id)!.fireRisk).toBeLessThan(risks.get(farHouse.id)!.fireRisk);
    expect(risks.get(farHouse.id)!.fireRisk).toBeLessThan(fireRiskOf(45, 0));
    const field = coverageField(state, 'fire');
    expect(risks.get(shop.id)!.fireRisk).toBe(fireRiskOf(flammabilityOf(state, shop), footprintStrength(field, shop)));
  });
});

const CR = BALANCE.crime;

describe('crime bred by homes (P3-05, GAME_DESIGN proto-3 §10, AP-05, AP-06)', () => {
  it('criminality: 15 % at education 0, 11 % at 50, 0 at 100 (the SC4 middle class over EQ 0–200), linear between', () => {
    expect([0, 25, 50, 75, 100].map(criminality)).toEqual([15, 13, 11, 5.5, 0]);
    expect(criminality(-5)).toBe(15);
    expect(criminality(140)).toBe(0);
  });

  it('unemployment adds up to 10 points, reached at a 20 % jobless share', () => {
    expect([0, 0.05, 0.1, 0.2, 0.6, -1].map(unemploymentCrime)).toEqual([0, 2.5, 5, 10, 10, 0]);
  });

  it('a home: criminality plus unemployment, times the ordinances, on the scale 25 % = 100', () => {
    expect(CR.fullScale).toBe(25);
    expect(homeCrime(50, 0)).toBe(44);
    expect(homeCrime(0, 0.2)).toBe(100);
    expect(homeCrime(100, 0)).toBe(0);
    expect(homeCrime(50, 0.1, 0.95 ** 3)).toBeCloseTo(((11 + 5) * 0.95 ** 3 * 100) / 25, 10);
    // Gambling may take it past 100 before the police; the index is capped after.
    expect(homeCrime(0, 0.2, 1.2)).toBeCloseTo(120, 10);
    expect(suppressedCrime(120, 0)).toBe(100);
  });

  it('suppression: linear up to strength 100, never more than 50 %', () => {
    expect([0, -3, 20, 50, 100, 200, 600].map(suppression)).toEqual([0, 0, 0.1, 0.25, 0.5, 0.5, 0.5]);
    for (let s = 0; s <= 1000; s += 7) expect(suppression(s)).toBeLessThanOrEqual(CR.suppression.max);
    // With police a home keeps at least half of its crime (rounded): never more than twice apart.
    for (let raw = 0; raw <= 100; raw += 3) {
      for (const s of [0, 40, 100, 400]) {
        expect(suppressedCrime(raw, s)).toBeGreaterThanOrEqual(Math.floor(raw / 2));
        expect(suppressedCrime(raw, s)).toBeLessThanOrEqual(Math.round(raw));
      }
    }
  });

  /** A town with power and water, unemployment `jobless`. */
  function crimeTown(jobless = 0): GameState {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    state.stats.unemployment = jobless;
    return state;
  }

  it('shops and factories breed none: without homes within 3 tiles their crime is 0', () => {
    const state = crimeTown(0.2);
    const shop = stampBuilding(state, { kind: 'C', x: 6, y: ROW });
    const factory = stampBuilding(state, { kind: 'I', x: 12, y: ROW + 4 });
    const home = stampBuilding(state, { kind: 'R', x: 10, y: ROW, education: 0 }); // 4 tiles from the shop
    const crime = cityCrime(state);
    expect(crime.byId.get(shop.id)).toBe(0);
    expect(crime.byId.get(factory.id)).toBe(0);
    expect(crime.byId.get(home.id)).toBe(100);
  });

  it('next to homes: the mean crime of the homes within 3 tiles, weighted by residents', () => {
    const state = crimeTown();
    const shop = stampBuilding(state, { kind: 'C', x: 10, y: ROW + 4 });
    const small = stampBuilding(state, { kind: 'R', x: 7, y: ROW + 4, stage: 1, education: 0 }); // 3 tiles west
    const big = stampBuilding(state, { kind: 'R', x: 12, y: ROW + 5, stage: 3, education: 50 }); // 2 tiles away
    stampBuilding(state, { kind: 'R', x: 20, y: ROW + 4, stage: 3, education: 100 }); // 10 tiles: not in its district
    const crime = cityCrime(state);
    const [a, b] = [capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 }), capacityOf({ kind: 'R', stage: 3, w: 1, h: 1 })];
    const mean = (homeCrime(0, 0) * a + homeCrime(50, 0) * b) / (a + b);
    expect(crime.raw.get(shop.id)).toBeCloseTo(mean, 10);
    expect(crime.byId.get(shop.id)).toBe(Math.round(mean));
    expect(crime.byId.get(small.id)).toBe(60);
    expect(crime.byId.get(big.id)).toBe(44);
  });

  it('police prevents up to half: homes and shops near a station, less the farther, nothing beyond its radius', () => {
    const state = crimeTown();
    civic(state, 'police_station', 2, ROW); // centre (3.5, ROW + 1), radius 24, needs no power or water
    const near = stampBuilding(state, { kind: 'R', x: 5, y: ROW, education: 40 });
    const shop = stampBuilding(state, { kind: 'C', x: 6, y: ROW });
    const mid = stampBuilding(state, { kind: 'R', x: 18, y: ROW, education: 40 });
    const far = stampBuilding(state, { kind: 'R', x: 29, y: ROW + 6, education: 40 });
    const crime = cityCrime(state);
    const raw = homeCrime(40, 0);
    expect(crime.byId.get(far.id)).toBe(Math.round(raw));
    expect(crime.byId.get(near.id)).toBe(Math.round(raw / 2));
    expect(crime.byId.get(mid.id)).toBeGreaterThan(crime.byId.get(near.id)!);
    expect(crime.byId.get(mid.id)).toBeLessThan(crime.byId.get(far.id)!);
    expect(crime.byId.get(shop.id)).toBeLessThan(Math.round(crime.raw.get(shop.id)!));
    for (const b of [near, mid, far]) expect(crime.byId.get(b.id)! * 2).toBeGreaterThanOrEqual(Math.round(raw) - 1);
    // The risks the city reads are these numbers.
    const risks = new Map(cityRisks(state).map((r) => [r.id, r.crime]));
    for (const b of [near, shop, mid, far]) expect(risks.get(b.id)).toBe(crime.byId.get(b.id));
  });

  it('ordinances multiply it: three against crime ×0.95³, gambling ×1.20', () => {
    const state = crimeTown();
    const home = stampBuilding(state, { kind: 'R', x: 6, y: ROW, education: 20 });
    const before = cityCrime(state).raw.get(home.id)!;
    state.economy.ordinances = ['curfew', 'neighborhood_watch', 'youth_sports'];
    expect(cityCrime(state).raw.get(home.id)).toBeCloseTo(before * 0.95 ** 3, 10);
    state.economy.ordinances = ['gambling'];
    expect(cityCrime(state).raw.get(home.id)).toBeCloseTo(before * 1.2, 10);
  });
});

describe('carrying indicators over (GAME_DESIGN §3.3)', () => {
  it('an upgrade adds neutral newcomers; fewer residents keep the values', () => {
    expect(grownIndicators({ education: 80, health: 70 }, 8, 20)).toEqual({ education: 56, health: 58 });
    expect(grownIndicators({ education: 80, health: 70 }, 20, 8)).toEqual({ education: 80, health: 70 });
    expect(grownIndicators({ education: 80, health: 70 }, 0, 20)).toEqual(S.neutral);
    expect(grownIndicators({ education: 80, health: 70 }, 0, 0)).toEqual({ education: 80, health: 70 });
  });

  it('a merge takes the residents-weighted mean of its parts; nothing from nothing', () => {
    const part = (education: number, health: number) => ({ kind: 'R' as const, stage: 3 as const, w: 1 as const, h: 1 as const, education, health });
    expect(mergedIndicators([part(80, 90), part(60, 70), part(40, 50), part(20, 31)])).toEqual({ education: 50, health: 60 });
    expect(mergedIndicators([part(100, 100), part(100, 100), part(100, 100), part(100, 100)])).toEqual({ education: 100, health: 100 });
    expect(mergedIndicators([])).toEqual(S.neutral);
    const shop = { ...part(10, 10), kind: 'C' as const };
    expect(mergedIndicators([shop, shop, shop, shop])).toEqual(S.neutral);
  });
});

describe('police in a closing city: a paired scenario (P3-05, K08)', () => {
  /** A street of homes with power and water, unemployment 10 %, past the penalty ramp; with or without a police station. */
  function street(police: boolean): { state: GameState; homes: Building[] } {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const homes: Building[] = [];
    for (let x = 2; x < 24; x += 2) homes.push(stampBuilding(state, { kind: 'R', x, y: ROW, stage: 2, education: 30 }));
    if (police) civic(state, 'police_station', 10, ROW + 2);
    recomputeUtilities(state);
    state.stats.unemployment = 0.1;
    state.stats.population = 5000;
    return { state, homes };
  }

  it('the same street over three month closes: police lowers crime at most by half, and the crime term of desirability with it', () => {
    const MONTHLY: SimSystem[] = [utilitiesSystem, servicesSystem, socialSystem];
    const runs = [false, true].map((police) => {
      const { state, homes } = street(police);
      for (let m = 0; m < 3; m++) for (let d = 0; d < DAYS; d++) stepTick(state, [], MONTHLY);
      state.stats.unemployment = 0.1;
      state.stats.population = 5000;
      const crime = cityCrime(state).byId;
      return { state, crimes: homes.map((h) => crime.get(h.id)!), desirability: homes.map((h) => desirabilityTermsAt(state, h.x, h.y).crime) };
    });
    const [without, withPolice] = runs as [(typeof runs)[0], (typeof runs)[0]];
    for (let k = 0; k < without.crimes.length; k++) {
      expect(withPolice.crimes[k]!).toBeLessThan(without.crimes[k]!);
      expect(withPolice.crimes[k]! * 2).toBeGreaterThanOrEqual(without.crimes[k]! - 1);
      expect(withPolice.desirability[k]!).toBeGreaterThan(without.desirability[k]!);
    }
    expect(without.crimes.every((c) => c > 0)).toBe(true);
  });
});
