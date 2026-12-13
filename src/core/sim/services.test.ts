import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { defaultKindOf, placeableSpec, producesFor } from '../config/civic.ts';
import { allocationIssue } from '../contracts.ts';
import { hashState } from '../hash.ts';
import type { Command } from '../rules/commands.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlant, wire } from '../rules/test-helpers.ts';
import { createNewGame, type GameState } from '../state.ts';
import { ALLOCATED_SERVICES, SERVICE_KINDS, type CivicKind, type ServiceKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { operatingExpenses, upkeepAtFunding } from './finance.ts';
import { completeConstructions } from './growth.ts';
import { parkStatus, type ParkBuilding } from './parks.ts';
import { coverageField } from './coverage-field.ts';
import { allocate, allocationGrade, facilityGrade, type AllocationConsumer } from './service-allocation.ts';
import {
  allocateService,
  allocateServices,
  allocationFacility,
  cityCoverage,
  facilityShortages,
  facilityStatus,
  fireCoverage,
  fireShare,
  policeCoverage,
  policeShare,
  serviceCoverage,
  serviceDemandOf,
  serviceGrade,
  servicePlaces,
  serviceRadius,
} from './services.ts';
import { capacityOf } from './stages.ts';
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

/** A block of flats: a stage-6 R on a 2×2 (stamped), 140 residents (AP-47). */
const FLATS = { kind: 'R', w: 2, h: 2, stage: 6 } as const;
/** Pupils of one block of flats: round(140 · 0.18) = 25. */
const PUPILS_BIG = Math.round(capacityOf(FLATS) * BALANCE.places.demand.education.R);
/** Residents of a stage-1 house on one tile. */
const ONE = (kind: 'R' | 'C' | 'I'): number => capacityOf({ kind, stage: 1, w: 1, h: 1 });

/**
 * The quarter of the 0/50/100% comparison: a primary school (2×2, centre (3, ROW + 1)) at x 2..3 under the
 * highway and seven 2×2 blocks of flats whose centres are 2..14 tiles from its centre (7 · 25 = 175 pupils, the
 * school takes 500), plus one 26 tiles away — beyond its radius of 24. Power and water cover everything.
 */
function schoolQuarter(): { state: GameState; school: Building; near: Building[]; far: Building } {
  const state = poweredTown();
  const school = service(state, 'primary_school', 2, ROW);
  const near = [4, 6, 8, 10, 12, 14, 16].map((x) => stampBuilding(state, { ...FLATS, x, y: ROW }));
  const far = stampBuilding(state, { ...FLATS, x: 28, y: ROW });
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

  it('status: the first reason wins — construction, no road, no power, no water, unfunded (what the catalog needs)', () => {
    const state = blankGame();
    // The recycling centre needs a road and power (P3-09: water it draws when it can); the services need none.
    const site = service(state, 'recycling_center', 2, ROW, { state: 'construction', readyAt: 60 });
    const remote = service(state, 'recycling_center', 2, 20); // no road within reach
    const dark = service(state, 'recycling_center', 6, ROW);
    expect([site, remote, dark].map((b) => facilityStatus(state, b))).toEqual(['construction', 'no_road', 'no_power']);
    expect(facilityShortages(state, dark)).toEqual([]); // stopped: its status says why
    stampPlant(state);
    wire(state); // P4-01: a line from the plant to the centre
    expect(facilityStatus(state, dark)).toBe('working');
    expect(facilityShortages(state, dark)).toEqual(['no_water']);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    recomputeUtilities(state);
    expect(facilityStatus(state, dark)).toBe('working');
    expect(facilityShortages(state, dark)).toEqual([]);
    run(state, { type: 'setFunding', department: 'waste', level: 0 });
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
    const at = (kind: 'R' | 'C' | 'I', level: number, big = false): Building =>
      ({ kind, stage: level, w: big ? 2 : 1, h: big ? 2 : 1, state: 'active' }) as Building;
    // Education, health (police and fire have no places since P3-05, P3-06).
    expect(ALLOCATED_SERVICES).toEqual(['education', 'health']);
    // Pupils 0.18 and patients one in 8 a resident (AP-22), of the capacity (AP-47): a house of 6 — 6 · 0.18 = 1.08,
    // 6 / 8 = 0.75; a block of flats of 140 — 140 · 0.18 = 25.2, 140 / 8 = 17.5.
    expect(capacityOf(at('R', 1))).toBe(6);
    expect(capacityOf(at('R', 6, true))).toBe(140);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('R', 1), s))).toEqual([1, 1]);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('R', 6, true), s))).toEqual([25, 18]);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('C', 2), s))).toEqual([0, 0]);
    expect(ALLOCATED_SERVICES.map((s) => serviceDemandOf(at('I', 3, true), s))).toEqual([0, 0]);
    expect(serviceDemandOf({ ...at('R', 3), state: 'construction' }, 'health')).toBe(0);
    expect(serviceDemandOf({ ...at('R', 3), state: 'abandoned' }, 'education')).toBe(0);
    expect(serviceDemandOf({ kind: 'primary_school', stage: 1, w: 2, h: 2, state: 'active' }, 'health')).toBe(0);
  });
});

