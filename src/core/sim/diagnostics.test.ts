import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, stampPlant } from '../rules/test-helpers.ts';
import { ZoneType, type BuildingStage } from '../types.ts';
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
import { withinRadius } from './service-allocation.ts';
import { allocateServices, servicePlaces } from './services.ts';
import { cityRisks, criminality, educationTarget, suppression, unemploymentCrime } from './social.ts';
import { decomposeLandfills } from './waste.ts';
import { desirabilityTermsAt } from './fields.ts';
import { effectiveCapacity } from './finance.ts';
import { recomputeUtilities } from './utilities.ts';
import { maxStageOf } from './stages.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

const W = BALANCE.waste;
const L = BALANCE.sanitation.landfill;

describe('zoneDiagnostics (P2-11)', () => {
  it('services, indicators and backlog come from the allocation, the risks and the indicator targets', () => {
    const { state, near, far } = troubleTown();
    const ctx = diagnosticsContext(state);
    const services = allocateServices(state);
    const risks = new Map(cityRisks(state).map((r) => [r.id, r]));
    for (const b of [...near, ...far]) {
      const d = zoneDiagnostics(state, ctx, b);
      for (const s of d.services) {
        if (s.service === 'police' || s.service === 'fire') continue; // fields, no places (P3-05, P3-06): below
        const c = services[s.service].consumers.find((x) => x.id === b.id)!;
        expect({ demand: s.demand, served: s.served, gap: s.gap }).toEqual({ demand: c.demand, served: c.served, gap: c.gap });
      }
      // The unfunded police station would reach every house: none has police, for that reason.
      expect(d.services.find((s) => s.service === 'police')).toMatchObject({ demand: 0, strength: 0, coverage: 0, gap: 'not_working', reached: false });
      expect(d.crime).toBe(risks.get(b.id)!.crime);
      expect(d.fireRisk).toBe(risks.get(b.id)!.fireRisk);
      const edu = d.services.find((s) => s.service === 'education')!;
      expect(d.education).toEqual({ value: b.education, target: educationTarget(edu.coverage) });
    }
    // The southern houses: street waste over the harmless backlog, with its penalties.
    const south = zoneDiagnostics(state, ctx, far[0]!);
    // Desirability: the garbage term of a home lot with 8 units too many (P3-08: −50 from 20).
    expect(south.backlog).toMatchObject({ units: 12, free: W.street.freePerBuilding, reachable: true, desirability: -20, health: -8, fireRisk: 8 });
    expect(south.services.find((s) => s.service === 'health')!.gap).toBe('out_of_range');
  });

  it('a building without demand of a service is "not needed": reached or not, never 100% served', () => {
    const state = blankGame();
    stampPlant(state);
    stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
    civic(state, 'primary_school', 2, HIGHWAY_ROW + 1);
    const shop = lot(state, 5, HIGHWAY_ROW + 1, { kind: 'C' });
    const far = lot(state, 28, HIGHWAY_ROW + 1, { kind: 'C' }); // 25.5 tiles from the school's centre
    recomputeUtilities(state);
    const school = (id: number) => zoneDiagnostics(state, diagnosticsContext(state), state.buildingIndex.get(id)!).services.find((s) => s.service === 'education')!;
    expect(school(shop.id)).toMatchObject({ demand: 0, gap: 'not_needed', reached: true, coverage: 1, strength: null });
    expect(school(far.id)).toMatchObject({ demand: 0, gap: 'not_needed', reached: false, coverage: 0 });
    // Shops have no education or health indicators.
    expect(zoneDiagnostics(state, diagnosticsContext(state), shop)).toMatchObject({ education: null, health: null });
  });

  it('police (P3-05): the strength of the field on the footprint and the share of crime it prevents; why there is none', () => {
    const state = blankGame();
    const station = civic(state, 'police_station', 2, HIGHWAY_ROW + 1); // no power or water: works all the same
    const shop = lot(state, 5, HIGHWAY_ROW + 1, { kind: 'C' });
    const home = lot(state, 18, HIGHWAY_ROW + 1);
    const far = lot(state, 30, HIGHWAY_ROW + 1);
    const ctx = diagnosticsContext(state);
    const police = (b: typeof shop) => zoneDiagnostics(state, ctx, b).services.find((s) => s.service === 'police')!;
    const near = ctx.crime.strength.get(shop.id)!;
    expect(near).toBeGreaterThan(BALANCE.crime.suppression.full);
    expect(police(shop)).toMatchObject({ demand: 0, served: 0, gap: 'none', reached: true, coverage: 1, strength: near });
    const mid = police(home);
    expect(mid.strength!).toBeGreaterThan(0);
    expect(mid.strength!).toBeLessThan(BALANCE.crime.suppression.full);
    expect(mid.coverage).toBeCloseTo(mid.strength! / BALANCE.crime.suppression.full, 10);
    expect(police(far)).toMatchObject({ gap: 'out_of_range', reached: false, strength: 0, coverage: 0 });
    // Unfunded: the houses its field would reach have no police because it does not work.
    applyDepartmentFunding(state, 'police', 0);
    const stopped = diagnosticsContext(state);
    expect(zoneDiagnostics(state, stopped, shop).services.find((s) => s.service === 'police')).toMatchObject({ gap: 'not_working', strength: 0 });
    expect(zoneDiagnostics(state, stopped, far).services.find((s) => s.service === 'police')).toMatchObject({ gap: 'out_of_range' });
    expect(zoneDiagnostics(state, stopped, home).crime).toBe(stopped.crime.byId.get(home.id));
    expect(station.state).toBe('active');
  });

  it('density: what the lot allows and whether the building stands above it', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, 20);
    const low = lot(state, 11, 8, { stage: (maxStageOf('R', 'low') + 1) as BuildingStage, density: 'low' });
    const medium = lot(state, 11, 9, { stage: maxStageOf('R', 'medium') as BuildingStage, density: 'medium' });
    const high = lot(state, 11, 10, { stage: maxStageOf('R', 'high') as BuildingStage, density: 'high' });
    // P5-02: density bounds the stage (`stages.bands`): R low up to 3, medium up to 6, high up to 8; no merge any more.
    expect(densityLimit(state, low, low)).toEqual({ density: 'low', maxStage: maxStageOf('R', 'low'), above: true });
    expect(densityLimit(state, medium, medium)).toEqual({ density: 'medium', maxStage: maxStageOf('R', 'medium'), above: false });
    expect(densityLimit(state, high, high)).toEqual({ density: 'high', maxStage: maxStageOf('R', 'high'), above: false });
    expect(densityLimit(state, { x: 20, y: 20, w: 1, h: 1 })).toMatchObject({ density: 'none', maxStage: 0 });
  });

  it('the shortage factor is the population ramp', () => {
    const state = blankGame();
    state.stats.population = 3000;
    expect(shortageView(state)).toEqual({ factor: 0.5, ramp: 0.5 });
  });
});

