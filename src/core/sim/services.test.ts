import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { defaultKindOf, placeableSpec, producesFor } from '../config/civic.ts';
import { allocationIssue } from '../contracts.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { ALLOCATED_SERVICES, SERVICE_KINDS, type CivicKind, type ServiceKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { operatingExpenses, upkeepAtFunding } from './finance.ts';
import { completeConstructions } from './growth.ts';
import { parkStatus, type ParkBuilding } from './parks.ts';
import { coverageField } from './coverage-field.ts';
import {
  allocateService,
  allocateServices,
  cityCoverage,
  facilityShortages,
  facilityStatus,
  fireCoverage,
  fireShare,
  policeCoverage,
  policeShare,
  serviceCoverage,
  serviceDemandOf,
} from './services.ts';
import { stepTick, type SimSystem } from './tick.ts';
import { consumptionOf, recomputeUtilities } from './utilities.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

const ROW = HIGHWAY_ROW + 1;
const CONSTRUCTION: SimSystem[] = [{ name: 'construction', daily: completeConstructions }];

/** 32×32 town: highway on row 4, a coal plant and a water pump on it at the right edge (in the network). */
function poweredTown(): GameState {
  const state = blankGame();
  stampPlant(state);
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  recomputeUtilities(state);
  return state;
}

function service(state: GameState, kind: CivicKind, x: number, y: number, extra: Partial<Building> = {}): Building {
  const { w, h } = placeableSpec(kind);
  const b = stampBuilding(state, { kind, x, y, w, h, ...extra });
  recomputeUtilities(state);
  return b;
}

/** Pupils of one merged 2×2 R: round(220 · 0.18). */
const PUPILS_BIG = Math.round(BALANCE.buildings.capacity.R.big * BALANCE.services.demand.education.R);

/**
 * The quarter of the 0/50/100% comparison: a primary school (2×2) at x 2..3 under the highway and seven 2×2 houses
 * 1..13 tiles from it (7 · 40 = 280 pupils, the school takes 500), plus one 17 tiles away — beyond its
 * radius of 14. Power and water cover everything.
 */
function schoolQuarter(): { state: GameState; school: Building; near: Building[]; far: Building } {
  const state = poweredTown();
  const school = service(state, 'primary_school', 2, ROW);
  const near = [4, 6, 8, 10, 12, 14, 16].map((x) => stampBuilding(state, { kind: 'R', x, y: ROW, w: 2, h: 2, level: 3 }));
  const far = stampBuilding(state, { kind: 'R', x: 20, y: ROW, w: 2, h: 2, level: 3 });
  recomputeUtilities(state);
  return { state, school, near, far };
}

const setFunding = (department: ServiceKind, level: number): Command => ({ type: 'setFunding', department, level });

