import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../rules/test-helpers.ts';
import { ZoneType } from '../types.ts';
import { setZone } from '../world/density.ts';
import {
  densityLimit,
  diagnosticsContext,
  facilityDiagnostics,
  landfillDiagnostics,
  monthsToEmpty,
  parkDiagnostics,
  shortageView,
  zoneDiagnostics,
} from './diagnostics.ts';
import { civic, troubleTown } from './diagnostics-fixtures.ts';
import { lot, roadColumn } from './growth-fixtures.ts';
import { footprintsDistance } from './service-allocation.ts';
import { allocateServices } from './services.ts';
import { cityRisks, educationTarget } from './social.ts';
import { decomposeLandfills } from './waste.ts';
import { desirabilityTermsAt } from './fields.ts';
import { effectiveCapacity } from './finance.ts';
import { recomputeUtilities } from './utilities.ts';

const W = BALANCE.waste;

describe('zoneDiagnostics (P2-11)', () => {
  it('services, indicators and backlog come from the allocation, the risks and the indicator targets', () => {
    const { state, near, far } = troubleTown();
    const ctx = diagnosticsContext(state);
    const services = allocateServices(state);
    const risks = new Map(cityRisks(state, services).map((r) => [r.id, r]));
    for (const b of [...near, ...far]) {
      const d = zoneDiagnostics(state, ctx, b);
      for (const s of d.services) {
        const c = services[s.service].consumers.find((x) => x.id === b.id)!;
        expect({ demand: s.demand, served: s.served, gap: s.gap }).toEqual({ demand: c.demand, served: c.served, gap: c.gap });
      }
      expect(d.crime).toBe(risks.get(b.id)!.crime);
      expect(d.fireRisk).toBe(risks.get(b.id)!.fireRisk);
      const edu = d.services.find((s) => s.service === 'education')!;
      expect(d.education).toEqual({ value: b.education, target: educationTarget(edu.coverage) });
    }
    // The southern houses: street waste over the harmless backlog, with its penalties.
    const south = zoneDiagnostics(state, ctx, far[0]!);
    expect(south.backlog).toMatchObject({ units: 12, free: W.street.freePerBuilding, reachable: true, desirability: -8, health: -8, fireRisk: 8 });
    expect(south.services.find((s) => s.service === 'police')!.gap).toBe('out_of_range');
  });

  it('a building without demand of a service is "not needed": reached or not, never 100% served', () => {
    const state = blankGame();
    stampBuilding(state, { kind: 'power_plant', x: 28, y: HIGHWAY_ROW - 2, w: 2, h: 2 });
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'police_station', 2, HIGHWAY_ROW + 1);
    const shop = lot(state, 5, HIGHWAY_ROW + 1, { kind: 'C' });
    const far = lot(state, 26, HIGHWAY_ROW + 1, { kind: 'C' });
    recomputeUtilities(state);
    const police = (id: number) => zoneDiagnostics(state, diagnosticsContext(state), state.buildingIndex.get(id)!).services.find((s) => s.service === 'police')!;
    expect(police(shop.id)).toMatchObject({ demand: 0, gap: 'not_needed', reached: true, coverage: 1 });
    expect(police(far.id)).toMatchObject({ demand: 0, gap: 'not_needed', reached: false, coverage: 0 });
    // Shops have no education or health indicators.
    expect(zoneDiagnostics(state, diagnosticsContext(state), shop)).toMatchObject({ education: null, health: null });
  });

  it('density: what the lot allows and whether the building stands above it', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    const low = lot(state, 11, 8, { level: 2, density: 'low' });
    const medium = lot(state, 11, 9, { level: 2, density: 'medium' });
    const high = lot(state, 11, 10, { level: 3, density: 'high' });
    expect(densityLimit(state, low, low)).toEqual({ density: 'low', maxStage: 1, merge: false, above: true });
    expect(densityLimit(state, medium, medium)).toEqual({ density: 'medium', maxStage: 2, merge: false, above: false });
    expect(densityLimit(state, high, high)).toEqual({ density: 'high', maxStage: 3, merge: true, above: false });
    expect(densityLimit(state, { x: 20, y: 20, w: 1, h: 1 })).toMatchObject({ density: 'none', maxStage: 0 });
  });

  it('the shortage factor is the population ramp times the transition', () => {
    const state = blankGame();
    state.stats.population = 3000;
    expect(shortageView(state)).toEqual({ factor: 0.5, ramp: 0.5, adaptation: 1 });
    state.adaptation = { startTick: 0, endTick: 720 };
    state.tick = 180;
    expect(shortageView(state)).toEqual({ factor: 0.125, ramp: 0.5, adaptation: 0.25 });
  });
});

