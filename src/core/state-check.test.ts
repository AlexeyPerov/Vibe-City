import { describe, expect, it } from 'vitest';
import { placeableSpec } from './config/civic.ts';
import { cloneRng, fork, seedRng } from './rng.ts';
import { demolitionCost } from './rules/cmd-bulldoze.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding } from './rules/test-helpers.ts';
import { getDevelopmentBlockers, growthChance } from './sim/blockers.ts';
import { computeBudget, computeStats } from './sim/economy.ts';
import { recomputeFields } from './sim/fields.ts';
import { evaluateTile } from './sim/growth.ts';
import { roadColumn, zoneRect } from './sim/growth-fixtures.ts';
import { consumptionOf, recomputeUtilities } from './sim/utilities.ts';
import { buildingIssue, fundingIssue, proto2StateIssue } from './state-check.ts';
import { createNewGame, defaultFunding, INCIDENT_SALT, isFundingLevel, PROTO2_STATE_PATHS, proto2StateDefault } from './state.ts';
import { DEPARTMENTS, ZoneType } from './types.ts';
import { neutralBuildingFields, type Building } from './world/buildings.ts';
import { idx } from './world/world.ts';

describe('a 2×2 civic building is not a zone building (P2-00)', () => {
  /** A city block with a 2×2 R and, beside it, a 2×2 school; the same block without the school. */
  function block(withSchool: boolean) {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, HIGHWAY_ROW + 8);
    zoneRect(state, 'R', 11, HIGHWAY_ROW + 1, 2, 2);
    stampBuilding(state, { kind: 'R', x: 11, y: HIGHWAY_ROW + 1, w: 2, h: 2, level: 3 });
    stampBuilding(state, { kind: 'power_plant', x: 6, y: HIGHWAY_ROW + 2, w: 2, h: 2 });
    const school = withSchool ? stampBuilding(state, { kind: 'school', x: 11, y: HIGHWAY_ROW + 4, w: 2, h: 2 }) : null;
    recomputeUtilities(state);
    recomputeFields(state);
    return { state, school };
  }

  it('adds no residents, jobs or stage counts, and no big stage', () => {
    const plain = computeStats(block(false).state);
    const { state, school } = block(true);
    const stats = computeStats(state);
    expect(stats.population).toBe(plain.population);
    expect([stats.jobsC, stats.jobsI]).toEqual([plain.jobsC, plain.jobsI]);
    expect(stats.buildingsByLevel).toEqual(plain.buildingsByLevel);
    expect(stats.buildingsByLevel.R.big).toBe(1);
    expect(school).not.toBeNull();
  });

  it('draws power and water from the catalog, never from the R/C/I stage tables', () => {
    const { state, school } = block(true);
    const spec = placeableSpec('school');
    expect(consumptionOf(school!, 'power')).toBe(spec.powerUse);
    expect(consumptionOf(school!, 'water')).toBe(spec.waterUse);
    expect(consumptionOf({ ...school!, state: 'construction' }, 'power')).toBe(0);
    // An active school beside the road is one more consumer of the network.
    expect(state.stats.powerDemand - block(false).state.stats.powerDemand).toBe(spec.powerUse);
    expect(state.stats.waterDemand - block(false).state.stats.waterDemand).toBe(spec.waterUse);
  });

  it('does not grow, has no blockers, keeps desirability and the RNG untouched', () => {
    const plain = block(false).state;
    const { state, school } = block(true);
    const i = idx(state.world, school!.x, school!.y);
    const rng = cloneRng(state.rng);
    evaluateTile(state, newContext(), i);
    expect(state.rng).toEqual(rng);
    expect(state.buildings.find((b) => b.id === school!.id)).toEqual(school);
    expect(getDevelopmentBlockers(state, school!.x, school!.y)).toEqual([]);
    expect(growthChance(state, school!.x, school!.y)).toBeNull();
    // Desirability around it is what the block has without it (park and service effects are P2-02/P2-06).
    expect(Array.from(state.world.desirability)).toEqual(Array.from(plain.world.desirability));
  });

  it('is demolished at the catalog price and adds no first-prototype expense line, only its own (P2-03)', () => {
    const { state, school } = block(true);
    expect(demolitionCost(school!)).toBe(placeableSpec('school').demolishCost);
    const plain = block(false).state;
    const withSchool = computeBudget(state, computeStats(state)).expenses;
    const without = computeBudget(plain, computeStats(plain)).expenses;
    expect(withSchool).toEqual({ ...without, education: without.education + placeableSpec('school').upkeep });
  });
});