describe('the four service buildings (GAME_DESIGN §3.1)', () => {
  it('place on free land as construction sites at the catalog price, then work and draw power and water', () => {
    const state = poweredTown();
    SERVICE_KINDS.forEach((s, k) => {
      const kind = defaultKindOf(s);
      const spec = placeableSpec(kind);
      const { result, spent } = run(state, { type: 'placeBuilding', kind, x: 2 + 4 * k, y: ROW });
      expect(result.ok).toBe(true);
      expect(spent).toBe(spec.cost);
      expect(state.buildings.at(-1)).toMatchObject({ kind, w: spec.w, h: spec.h, state: 'construction', readyAt: state.tick + spec.buildDays });
    });
    const sites = state.buildings.filter((b) => producesFor(b.kind) === null);
    expect(sites.map((b) => facilityStatus(state, b))).toEqual(['construction', 'construction', 'construction', 'construction']);
    // Upkeep is due during construction already.
    const expenses = operatingExpenses(state);
    for (const s of SERVICE_KINDS) expect(expenses[s]).toBe(placeableSpec(defaultKindOf(s)).upkeep);

    while (sites.some((b) => b.state !== 'active')) stepTick(state, [], CONSTRUCTION);
    recomputeUtilities(state);
    for (const b of sites) {
      const spec = placeableSpec(b.kind as CivicKind);
      expect(consumptionOf(b, 'power')).toBe(spec.powerUse);
      expect(consumptionOf(b, 'water')).toBe(spec.waterUse);
      expect(facilityStatus(state, b)).toBe('working');
    }
    expect(state.stats.powerDemand).toBe(placeableSpec('water_pump').powerUse + sites.reduce((sum, b) => sum + placeableSpec(b.kind as CivicKind).powerUse, 0));
  });

  it('bulldozing one costs its demolition price, refunds nothing and ends its service at once', () => {
    const { state, school } = schoolQuarter();
    expect(allocateService(state, 'education').served).toBe(7 * PUPILS_BIG);
    const { result, spent } = run(state, { type: 'bulldoze', rect: { x: school.x, y: school.y, w: 1, h: 1 } });
    expect(result.ok).toBe(true);
    expect(spent).toBe(placeableSpec('primary_school').demolishCost);
    const after = allocateService(state, 'education');
    expect(after.facilities).toEqual([]);
    expect(after.consumers.map((c) => c.gap)).toEqual(Array(8).fill('out_of_range'));
    expect(operatingExpenses(state).education).toBe(0);
  });

  it('status: the first reason wins — construction, no road, no power, no water, unfunded', () => {
    const state = blankGame();
    const site = service(state, 'clinic', 2, ROW, { state: 'construction', readyAt: 60 });
    const remote = service(state, 'clinic', 2, 20); // no road within reach
    const dark = service(state, 'clinic', 6, ROW);
    expect([site, remote, dark].map((b) => facilityStatus(state, b))).toEqual(['construction', 'no_road', 'no_power']);
    stampPlant(state);
    recomputeUtilities(state);
    expect(facilityStatus(state, dark)).toBe('no_water');
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    expect(facilityStatus(state, dark)).toBe('working');
    run(state, setFunding('health', 0));
    expect(facilityStatus(state, dark)).toBe('unfunded');
    expect(facilityStatus(state, remote)).toBe('no_road'); // the earlier reason still wins
    expect(() => facilityStatus(state, stampBuilding(state, { x: 20, y: 20 }))).toThrow(/not a civic building/);
  });

  it('for parks the status is what parkStatus says', () => {
    const state = blankGame();
    const parks = [
      stampBuilding(state, { kind: 'park', x: 2, y: ROW, state: 'construction', readyAt: 10 }),
      stampBuilding(state, { kind: 'park', x: 4, y: ROW }),
      stampBuilding(state, { kind: 'plaza', x: 6, y: 20, w: 2, h: 2 }),
    ] as ParkBuilding[];
    for (const funding of [100, 0]) {
      applyDepartmentFunding(state, 'parks', funding);
      expect(parks.map((b) => facilityStatus(state, b))).toEqual(parks.map((b) => parkStatus(state, b)));
    }
  });
});

describe('service demand (GAME_DESIGN §3.2)', () => {
  it('whole units from the capacity of active R/C/I; nothing for sites, abandoned and civic buildings', () => {
    const at = (kind: 'R' | 'C' | 'I', level: 1 | 2 | 3, big = false): Building =>
      ({ kind, level, w: big ? 2 : 1, h: big ? 2 : 1, state: 'active' }) as Building;
    // Education, health (police and fire have no places since P3-05, P3-06).
    expect(ALLOCATED_SERVICES).toEqual(['education', 'health']);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('R', 1), s))).toEqual([1, 8]); // 8 · 0.18 = 1.44
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('R', 3, true), s))).toEqual([40, 220]);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('C', 2), s))).toEqual([0, 0]);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('I', 3, true), s))).toEqual([0, 0]);
    expect(serviceDemandOf({ ...at('R', 3), state: 'construction' }, 'health')).toBe(0);
    expect(serviceDemandOf({ ...at('R', 3), state: 'abandoned' }, 'education')).toBe(0);
    expect(serviceDemandOf({ kind: 'primary_school', level: 1, w: 2, h: 2, state: 'active' }, 'health')).toBe(0);
  });
});