describe('facilityDiagnostics (P2-11)', () => {
  it('status, funding, capacity, what it serves of the demand in its reach, overload', () => {
    const { state, police, school, hospital } = troubleTown();
    const ctx = diagnosticsContext(state);
    const d = facilityDiagnostics(state, ctx, police);
    const spec = placeableSpec('police_station');
    const a = allocateServices(state).police;
    // Independent: the demand of consumers with a road within its radius.
    let demand = 0;
    let unserved = 0;
    for (const c of a.consumers) {
      const b = state.buildingIndex.get(c.id)!;
      if (c.gap === 'no_road' || footprintsDistance(police, b) > spec.radius) continue;
      demand += c.demand;
      unserved += c.demand - c.served;
    }
    expect(d).toMatchObject({
      status: 'working',
      department: 'police',
      funding: 10,
      nominal: spec.capacity,
      effective: effectiveCapacity(spec.capacity, 10),
      served: a.facilities[0]!.served,
      demandInReach: demand,
      unservedInReach: unserved,
      overloaded: true,
      radius: spec.radius,
      upkeepFull: spec.upkeep,
    });
    expect(d.upkeep).toBeLessThan(spec.upkeep);
    expect(facilityDiagnostics(state, ctx, school)).toMatchObject({ status: 'no_road', effective: 0, served: 0, overloaded: false });
    expect(facilityDiagnostics(state, ctx, hospital)).toMatchObject({ status: 'unfunded', funding: 0, effective: 0 });
  });
});

describe('parkDiagnostics (P2-11)', () => {
  it('what a park adds to the homes and shops in reach equals the parks term of desirability', () => {
    const state = blankGame();
    const park = stampBuilding(state, { kind: 'park', x: 10, y: HIGHWAY_ROW + 1 });
    for (let x = 6; x <= 14; x++) lot(state, x, HIGHWAY_ROW + 3, { kind: x < 10 ? 'R' : 'C' });
    const d = parkDiagnostics(state, park);
    expect(d.lots).toBe(9);
    let term = 0;
    let most = 0;
    for (let x = 6; x <= 14; x++) {
      const t = desirabilityTermsAt(state, x, HIGHWAY_ROW + 3).parks;
      term += t;
      most = Math.max(most, t);
    }
    // One park: its own contribution is the whole term.
    expect(d.termMean).toBeCloseTo(term / 9, 9);
    expect(d.ownMean).toBeCloseTo(term / 9, 9);
    expect(d.ownMax).toBeCloseTo(most, 9);
    state.economy.funding.parks = 0;
    expect(parkDiagnostics(state, park)).toMatchObject({ lots: 9, ownMax: 0, termMean: 0 });
  });
});

describe('landfillDiagnostics (P2-11)', () => {
  it('contents, intake and why it stops, decomposition and when the zone can be removed', () => {
    const state = blankGame();
    const i = (HIGHWAY_ROW + 1) * state.world.width + 3;
    const far = 20 * state.world.width + 20;
    setZone(state.world, i, ZoneType.Landfill);
    setZone(state.world, far, ZoneType.Landfill);
    state.waste.landfill = [{ tile: i, stored: 1000, remainder: 0 }];
    const d = landfillDiagnostics(state, i)!;
    expect(d).toMatchObject({
      stored: 1000,
      capacity: W.landfill.capacityPerTile,
      free: W.landfill.capacityPerTile - 1000,
      access: true,
      intakeLimit: W.landfill.intakePerTile,
      intakeStop: null,
      // 1.5% of 1000 is 15 in a month it takes waste; in a month it takes none, the floor of 25 (P2-D30, P2-D41).
      decayTaking: 15,
      decayIdle: W.landfill.decayMinPerTile,
      decayPermille: W.landfill.decayPermille,
      decayMin: W.landfill.decayMinPerTile,
      canDezone: false,
      tiles: 2,
    });
    expect(landfillDiagnostics(state, far)).toMatchObject({ stored: 0, access: false, intakeLimit: 0, intakeStop: 'no_road', canDezone: true, monthsToEmpty: 0 });
    state.economy.funding.waste = 0;
    expect(landfillDiagnostics(state, i)).toMatchObject({ intakeStop: 'unfunded', intakeLimit: 0 });
    expect(landfillDiagnostics(state, 0)).toBeNull();

    // Months to empty: the decomposition of the month step, run until nothing is left.
    const months = d.monthsToEmpty!;
    expect(months).toBe(monthsToEmpty(1000, 0));
    let m = 0;
    while (state.waste.landfill.length > 0) {
      decomposeLandfills(state);
      m += 1;
    }
    expect(m).toBe(months);
  });

  it('a full tile takes nothing; past the horizon the estimate gives up', () => {
    const state = blankGame();
    const i = (HIGHWAY_ROW + 1) * state.world.width + 3;
    setZone(state.world, i, ZoneType.Landfill);
    state.waste.landfill = [{ tile: i, stored: W.landfill.capacityPerTile, remainder: 0 }];
    expect(landfillDiagnostics(state, i)).toMatchObject({ intakeStop: 'full', intakeLimit: 0, fill: 1 });
    expect(monthsToEmpty(W.landfill.capacityPerTile, 0, 10)).toBeNull();
    // A full tile empties in about eight years once it stops taking waste (P2-D30), not decades.
    expect(monthsToEmpty(W.landfill.capacityPerTile, 0)).toBe(94);
  });
});