describe('neutral proto-2 defaults (P2-00)', () => {
  it('a new city: full funding, fires on, its own incident stream, no adaptation, no waste', () => {
    const state = createNewGame({ seed: 77, size: 32 });
    expect(state.economy.funding).toEqual(defaultFunding());
    expect(Object.values(state.economy.funding)).toEqual(DEPARTMENTS.map(() => 100));
    expect(state.options).toEqual({ localFires: true });
    expect(createNewGame({ seed: 77, size: 32, localFires: false }).options.localFires).toBe(false);
    expect(state.incidents.rng).toEqual(fork(77, INCIDENT_SALT));
    expect(state.incidents.rng).not.toEqual(seedRng(77));
    expect(state.rng).toEqual(seedRng(77));
    expect(state.adaptation).toBeNull();
    expect(state.waste).toEqual({ street: [], landfill: [] });
    expect(proto2StateIssue(state)).toBeNull();
    for (const path of PROTO2_STATE_PATHS) {
      let value: unknown = state;
      for (const key of path) value = (value as Record<string, unknown>)[key];
      expect(proto2StateDefault(path, 77, state.economy.funds), path.join('.')).toEqual(value);
    }
  });
});

describe('proto-2 state checks (P2-00)', () => {
  it('funding: six departments, whole percent 0..100 in steps of 5', () => {
    for (const ok of [0, 5, 50, 95, 100]) expect(isFundingLevel(ok)).toBe(true);
    for (const bad of [-5, 3, 101, 105, 50.5, Number.NaN, '50', null]) expect(isFundingLevel(bad), String(bad)).toBe(false);
    expect(fundingIssue(defaultFunding())).toBeNull();
    expect(fundingIssue({ ...defaultFunding(), roads: 100 })).toMatch(/roads: not a department/);
    const { waste: _w, ...missing } = defaultFunding();
    expect(fundingIssue(missing)).toMatch(/waste/);
    expect(fundingIssue({ ...defaultFunding(), police: 33 })).toMatch(/police/);
  });

  it('buildings: catalog footprints for placed kinds, 2×2 R/C/I only at stage 3', () => {
    const base = { id: 1, x: 0, y: 0, variant: 0, state: 'active', readyAt: 0, bornAt: 0, troubleMonths: 0, ...neutralBuildingFields('active') } as const;
    const issue = (b: Partial<Building>) => buildingIssue({ ...base, kind: 'R', w: 1, h: 1, level: 1, ...b } as Building);
    expect(issue({})).toBeNull();
    expect(issue({ kind: 'school', w: 2, h: 2 })).toBeNull();
    expect(issue({ kind: 'park' })).toBeNull();
    expect(issue({ kind: 'school' })).toMatch(/school is 2×2/);
    expect(issue({ kind: 'park', w: 2, h: 2 })).toMatch(/park is 1×1/);
    expect(issue({ kind: 'hospital', w: 2, h: 2, level: 3 })).toMatch(/level 1/);
    expect(issue({ kind: 'C', w: 2, h: 2, level: 2 })).toMatch(/stage 3/);
    expect(issue({ kind: 'I', w: 2, h: 1 })).toMatch(/1×1 or 2×2/);
    expect(issue({ health: 120 })).toMatch(/health/);
  });

  it('state: options, incident RNG, adaptation window and waste store', () => {
    const fresh = () => createNewGame({ seed: 3, size: 32 });
    const broken: [(s: ReturnType<typeof fresh>) => void, RegExp][] = [
      [(s) => (s.economy.funding.parks = 7), /funding\.parks|parks/],
      [(s) => ((s.options as unknown as Record<string, unknown>).localFires = 'yes'), /localFires/],
      [(s) => (s.incidents.rng = [1, 2, 3] as never), /incidents\.rng/],
      [(s) => (s.incidents.rng = [1, 2, 3, -4]), /incidents\.rng/],
      [(s) => (s.adaptation = { startTick: 30, endTick: 30 }), /adaptation/],
      [(s) => (s.adaptation = { startTick: 30, endTick: 750, extra: 1 } as never), /adaptation: expected \{ startTick, endTick \}/],
      [(s) => (s.waste.street = [{ tile: -1, amount: 1 }]), /state\.waste\.street/],
      [(s) => (s.waste.landfill = [{ tile: 0, stored: 5, remainder: 0 }]), /not a landfill tile/],
      [(s) => (s.world.density[10] = 2), /density: tile 10/],
      [(s) => (s.world.zone[11] = ZoneType.Landfill + 1), /unknown zone/],
    ];
    for (const [breakIt, message] of broken) {
      const state = fresh();
      breakIt(state);
      expect(proto2StateIssue(state)).toMatch(message);
    }
    const migrated = fresh();
    migrated.adaptation = { startTick: 3240, endTick: 3240 + 24 * 30 };
    expect(proto2StateIssue(migrated)).toBeNull();
  });
});