describe('crime and flammability breakdowns (P3-14)', () => {
  it('the terms add up to what the city reads: crime after the police, flammability of the hazard', () => {
    const { state, near, far } = troubleTown();
    state.stats.unemployment = 0.12;
    civic(state, 'police_station', near[0]!.x + 1, near[0]!.y + 2);
    const ctx = diagnosticsContext(state);
    let homes = 0;
    let workplaces = 0;
    for (const b of [...near, ...far]) {
      const d = zoneDiagnostics(state, ctx, b);
      const c = d.crimeParts!;
      expect(c.crime).toBe(ctx.crime.byId.get(b.id));
      expect(c.strength).toBe(ctx.crime.strength.get(b.id));
      expect(c.prevented).toBeCloseTo(suppression(c.strength), 12);
      if (b.kind === 'R') {
        homes += 1;
        expect(c.source).toBe('home');
        expect(c.criminality).toBeCloseTo(criminality(b.education), 12);
        expect(c.unemployment).toBeCloseTo(unemploymentCrime(0.12), 12);
        // The home's index: (criminality + unemployment) × ordinances on the scale fullScale % = 100.
        expect(c.raw).toBeCloseTo((((c.criminality ?? 0) + (c.unemployment ?? 0)) * c.ordinance * 100) / BALANCE.crime.fullScale, 9);
      } else {
        workplaces += 1;
        expect(c).toMatchObject({ source: 'district', criminality: null, unemployment: null });
      }
      expect(Math.min(100, Math.max(0, Math.round(c.raw * (1 - c.prevented))))).toBe(c.crime);
      if (c.strength > 0) expect(c.prevented).toBeGreaterThan(0);
      const f = d.fireParts!;
      expect(f.total).toBe(d.flammability);
      const factor = (f.noWater ? BALANCE.fire.noWater : 1) * (f.abandoned ? BALANCE.fire.abandoned : 1) * f.ordinance;
      expect(Math.round(Math.min(BALANCE.fire.max, (f.base + f.waste) * factor))).toBe(f.total);
    }
    expect(homes).toBeGreaterThan(0);
    expect(workplaces + homes).toBe(near.length + far.length);
  });
});