describe('allocation in the city', () => {
  it('a facility outside the network or without power or water serves nobody, but its upkeep is due', () => {
    for (const setup of ['no_road', 'no_power', 'no_water'] as const) {
      const state = blankGame();
      if (setup !== 'no_power') stampPlant(state);
      const school = service(state, 'primary_school', 2, setup === 'no_road' ? 20 : ROW);
      stampBuilding(state, { kind: 'R', x: 6, y: setup === 'no_road' ? 20 : ROW });
      stampBuilding(state, { kind: 'R', x: 8, y: ROW });
      recomputeUtilities(state);
      const a = allocateService(state, 'education');
      expect(allocationIssue(a)).toBeNull();
      expect(a.facilities).toEqual([{ id: school.id, status: setup, nominal: placeableSpec('primary_school').capacity, effective: 0, served: 0 }]);
      expect(a.served).toBe(0);
      expect(operatingExpenses(state).education).toBe(placeableSpec('primary_school').upkeep);
    }
  });

  it('funding 0/50/100% changes capacity, who is served and upkeep — by the shared formulas', () => {
    const { state, near, far } = schoolQuarter();
    const nominal = placeableSpec('primary_school').capacity;
    const rows = [100, 50, 0].map((level) => {
      expect(run(state, setFunding('education', level)).result.ok).toBe(true);
      const a = allocateService(state, 'education');
      expect(allocationIssue(a)).toBeNull();
      const gaps = a.consumers.map((c) => c.gap);
      return { level, effective: a.facilities[0]!.effective, served: a.served, upkeep: operatingExpenses(state).education, gaps };
    });
    const full = placeableSpec('primary_school').upkeep;
    expect(rows.map((r) => [r.level, r.effective, r.served, r.upkeep])).toEqual([
      [100, nominal, 7 * PUPILS_BIG, upkeepAtFunding(full, 100)],
      [50, nominal / 2, nominal / 2, upkeepAtFunding(full, 50)],
      [0, 0, 0, upkeepAtFunding(full, 0)],
    ]);
    // 400 at 100% (SC4 Elementary School), proportional to funding: nothing at 0% (P3-02).
    expect(rows.map((r) => r.upkeep)).toEqual([400, 200, 0]);
    // 100%: everyone in reach is served; the far house is out of range whatever the funding.
    expect(rows[0]!.gaps).toEqual([...Array(7).fill('none'), 'out_of_range']);
    // 50%: the six nearest are served, the seventh gets the 10 places left.
    expect(rows[1]!.gaps).toEqual([...Array(6).fill('none'), 'over_capacity', 'out_of_range']);
    // 0%: the school stands unfunded — a different cause than a shortage of places.
    expect(rows[2]!.gaps).toEqual([...Array(7).fill('not_working'), 'out_of_range']);

    run(state, setFunding('education', 50));
    const half = allocateService(state, 'education');
    expect(half.consumers.find((c) => c.id === near[6]!.id)).toMatchObject({ served: nominal / 2 - 6 * PUPILS_BIG, gap: 'over_capacity' });
    expect(half.consumers.find((c) => c.id === far.id)).toMatchObject({ served: 0, gap: 'out_of_range' });
    expect(cityCoverage(half)).toBe(250 / 320);
  });

  it('two schools share one quarter without anyone going over 100%', () => {
    const { state } = schoolQuarter();
    service(state, 'primary_school', 22, ROW); // reaches the far house and part of the quarter
    run(state, setFunding('education', 25)); // 125 places each
    const a = allocateService(state, 'education');
    expect(allocationIssue(a)).toBeNull();
    expect(a.facilities.map((f) => [f.effective, f.served])).toEqual([
      [125, 125],
      [125, 125],
    ]);
    expect(a.served).toBe(250);
    for (const c of a.consumers) expect(c.served).toBeLessThanOrEqual(c.demand);
  });

  it('an empty city: no demand, no facilities, finite numbers, full coverage by definition', () => {
    const state = createNewGame({ seed: 5, size: 32 });
    const all = allocateServices(state);
    expect(Object.keys(all)).toEqual(['education', 'health']);
    for (const s of ALLOCATED_SERVICES) {
      expect(all[s]).toEqual({ service: s, demand: 0, served: 0, facilities: [], consumers: [], reached: [] });
      expect(cityCoverage(all[s])).toBe(1);
    }
    for (const s of SERVICE_KINDS) expect(serviceCoverage(state, s)).toBe(1);
  });

  it('allocating reads the state only: hash and RNG do not move', () => {
    const { state } = schoolQuarter();
    service(state, 'police_station', 24, ROW);
    const before = hashState(state);
    const rng = [...state.rng];
    const once = allocateServices(state);
    expect(allocateServices(state)).toEqual(once);
    for (const s of ALLOCATED_SERVICES) expect(allocationIssue(once[s])).toBeNull();
    policeCoverage(state);
    expect(hashState(state)).toBe(before);
    expect([...state.rng]).toEqual(rng);
  });
});