describe('allocation in the city', () => {
  it('funding 0/50/100% changes places, radius, who is served and upkeep — by the shared formulas', () => {
    const { state, near, far } = schoolQuarter();
    const nominal = placeableSpec('primary_school').places;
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
      [50, nominal / 2, 6 * PUPILS_BIG, upkeepAtFunding(full, 50)],
      [0, 0, 0, upkeepAtFunding(full, 0)],
    ]);
    // 400 at 100% (SC4 Elementary School), proportional to funding: nothing at 0% (P3-02).
    expect(rows.map((r) => r.upkeep)).toEqual([400, 200, 0]);
    // 100%: everyone within 24 tiles is served; the far house is out of range whatever the funding.
    expect(rows[0]!.gaps).toEqual([...Array(7).fill('none'), 'out_of_range']);
    // 50%: the buses reach 12 tiles (AP-17): the six nearest are served, the seventh (14 tiles) is out of reach.
    expect(rows[1]!.gaps).toEqual([...Array(6).fill('none'), 'out_of_range', 'out_of_range']);
    // 0%: the school stands unfunded — a different cause than a shortage of places; it would reach 24 tiles.
    expect(rows[2]!.gaps).toEqual([...Array(7).fill('not_working'), 'out_of_range']);

    run(state, setFunding('education', 50));
    const half = allocateService(state, 'education');
    expect(half.consumers.find((c) => c.id === near[6]!.id)).toMatchObject({ served: 0, gap: 'out_of_range' });
    expect(half.consumers.find((c) => c.id === far.id)).toMatchObject({ served: 0, gap: 'out_of_range' });
    expect(cityCoverage(half)).toBe((6 * PUPILS_BIG) / (8 * PUPILS_BIG));
  });

  it('two schools share one quarter without anyone going over 100%', () => {
    const { state, near } = schoolQuarter();
    // A second school below the row of houses (centre (11, ROW + 3)); at 25 %: 125 places and 6 tiles each. Its staff
    // at 15 % (75 places) leave it short of the four blocks it is nearest to (4 · 25 = 100 pupils).
    const second = service(state, 'primary_school', 10, ROW + 2);
    run(state, setFunding('education', 25));
    run(state, { type: 'setBuildingFunding', id: second.id, funding: 15 });
    const a = allocateService(state, 'education');
    expect(allocationIssue(a)).toBeNull();
    // The first reaches the blocks 2 and 4 tiles away first; the second those at x 6..14 and fills up first.
    expect(a.facilities.map((f) => [f.places, f.effective, f.served, f.users])).toEqual([
      [125, 125, 50, 50],
      [75, 75, 75, 100],
    ]);
    expect(a.served).toBe(125);
    expect(a.consumers.find((c) => c.id === near[5]!.id)).toMatchObject({ served: 0, gap: 'over_capacity' });
    for (const c of a.consumers) expect(c.served).toBeLessThanOrEqual(c.demand);
    expect(second.id).toBe(a.facilities[1]!.id);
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
    wire(state);
    expect(facilityShortages(state, dark)).toEqual([]);
    expect(consumptionOf(dark, 'power')).toBe(placeableSpec('police_post').powerUse);
    expect(consumptionOf(dark, 'power')).toBeGreaterThan(0);
    // Funding 0 % stops it; a site is being built; a recycling centre without power is stopped, not short.
    run(state, setFunding('police', 0));
    expect(facilityStatus(state, dark)).toBe('unfunded');
    const site = service(state, 'police_headquarters', 10, ROW, { state: 'construction', readyAt: 60 });
    expect(facilityStatus(state, site)).toBe('construction');
    expect(facilityShortages(state, site)).toEqual([]);
    const recycling = service(state, 'recycling_center', 14, 20);
    expect(facilityShortages(state, recycling)).toEqual([]);
  });

  it('is not allocated; its coverage is the share of residents at full strength (≥ 100)', () => {
    const state = poweredTown();
    // A small station at x 2..4: strength 200 at its centre (3.5, ROW + 1), 0 at 24 tiles.
    service(state, 'police_station', 2, ROW);
    const near = stampBuilding(state, { kind: 'R', x: 6, y: ROW, stage: 1 }); // 3 tiles: ≈ 175
    const mid = stampBuilding(state, { kind: 'R', x: 22, y: ROW, stage: 1 }); // 19 tiles: ≈ 42
    const far = stampBuilding(state, { kind: 'R', x: 29, y: ROW, stage: 1 }); // 26 tiles: none
    expect(Object.keys(allocateServices(state))).not.toContain('police');
    const residents = ONE('R');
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
    wire(state);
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
    stampBuilding(state, { kind: 'R', x: 6, y: ROW, stage: 1 }); // ≈ 4 tiles: ≈ 175
    stampBuilding(state, { kind: 'C', x: 22, y: ROW, stage: 1 }); // ≈ 20 tiles: ≈ 76
    stampBuilding(state, { kind: 'I', x: 29, y: ROW, stage: 1 }); // 27 tiles: none
    expect(Object.keys(allocateServices(state))).not.toContain('fire');
    const c = fireCoverage(state);
    expect(c).toEqual({ buildings: 3, reached: 2, covered: 2, people: ONE('R') + ONE('C') + ONE('I'), coveredPeople: ONE('R') + ONE('C') });
    expect(fireShare(c)).toBeCloseTo(2 / 3, 10);
    expect(serviceCoverage(state, 'fire')).toBe(fireShare(c));
    expect(fireShare(fireCoverage(blankGame()))).toBe(1);
  });
});

