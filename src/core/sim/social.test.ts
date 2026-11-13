import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import type { CivicKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { allocateServices } from './services.ts';
import {
  cityRisks,
  crimeOf,
  educationTarget,
  fireRiskOf,
  grownIndicators,
  healthTarget,
  mergedIndicators,
  servicesSystem,
  socialMonthly,
  socialSystem,
  stepIndicator,
} from './social.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { recomputeUtilities, utilitiesSystem } from './utilities.ts';

const S = BALANCE.social;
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

/** Houses at 1..9 tiles from a school and a hospital, power and water from the right edge. */
function serviceTown(): { state: GameState; houses: Building[]; pump: Building } {
  const state = blankGame();
  stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
  const pump = stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  civic(state, 'school', 2, ROW);
  civic(state, 'hospital', 2, ROW + 2);
  const houses = [5, 7, 9, 11].map((x) => stampBuilding(state, { kind: 'R', x, y: ROW, level: 3 }));
  recomputeUtilities(state);
  return { state, houses, pump };
}

function isMonotone(values: readonly number[], direction: 1 | -1): boolean {
  return values.every((v, k) => k === 0 || (v - values[k - 1]!) * direction >= 0);
}

describe('targets (GAME_DESIGN §3.3)', () => {
  it('education goes from unserved to served with coverage, whole points', () => {
    expect([0, 0.5, 1].map(educationTarget)).toEqual([S.target.education.unserved, 55, S.target.education.served]);
    expect(educationTarget(1 / 3)).toBe(45);
    expect(educationTarget(-1)).toBe(25);
    expect(educationTarget(2)).toBe(85);
  });

  it('health: coverage, minus pollution, plus extra; never below the floor', () => {
    expect(healthTarget(0, 0)).toBe(45);
    expect(healthTarget(1, 0)).toBe(85);
    expect(healthTarget(1, 100)).toBe(60);
    expect(healthTarget(0, 100)).toBe(20);
    expect(healthTarget(0, 100, -50)).toBe(S.target.health.min);
    expect(healthTarget(0.5, 10, -4.4)).toBe(Math.round(65 - 2.5 - 4.4));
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
    expect(off.at(-1)!).toBeGreaterThanOrEqual(S.target.education.unserved);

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

  it('losing water stops the hospital: health falls towards the unserved target, recovers with a new pump', () => {
    const { state, houses, pump } = serviceTown();
    for (let m = 0; m < 6; m++) closeMonth(state);
    const served = houses[1]!.health;
    expect(served).toBeGreaterThanOrEqual(78);

    closeMonth(state, [{ type: 'bulldoze', rect: { x: pump.x, y: pump.y, w: 1, h: 1 } }]);
    expect(allocateServices(state).health.facilities[0]?.status).toBe('no_water');
    const down: number[] = [served, houses[1]!.health];
    for (let m = 0; m < 5; m++) {
      closeMonth(state);
      down.push(houses[1]!.health);
    }
    expect(isMonotone(down, -1)).toBe(true);
    expect(down.at(-1)!).toBeLessThan(60);
    expect(down.at(-1)!).toBeGreaterThanOrEqual(S.target.health.unserved);

    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    const up: number[] = [down.at(-1)!];
    for (let m = 0; m < 6; m++) {
      closeMonth(state);
      up.push(houses[1]!.health);
    }
    expect(isMonotone(up, 1)).toBe(true);
    expect(up.at(-1)!).toBeGreaterThanOrEqual(78);
  });

  it('only active R records move; sites, abandoned houses, C/I and civic buildings keep their values', () => {
    const { state } = serviceTown();
    const site = stampBuilding(state, { kind: 'R', x: 13, y: ROW, state: 'construction', readyAt: 9999 });
    const ruin = stampBuilding(state, { kind: 'R', x: 15, y: ROW, state: 'abandoned', abandonCause: 'decline' });
    const shop = stampBuilding(state, { kind: 'C', x: 17, y: ROW });
    for (let m = 0; m < 3; m++) closeMonth(state);
    for (const b of [site, ruin, shop, ...state.buildings.filter((x) => x.kind === 'school' || x.kind === 'hospital')]) {
      expect([b.education, b.health]).toEqual([S.neutral.education, S.neutral.health]);
    }
  });

  it('without services housing drifts to the unserved targets; an empty city closes months without errors', () => {
    const state = blankGame();
    const house = stampBuilding(state, { kind: 'R', x: 6, y: ROW });
    for (let m = 0; m < 24; m++) closeMonth(state);
    expect(house.education).toBe(S.target.education.unserved);
    expect(house.health).toBe(S.target.health.unserved);

    const empty = createNewGame({ seed: 3, size: 32 });
    const services = socialMonthly(empty);
    expect(services.police.demand).toBe(0);
    expect(cityRisks(empty, services)).toEqual([]);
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
    cityRisks(state, allocateServices(state));
    expect(hashState(state)).toBe(before);
  });
});

describe('crime and fire risk (GAME_DESIGN §3.3)', () => {
  it('crime: base by zone, plus unemployment, minus police coverage; bounded 0..100', () => {
    expect(crimeOf('R', 0, 0)).toBe(S.crime.base.R);
    expect(crimeOf('I', 0, 0)).toBe(S.crime.base.I);
    expect(crimeOf('R', 1, 0)).toBe(Math.round(25 * (1 - S.crime.policeReduction)));
    expect(crimeOf('R', 0, 0.1)).toBe(25 + 6);
    expect(crimeOf('C', 0.5, 0.2)).toBe(Math.round((30 + 12) * (1 - 0.75 * 0.5)));
    expect(crimeOf('R', 0, 5, 500)).toBe(100);
    expect(crimeOf('R', 9, 0)).toBe(crimeOf('R', 1, 0));
  });

  it('fire risk: base by zone and stage, minus fire coverage; bounded 0..100', () => {
    expect(fireRiskOf('R', 1, 0)).toBe(15);
    expect(fireRiskOf('I', 'big', 0)).toBe(50);
    expect(fireRiskOf('I', 'big', 1)).toBe(25);
    expect(fireRiskOf('C', 3, 0, 20)).toBe(50);
    expect(fireRiskOf('C', 3, 0, 1000)).toBe(100);
  });

  it('in the city: police lowers crime of housing it serves and of shops it reaches; nothing out of reach', () => {
    const state = blankGame();
    stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'police_station', 2, ROW);
    civic(state, 'fire_station', 2, ROW + 2);
    const near = stampBuilding(state, { kind: 'R', x: 6, y: ROW });
    const shop = stampBuilding(state, { kind: 'C', x: 8, y: ROW });
    const farHouse = stampBuilding(state, { kind: 'R', x: 22, y: ROW });
    const farShop = stampBuilding(state, { kind: 'C', x: 24, y: ROW });
    recomputeUtilities(state);
    const risks = new Map(cityRisks(state, allocateServices(state)).map((r) => [r.id, r]));
    expect(risks.get(near.id)!.crime).toBeLessThan(risks.get(farHouse.id)!.crime);
    expect(risks.get(shop.id)!.crime).toBeLessThan(risks.get(farShop.id)!.crime);
    expect(risks.get(farShop.id)!.crime).toBe(crimeOf('C', 0, 0));
    expect(risks.get(near.id)!.fireRisk).toBeLessThan(risks.get(farHouse.id)!.fireRisk);
    expect(risks.get(shop.id)!.fireRisk).toBe(fireRiskOf('C', 1, 1));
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
    const part = (education: number, health: number) => ({ kind: 'R' as const, level: 3 as const, w: 1 as const, h: 1 as const, education, health });
    expect(mergedIndicators([part(80, 90), part(60, 70), part(40, 50), part(20, 31)])).toEqual({ education: 50, health: 60 });
    expect(mergedIndicators([part(100, 100), part(100, 100), part(100, 100), part(100, 100)])).toEqual({ education: 100, health: 100 });
    expect(mergedIndicators([])).toEqual(S.neutral);
    const shop = { ...part(10, 10), kind: 'C' as const };
    expect(mergedIndicators([shop, shop, shop, shop])).toEqual(S.neutral);
  });
});