describe('police without places (P3-05, GAME_DESIGN proto-3 §10)', () => {
  it('works without a road, power and water; its status shows what it lacks, and it still draws them when it can', () => {
    const state = blankGame();
    const remote = service(state, 'police_station', 2, 20); // no road within reach, no network
    const dark = service(state, 'police_post', 6, ROW); // on the road, nothing to draw
    expect([remote, dark].map((b) => facilityStatus(state, b))).toEqual(['working', 'working']);
    expect(facilityShortages(state, remote)).toEqual(['no_road', 'no_power', 'no_water']);
    expect(facilityShortages(state, dark)).toEqual(['no_power', 'no_water']);
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    expect(facilityShortages(state, dark)).toEqual([]);
    expect(consumptionOf(dark, 'power')).toBe(placeableSpec('police_post').powerUse);
    expect(consumptionOf(dark, 'power')).toBeGreaterThan(0);
    // Funding 0 % stops it; a site is being built; a school without power is stopped, not short.
    run(state, setFunding('police', 0));
    expect(facilityStatus(state, dark)).toBe('unfunded');
    const site = service(state, 'police_headquarters', 10, ROW, { state: 'construction', readyAt: 60 });
    expect(facilityStatus(state, site)).toBe('construction');
    expect(facilityShortages(state, site)).toEqual([]);
    const school = service(state, 'primary_school', 14, 20);
    expect(facilityShortages(state, school)).toEqual([]);
  });

  it('is not allocated; its coverage is the share of residents at full strength (≥ 100)', () => {
    const state = poweredTown();
    // A small station at x 2..4: strength 200 at its centre (3.5, ROW + 1), 0 at 24 tiles.
    service(state, 'police_station', 2, ROW);
    const near = stampBuilding(state, { kind: 'R', x: 6, y: ROW, level: 1 }); // 3 tiles: ≈ 175
    const mid = stampBuilding(state, { kind: 'R', x: 22, y: ROW, level: 1 }); // 19 tiles: ≈ 42
    const far = stampBuilding(state, { kind: 'R', x: 29, y: ROW, level: 1 }); // 26 tiles: none
    expect(Object.keys(allocateServices(state))).not.toContain('police');
    const residents = BALANCE.buildings.capacity.R[1];
    const c = policeCoverage(state);
    expect(c).toEqual({ residents: 3 * residents, reached: 2 * residents, protected: residents });
    expect(policeShare(c)).toBeCloseTo(1 / 3, 10);
    expect(serviceCoverage(state, 'police')).toBe(policeShare(c));
    const field = coverageField(state, 'police');
    expect(field.strength[near.y * state.world.width + near.x]).toBeGreaterThan(100);
    expect(field.strength[mid.y * state.world.width + mid.x]).toBeGreaterThan(0);
    expect(field.strength[far.y * state.world.width + far.x]).toBe(0);
  });
});

describe('fire without places (P3-06, GAME_DESIGN proto-3 §11)', () => {
  it('works without power and water, and without a road at 0.8; its status shows what it lacks', () => {
    const state = blankGame();
    const remote = service(state, 'fire_station', 2, 20); // no road within reach, no network
    const dark = service(state, 'fire_station', 6, ROW); // on the road, nothing to draw
    expect([remote, dark].map((b) => facilityStatus(state, b))).toEqual(['working', 'working']);
    expect(facilityShortages(state, remote)).toEqual(['no_road', 'no_power', 'no_water']);
    expect(facilityShortages(state, dark)).toEqual(['no_power', 'no_water']);
    const [far, near] = coverageField(state, 'fire').sources; // in id order: the remote one first
    expect(near).toMatchObject({ id: dark.id, strength: 200, edge: 50, radius: 24 });
    expect(far!.id).toBe(remote.id);
    expect(far!.strength).toBeCloseTo(200 * BALANCE.coverage.noRoad.fire);
    expect(far!.radius).toBeCloseTo(24 * BALANCE.coverage.noRoad.fire);
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    expect(facilityShortages(state, dark)).toEqual([]);
    expect(consumptionOf(dark, 'water')).toBe(placeableSpec('fire_station').waterUse);
    run(state, setFunding('fire', 0));
    expect(facilityStatus(state, dark)).toBe('unfunded');
    expect(coverageField(state, 'fire').sources).toEqual([]);
  });

  it('is not allocated; its coverage is the share of R/C/I in fire cover (strength ≥ 50)', () => {
    const state = poweredTown();
    // A small station at (2, ROW): strength 200 at its centre (2.5, ROW + 1), 50 at 24 tiles, none beyond.
    service(state, 'fire_station', 2, ROW);
    stampBuilding(state, { kind: 'R', x: 6, y: ROW, level: 1 }); // ≈ 4 tiles: ≈ 175
    stampBuilding(state, { kind: 'C', x: 22, y: ROW, level: 1 }); // ≈ 20 tiles: ≈ 76
    stampBuilding(state, { kind: 'I', x: 29, y: ROW, level: 1 }); // 27 tiles: none
    expect(Object.keys(allocateServices(state))).not.toContain('fire');
    const c = fireCoverage(state);
    const cap = BALANCE.buildings.capacity;
    expect(c).toEqual({ buildings: 3, reached: 2, covered: 2, people: cap.R[1] + cap.C[1] + cap.I[1], coveredPeople: cap.R[1] + cap.C[1] });
    expect(fireShare(c)).toBeCloseTo(2 / 3, 10);
    expect(serviceCoverage(state, 'fire')).toBe(fireShare(c));
    expect(fireShare(fireCoverage(blankGame()))).toBe(1);
  });
});
