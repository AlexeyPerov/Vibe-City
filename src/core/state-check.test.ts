import { describe, expect, it } from 'vitest';
import { BALANCE } from './config/balance.ts';
import { placeableSpec } from './config/civic.ts';
import { cloneRng, fork, seedRng } from './rng.ts';
import { demolitionCost } from './rules/cmd-bulldoze.ts';
import { blankGame, HIGHWAY_ROW, newContext, stampBuilding, stampPlaceable, wire } from './rules/test-helpers.ts';
import { getDevelopmentBlockers, growthChance } from './sim/blockers.ts';
import { computeBudget, computeStats } from './sim/economy.ts';
import { recomputeFields } from './sim/fields.ts';
import { evaluateTile } from './sim/growth.ts';
import { roadColumn, zoneRect } from './sim/growth-fixtures.ts';
import { consumptionOf, recomputeUtilities } from './sim/utilities.ts';
import { buildingIssue, fundingIssue, stateIssue } from './state-check.ts';
import { createNewGame, defaultFunding, defaultTaxPeaks, defaultTaxRates, INCIDENT_SALT, isFundingLevel, noStrikes } from './state.ts';
import { DEPARTMENTS, MAX_FOOTPRINT_SIDE, ORDINANCE_IDS, ZoneType } from './types.ts';
import { defaultDeveloperOf, neutralBuildingFields, type Building } from './world/buildings.ts';
import { idx } from './world/world.ts';

describe('a 2×2 civic building is not a zone building (P2-00)', () => {
  /** A city block with a 2×2 R and, beside it, a 2×2 school; the same block without the school. */
  function block(withSchool: boolean) {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, HIGHWAY_ROW + 8);
    zoneRect(state, 'R', 11, HIGHWAY_ROW + 1, 2, 2);
    stampBuilding(state, { kind: 'R', x: 11, y: HIGHWAY_ROW + 1, w: 2, h: 2, stage: 3 });
    stampPlaceable(state, 'coal_plant', 5, HIGHWAY_ROW + 2);
    const school = withSchool ? stampPlaceable(state, 'primary_school', 11, HIGHWAY_ROW + 4) : null;
    wire(state); // P4-01, P4-02: power lines and pipes, not the roads
    recomputeFields(state);
    return { state, school };
  }

  it('adds no residents, jobs or stage counts', () => {
    const plain = computeStats(block(false).state);
    const { state, school } = block(true);
    const stats = computeStats(state);
    expect(stats.population).toBe(plain.population);
    expect([stats.jobsC, stats.jobsI]).toEqual([plain.jobsC, plain.jobsI]);
    expect(stats.buildingsByStage).toEqual(plain.buildingsByStage);
    // P5-02: the 2×2 house is counted at its stage (index 0 = stage 1); the school at none.
    expect(stats.buildingsByStage.R[2]).toBe(1);
    expect(school).not.toBeNull();
  });

  it('draws power and water from the catalog, never from the R/C/I stage tables', () => {
    const { state, school } = block(true);
    const spec = placeableSpec('primary_school');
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
    expect(demolitionCost(school!)).toBe(placeableSpec('primary_school').demolishCost);
    const plain = block(false).state;
    const withSchool = computeBudget(state, computeStats(state)).expenses;
    const without = computeBudget(plain, computeStats(plain)).expenses;
    expect(withSchool).toEqual({ ...without, education: without.education + placeableSpec('primary_school').upkeep });
  });
});