describe('facilityDiagnostics (P2-11)', () => {
  it('status, funding, capacity, what it serves of the demand in its reach, its grade, overload', () => {
    const { state, police, school, hospital, near } = troubleTown();
    // P5-02: a 1×1 stage-3 house holds `capacityOf` residents (AP-47), too few to fill the clinic's 50 places; the
    // houses by it at stage 6 ask for more than it has, as the town's stage-3 houses of proto-4 did.
    for (const b of near) b.stage = 6;
    recomputeUtilities(state);
    const ctx = diagnosticsContext(state);
    const d = facilityDiagnostics(state, ctx, hospital);
    const spec = placeableSpec('clinic');
    const a = allocateServices(state).health;
    // Independent: the demand of consumers with a road within its radius (14.4 at 60 % ambulances) of its centre.
    let demand = 0;
    let unserved = 0;
    for (const c of a.consumers) {
      const b = state.buildingIndex.get(c.id)!;
      if (c.gap === 'no_road' || !withinRadius(hospital, b, 14.4)) continue;
      demand += c.demand;
      unserved += c.demand - c.served;
    }
    expect(d).toMatchObject({
      status: 'working',
      shortages: [],
      department: 'health',
      funding: 10,
      nominal: spec.places,
      effective: servicePlaces('clinic', 10),
      served: a.facilities[0]!.served,
      demandInReach: demand,
      unservedInReach: unserved,
      places: 50,
      users: demand,
      overloaded: true,
      radius: 14.4,
      upkeepFull: spec.upkeep,
    });
    expect(d.grade).toBeCloseTo((5 * 50) / demand, 12);
    expect(d.upkeep).toBeLessThan(spec.upkeep);
    // The school works without a road (P3-07); its own funding at 0 % stops it.
    expect(facilityDiagnostics(state, ctx, school)).toMatchObject({ status: 'unfunded', shortages: ['no_road', 'no_power', 'no_water'], effective: 0, served: 0, radius: 0, grade: null, overloaded: false });
    expect(facilityDiagnostics(state, ctx, police)).toMatchObject({ status: 'unfunded', funding: 0, effective: 0, radius: 0, grade: null });
  });

  it('schools and health (P3-07): places and radius at their funding, works without a road, power and water', () => {
    const state = blankGame({ highwayRow: null });
    const school = civic(state, 'secondary_school', 2, 2);
    const ctx = diagnosticsContext(state);
    expect(facilityDiagnostics(state, ctx, school)).toMatchObject({
      status: 'working',
      shortages: ['no_road', 'no_power', 'no_water'],
      service: 'education',
      nominal: 750,
      effective: 750,
      radius: 32,
      served: 0,
      places: 750,
      users: 0,
      grade: 5,
      overloaded: false,
    });
    school.fleetFunding = 50;
    school.funding = 110;
    expect(facilityDiagnostics(state, diagnosticsContext(state), school)).toMatchObject({ effective: servicePlaces('secondary_school', 110), radius: 16 });
  });

  it('police (P3-05): strength at its centre and the radius of its field at its funding, what it works without', () => {
    const state = blankGame();
    const station = civic(state, 'police_headquarters', 2, HIGHWAY_ROW + 1); // no power or water
    const remote = civic(state, 'police_post', 20, 20); // no road either
    const ctx = diagnosticsContext(state);
    const spec = placeableSpec('police_headquarters');
    expect(facilityDiagnostics(state, ctx, station)).toMatchObject({
      status: 'working',
      shortages: ['no_power', 'no_water'],
      service: 'police',
      nominal: 300,
      effective: 300,
      radius: 37,
      served: null,
      demandInReach: null,
      unservedInReach: null,
      overloaded: false,
      upkeepFull: spec.upkeep,
    });
    expect(facilityDiagnostics(state, ctx, remote).shortages).toEqual(['no_road', 'no_power', 'no_water']);
    applyDepartmentFunding(state, 'police', 50);
    expect(facilityDiagnostics(state, diagnosticsContext(state), station)).toMatchObject({ funding: 50, effective: 150, radius: 18.5 });
    state.economy.strikes.police = { untilTick: 9999 };
    expect(facilityDiagnostics(state, diagnosticsContext(state), station)).toMatchObject({ effective: 30, radius: 3.7 });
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
    // One park: the parks term is its own contribution, capped (R 24, C 20, P3-08).
    expect(d.termMean).toBeCloseTo(term / 9, 9);
    expect(d.ownMean).toBeGreaterThanOrEqual(d.termMean);
    expect(d.ownMax).toBeCloseTo(50 * (1 - Math.sqrt(5) / 15)); // Res 50 / 15 on the R lot at (9, row + 3)
    expect(most).toBe(BALANCE.parks.cap.R);
    expect(d).toMatchObject({ radius: 15, res: { strength: 50, radius: 15 }, com: { strength: 30, radius: 15 }, cap: { R: 24, C: 20 }, neglected: false });
    applyDepartmentFunding(state, 'parks', 50);
    expect(parkDiagnostics(state, park).neglected).toBe(true);
    applyDepartmentFunding(state, 'parks', 0);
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
    state.waste.landfill = [{ tile: i, stored: 200, remainder: 0 }];
    const d = landfillDiagnostics(state, i)!;
    expect(d).toMatchObject({
      stored: 200,
      capacity: L.capacityPerTile,
      free: L.capacityPerTile - 200,
      access: true,
      intakeLimit: L.intakePerTile,
      intakeStop: null,
      // 7 % of 200 is 14 whether it takes waste or not (P3-09: the floor of P2-D41 is gone), at most 15.
      decay: 14,
      decayPermille: L.decayPermille,
      decayMax: L.decayMaxPerTile,
      canDezone: false,
      tiles: 2,
    });
    expect(landfillDiagnostics(state, far)).toMatchObject({ stored: 0, access: false, intakeLimit: 0, intakeStop: 'no_road', canDezone: true, monthsToEmpty: 0 });
    applyDepartmentFunding(state, 'waste', 0);
    expect(landfillDiagnostics(state, i)).toMatchObject({ intakeStop: 'unfunded', intakeLimit: 0 });
    expect(landfillDiagnostics(state, 0)).toBeNull();

    // Months to empty: the decomposition of the month step, run until nothing is left.
    const months = d.monthsToEmpty!;
    expect(months).toBe(monthsToEmpty(200, 0));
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
    state.waste.landfill = [{ tile: i, stored: L.capacityPerTile, remainder: 0 }];
    expect(landfillDiagnostics(state, i)).toMatchObject({ intakeStop: 'full', intakeLimit: 0, fill: 1, decay: 15 });
    expect(monthsToEmpty(L.capacityPerTile, 0, 10)).toBeNull();
    // A full tile empties in about seven years once it stops taking waste (SC4: ~6–7, BALANCE §16 D).
    expect(monthsToEmpty(L.capacityPerTile, 0)).toBe(89);
  });
});