describe('schools and health (P3-07, GAME_DESIGN proto-3 §12)', () => {
  const home = (id: number, x: number, y: number, size: 1 | 2, demand = 10): AllocationConsumer => ({ id, x, y, w: size, h: size, demand, road: true });

  it('a primary school gives 500 places within 24 tiles, a medical centre 3 000 within 37 — from the centre of the footprint', () => {
    const state = blankGame();
    const school = allocationFacility(state, service(state, 'primary_school', 2, 10)); // centre (3, 11)
    expect(school).toMatchObject({ status: 'working', nominal: 500, places: 500, effective: 500, radius: 24 });
    const centre = allocationFacility(state, service(state, 'medical_center', 2, 20)); // centre (3.5, 21.5)
    expect(centre).toMatchObject({ status: 'working', nominal: 3000, places: 3000, effective: 3000, radius: 37 });
    // 2×2 homes centred (27, 11) and (28, 11): 24 and 25 tiles from the school's centre — flat inside, nothing
    // beyond; one next to it takes 490 of the 500 places first.
    const b = allocate('education', [school], [home(1, 26, 10, 2), home(2, 27, 10, 2), home(3, 3, 11, 2, 490)]);
    expect(b.consumers.map((c) => [c.served, c.gap])).toEqual([
      [10, 'none'],
      [0, 'out_of_range'],
      [490, 'none'],
    ]);
    // 1×1 homes centred (40.5, 21.5) and (41.5, 21.5): 37 and 38 tiles from the medical centre's.
    const m = allocate('health', [centre], [home(1, 40, 21, 1, 3000), home(2, 41, 21, 1, 5)]);
    expect(m.consumers.map((c) => [c.served, c.gap])).toEqual([
      [3000, 'none'],
      [0, 'out_of_range'],
    ]);
  });

  it('two schools are one service and a clinic and a medical centre another: one demand each, never above 100 %', () => {
    const { state } = schoolQuarter();
    service(state, 'secondary_school', 20, ROW + 3);
    service(state, 'clinic', 2, ROW + 3);
    service(state, 'medical_center', 6, ROW + 3);
    const all = allocateServices(state);
    expect(all.education.facilities.map((f) => f.nominal)).toEqual([500, 750]);
    expect(all.health.facilities.map((f) => f.nominal)).toEqual([500, 3000]);
    for (const s of ALLOCATED_SERVICES) {
      expect(allocationIssue(all[s])).toBeNull();
      for (const c of all[s].consumers) expect(c.coverage).toBeLessThanOrEqual(1);
      expect(cityCoverage(all[s])).toBe(1);
    }
  });

  it('funding (AP-17): staff 50 % halves the places, buses or ambulances 50 % halve the radius; above 100 % little more', () => {
    expect(servicePlaces('primary_school', 50)).toBe(250);
    expect(servicePlaces('primary_school', 110)).toBe(546); // +9.4 %
    expect(servicePlaces('primary_school', 120)).toBe(550); // +10 %
    expect(servicePlaces('medical_center', 50)).toBe(1500);
    expect(servicePlaces('clinic', 100, BALANCE.strikes.efficiency)).toBe(100); // a strike leaves 20 %
    expect(servicePlaces('police_station', 100)).toBe(0);
    expect(serviceRadius('primary_school', 50)).toBe(12);
    expect(serviceRadius('medical_center', 50)).toBe(18.5);
    expect(serviceRadius('clinic', 120)).toBeCloseTo(26.4, 6);
    expect(serviceRadius('fire_station', 100)).toBe(0);

    const state = blankGame();
    const b = service(state, 'primary_school', 2, 10);
    run(state, { type: 'setBuildingFunding', id: b.id, fleetFunding: 50 });
    expect(allocationFacility(state, b)).toMatchObject({ places: 500, effective: 500, radius: 12 });
    run(state, { type: 'setBuildingFunding', id: b.id, funding: 50, fleetFunding: 100 });
    expect(allocationFacility(state, b)).toMatchObject({ places: 250, effective: 250, radius: 24 });
  });

  it('works without a road, power and water, and shows what it lacks; only construction and 0 % stop it', () => {
    const state = blankGame({ highwayRow: null });
    const school = service(state, 'primary_school', 2, 10);
    const clinic = service(state, 'clinic', 20, 10);
    for (const x of [5, 7, 9]) stampBuilding(state, { kind: 'R', x, y: 10, stage: 2 });
    for (const b of [school, clinic]) {
      expect(facilityStatus(state, b)).toBe('working');
      expect(facilityShortages(state, b)).toEqual(['no_road', 'no_power', 'no_water']);
      expect(consumptionOf(b, 'power')).toBeGreaterThan(0); // it draws power and water once the networks give them
    }
    // The school teaches; the homes have no road themselves, so they get nobody (a rule of the homes, not the school).
    const a = allocateService(state, 'education');
    expect(a.facilities[0]).toMatchObject({ status: 'working', effective: 500 });
    expect(a.consumers.map((c) => c.gap)).toEqual(['no_road', 'no_road', 'no_road']);
    const withRoad = blankGame(); // highway on row 4: the homes on row 5 have a road, the school on row 20 none
    const far = service(withRoad, 'primary_school', 2, 20);
    for (const x of [5, 7, 9]) stampBuilding(withRoad, { kind: 'R', x, y: ROW, stage: 2 });
    expect(facilityShortages(withRoad, far)).toEqual(['no_road', 'no_power', 'no_water']);
    const served = allocateService(withRoad, 'education');
    expect(served.consumers.map((c) => c.gap)).toEqual(['none', 'none', 'none']);
    expect(served.served).toBe(3 * serviceDemandOf({ kind: 'R', stage: 2, w: 1, h: 1, state: 'active' }, 'education'));
    // Construction and 0 % funding stop it; the stopped one reaches its catalog radius (who it would serve).
    run(withRoad, { type: 'setBuildingFunding', id: far.id, funding: 0 });
    expect(facilityStatus(withRoad, far)).toBe('unfunded');
    expect(allocationFacility(withRoad, far)).toMatchObject({ places: 0, effective: 0, radius: 24 });
    expect(allocateService(withRoad, 'education').consumers.map((c) => c.gap)).toEqual(['not_working', 'not_working', 'not_working']);
    const site = service(withRoad, 'clinic', 20, 20, { state: 'construction', readyAt: 60 });
    expect(facilityStatus(withRoad, site)).toBe('construction');
    expect(facilityShortages(withRoad, site)).toEqual([]);
  });

  it('overcrowded: the grade drops below 5 and coverage falls in proportion; the department grade is what strikes read', () => {
    const { state, school } = schoolQuarter();
    // A dense row more: 7 · 25 + 6 · 25 = 325 pupils within 24 tiles, then fund it at 50 %: 250 places.
    for (const x of [4, 6, 8, 10, 12, 14]) stampBuilding(state, { ...FLATS, x, y: ROW + 2 });
    run(state, { type: 'setBuildingFunding', id: school.id, funding: 50 });
    const a = allocateService(state, 'education');
    const f = a.facilities[0]!;
    expect(f).toMatchObject({ places: 250, effective: 250, served: 250 });
    expect(f.users).toBe(13 * PUPILS_BIG); // 325: everyone in its reach
    expect(facilityGrade(f)).toBeCloseTo((5 * 250) / (13 * PUPILS_BIG), 12);
    const inReach = a.consumers.filter((c) => c.gap !== 'out_of_range').reduce((n, c) => n + c.demand, 0);
    expect(a.served / inReach).toBeCloseTo(facilityGrade(f)! / 5, 12);
    expect(serviceGrade(state, 'education')).toEqual(allocationGrade(a));
    // A strike serves 20 %, but the grade (and so the end of the strike) does not fall with it.
    state.economy.strikes.education = { untilTick: 9999 };
    const onStrike = allocateService(state, 'education');
    expect(onStrike.facilities[0]).toMatchObject({ places: 250, effective: 50, served: 50 });
    expect(allocationGrade(onStrike).grade).toBeCloseTo(allocationGrade(a).grade, 12);
  });
});