describe('neutral defaults of a new city (P2-00, P3-00)', () => {
  it('full funding, fires on, its own incident stream, no waste, no loans, strikes or ordinances, the tax memory at the default rate', () => {
    const state = createNewGame({ seed: 77, size: 32 });
    expect(state.version).toBe(5);
    expect(state.map).toEqual({ preset: 'flat', waterLevel: 0 });
    expect(state.world.elevation.every((h) => h === 0)).toBe(true);
    expect(state.economy.funding).toEqual(defaultFunding());
    expect(Object.values(state.economy.funding)).toEqual(DEPARTMENTS.map(() => 100));
    expect(state.options).toEqual({ localFires: true });
    expect(createNewGame({ seed: 77, size: 32, localFires: false }).options.localFires).toBe(false);
    expect(state.incidents.rng).toEqual(fork(77, INCIDENT_SALT));
    expect(state.incidents.rng).not.toEqual(seedRng(77));
    expect(state.rng).toEqual(seedRng(77));
    expect(Object.keys(state).sort()).toEqual(
      ['buildingIndex', 'buildings', 'cooldowns', 'economy', 'flags', 'growth', 'incidents', 'map', 'meta', 'nextBuildingId', 'options', 'rng', 'stats', 'tick', 'version', 'waste', 'world'],
    );
    expect(state.waste).toEqual({ street: [], landfill: [] });
    expect(state.economy.loans).toEqual([]);
    expect(state.economy.strikes).toEqual({ police: null, fire: null, education: null, health: null, power: null, water: null, waste: null });
    expect(state.economy.strikes).toEqual(noStrikes());
    expect(state.economy.taxPeak).toEqual(defaultTaxPeaks());
    expect(state.economy.taxPeak.R1).toEqual({ rate: 90, untilTick: 0 });
    expect(state.economy.taxRates).toEqual(defaultTaxRates());
    expect(state.economy.ordinances).toEqual([]);
    expect(stateIssue(state)).toBeNull();
  });

  it('a placed building gets the neutral defaulted fields: funding 100, no fleet change, no output', () => {
    expect(neutralBuildingFields('active')).toMatchObject({ funding: 100, fleetFunding: 100, output: 0 });
  });
});

describe('state checks (P2-00, P3-00)', () => {
  it('funding: six departments, whole percent 0..120 (parks 0..100) in steps of 5', () => {
    for (const ok of [0, 5, 50, 95, 100, 105, 120]) expect(isFundingLevel(ok)).toBe(true);
    for (const bad of [-5, 3, 101, 125, 50.5, Number.NaN, '50', null]) expect(isFundingLevel(bad), String(bad)).toBe(false);
    expect(isFundingLevel(120, 'police')).toBe(true);
    expect(isFundingLevel(100, 'parks')).toBe(true);
    expect(isFundingLevel(105, 'parks')).toBe(false);
    expect(fundingIssue({ ...defaultFunding(), parks: 105 })).toMatch(/parks: expected 0\.\.100/);
    expect(fundingIssue({ ...defaultFunding(), fire: 120 })).toBeNull();
    expect(fundingIssue(defaultFunding())).toBeNull();
    expect(fundingIssue({ ...defaultFunding(), roads: 100 })).toMatch(/roads: not a department/);
    const { waste: _w, ...missing } = defaultFunding();
    expect(fundingIssue(missing)).toMatch(/waste/);
    expect(fundingIssue({ ...defaultFunding(), police: 33 })).toMatch(/police/);
  });

  it('buildings: catalog footprints for placed kinds, R/C/I lots up to 8×8 at a stage of their zone, a farm at 1', () => {
    const base = { id: 1, x: 0, y: 0, variant: 0, state: 'active', readyAt: 0, bornAt: 0, troubleMonths: 0, ...neutralBuildingFields('active') } as const;
    const issue = (b: Partial<Building>) => buildingIssue({ ...base, kind: 'R', w: 1, h: 1, stage: 1, developer: defaultDeveloperOf(b.kind ?? 'R'), ...b } as Building);
    expect(issue({})).toBeNull();
    expect(issue({ kind: 'primary_school', w: 2, h: 2 })).toBeNull();
    expect(issue({ kind: 'park' })).toBeNull();
    expect(issue({ kind: 'police_station', w: 3, h: 2 })).toBeNull();
    expect(issue({ kind: 'coal_plant', w: 4, h: 4 })).toBeNull();
    expect(issue({ kind: 'primary_school' })).toMatch(/primary_school is 2×2/);
    expect(issue({ kind: 'police_station', w: 2, h: 3 })).toMatch(/police_station is 3×2/);
    expect(issue({ kind: 'park', w: 2, h: 2 })).toMatch(/park is 1×1/);
    expect(issue({ kind: 'clinic', w: 2, h: 2, stage: 3 })).toMatch(/stage 1/);
    // P5-02: an R/C/I building stands on a lot of any size up to MAX_FOOTPRINT_SIDE (the 1×1 / 2×2 rule of the merge
    // is gone), at a stage up to its zone's top; a farm (IA) is stage 1.
    expect(issue({ kind: 'C', w: 2, h: 2, stage: 2 })).toBeNull();
    expect(issue({ kind: 'I', w: 2, h: 1 })).toBeNull();
    expect(issue({ kind: 'R', w: 3, h: 3, stage: 3 })).toBeNull();
    expect(issue({ kind: 'R', w: 4, h: 4, stage: BALANCE.stages.max.R })).toBeNull();
    expect(issue({ kind: 'I', w: MAX_FOOTPRINT_SIDE, h: MAX_FOOTPRINT_SIDE, developer: 'IA' })).toBeNull();
    expect(issue({ kind: 'R', w: MAX_FOOTPRINT_SIDE + 1, h: 1 })).toMatch(new RegExp(`at most ${MAX_FOOTPRINT_SIDE}×${MAX_FOOTPRINT_SIDE}`));
    expect(issue({ kind: 'I', w: 4, h: 6, stage: (BALANCE.stages.max.I + 1) as Building['stage'] })).toMatch(new RegExp(`stage 1\\.\\.${BALANCE.stages.max.I}`));
    expect(issue({ kind: 'I', w: 4, h: 4, stage: 2, developer: 'IA' })).toMatch(/a farm has stage 1/);
    expect(issue({ health: 120 })).toMatch(/health/);
    // Proto-5 (P5-00): R/C/I have a developer type of their own zone, every other kind none.
    expect(issue({ developer: 'R3' })).toBeNull();
    expect(issue({ developer: 'Cs2' })).toMatch(/developer: a R building/);
    expect(issue({ developer: 'none' })).toMatch(/developer/);
    expect(issue({ kind: 'I', developer: 'IA' })).toBeNull();
    expect(issue({ kind: 'C', developer: 'Co3' })).toBeNull();
    expect(issue({ kind: 'park', developer: 'R2' })).toMatch(/developer: a park has none/);
    expect(issue({ facing: 4 as Building['facing'] })).toMatch(/facing/);
  });

  it('buildings: own funding only where the kind has it, a fleet only at schools and health, output only at the waste plant', () => {
    const base = { id: 1, x: 0, y: 0, variant: 0, state: 'active', readyAt: 0, bornAt: 0, troubleMonths: 0, stage: 1, ...neutralBuildingFields('active') } as const;
    const at = (kind: Building['kind'], b: Partial<Building> = {}) => {
      const spec = kind === 'R' || kind === 'C' || kind === 'I' ? { w: 1, h: 1 } : placeableSpec(kind);
      return buildingIssue({ ...base, kind, w: spec.w, h: spec.h, developer: defaultDeveloperOf(kind), ...b } as Building);
    };
    for (const funding of [0, 5, 95, 100, 115, 120]) expect(at('police_station', { funding })).toBeNull();
    expect(at('police_station', { funding: 125 })).toMatch(/funding: expected 0\.\.120 in steps of 5/);
    expect(at('police_station', { funding: 33 })).toMatch(/funding/);
    expect(at('coal_plant', { funding: 50 })).toBeNull();
    expect(at('park', { funding: 50 })).toMatch(/park has no funding of its own/);
    expect(at('R', { funding: 0 })).toMatch(/R has no funding of its own/);
    expect(at('water_pump', { funding: 120 })).toMatch(/no funding of its own/);
    expect(at('primary_school', { fleetFunding: 120 })).toBeNull();
    expect(at('clinic', { fleetFunding: 0 })).toBeNull();
    expect(at('police_station', { fleetFunding: 50 })).toMatch(/no buses or ambulances/);
    expect(at('waste_to_energy', { output: 5000 })).toBeNull();
    expect(at('waste_to_energy', { output: 5001 })).toMatch(/output: at most 5000/);
    expect(at('coal_plant', { output: 1 })).toMatch(/makes no output from waste/);
    expect(at('waste_to_energy', { output: -1 })).toMatch(/output: expected a whole number/);
    expect(at('waste_to_energy', { output: 2.5 })).toMatch(/output/);
  });

  it('state: options, incident RNG, waste store, loans, strikes, tax memory and ordinances', () => {
    const fresh = () => createNewGame({ seed: 3, size: 32 });
    const loan = { principal: 10_000, outstanding: 10_000, termMonths: 120, annualRateBp: 850, payment: 123, monthsPaid: 0, takenTick: 0 };
    const broken: [(s: ReturnType<typeof fresh>) => void, RegExp][] = [
      [(s) => (s.economy.funding.parks = 7), /funding\.parks|parks/],
      [(s) => ((s.options as unknown as Record<string, unknown>).localFires = 'yes'), /localFires/],
      [(s) => (s.incidents.rng = [1, 2, 3] as never), /incidents\.rng/],
      [(s) => (s.incidents.rng = [1, 2, 3, -4]), /incidents\.rng/],
      [(s) => (s.waste.street = [{ tile: -1, amount: 1 }]), /state\.waste\.street/],
      [(s) => (s.waste.landfill = [{ tile: 0, stored: 5, remainder: 0 }]), /not a landfill tile/],
      [(s) => (s.world.density[10] = 2), /density: tile 10/],
      [(s) => (s.world.zone[11] = ZoneType.Landfill + 1), /unknown zone/],
      [(s) => (s.economy.loans = null as never), /loans: expected a list/],
      [(s) => (s.economy.loans = Array.from({ length: 11 }, () => ({ ...loan }))), /at most 10 loans/],
      [(s) => (s.economy.loans = Array.from({ length: 10 }, () => ({ ...loan, principal: 205_000, outstanding: 205_000, payment: 2_541 }))), /at most 2000000 owed/],
      [(s) => (s.economy.loans = [{ ...loan, payment: 166 }]), /loans\[0\]\.payment/],
      [(s) => (s.economy.taxRates.R1 = 7.5), /taxRates\.R1/],
      [(s) => (s.economy.taxRates.IM = 201), /taxRates\.IM/],
      [(s) => (s.economy.loans = [{ ...loan, outstanding: 9_000 }]), /loans\[0\]\.outstanding/],
      [(s) => (s.economy.loans = [{ ...loan, extra: 1 } as never]), /loans\[0\]\.extra: unexpected key/],
      [(s) => (s.economy.loans = [{ ...loan, takenTick: 90 }, { ...loan, takenTick: 30 }]), /in the order they were taken/],
      [(s) => (s.economy.strikes = { ...s.economy.strikes, parks: null } as never), /strikes\.parks: unexpected key/],
      [(s) => (s.economy.strikes.fire = { untilTick: -1 }), /strikes\.fire/],
      [(s) => (s.economy.strikes.fire = { untilTick: 30, since: 0 } as never), /strikes\.fire/],
      [(s) => (s.economy.taxPeak.Cs1 = { rate: 201, untilTick: 0 }), /taxPeak\.Cs1\.rate/],
      [(s) => (s.economy.taxPeak.Cs1 = { rate: 9.5, untilTick: 0 }), /taxPeak\.Cs1\.rate/],
      [(s) => (s.economy.taxPeak.IA = { rate: 90, untilTick: -3 }), /taxPeak\.IA\.untilTick/],
      [(s) => (s.economy.ordinances = ['curfew', 'clean_air']), /sorted, each once/],
      [(s) => (s.economy.ordinances = ['curfew', 'curfew']), /sorted, each once/],
      [(s) => (s.economy.ordinances = ['nuclear_free'] as never), /unknown ordinance/],
    ];
    for (const [breakIt, message] of broken) {
      const state = fresh();
      breakIt(state);
      expect(stateIssue(state), message.source).toMatch(message);
    }
    const busy = fresh();
    busy.economy.loans = [{ ...loan, takenTick: 30 }];
    busy.economy.funds += 10_000;
    busy.economy.ledger.loanDraws = 10_000;
    busy.economy.strikes.police = { untilTick: 30 * 18 };
    busy.economy.taxPeak = { ...defaultTaxPeaks(), R1: { rate: 120, untilTick: 90 }, Cs2: { rate: 0, untilTick: 0 }, IHT: { rate: 200, untilTick: 4000 } };
    busy.economy.ordinances = [...ORDINANCE_IDS];
    expect(stateIssue(busy)).toBeNull();
  });
});
