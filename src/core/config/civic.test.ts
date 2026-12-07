import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CIVIC_KINDS, DEPARTMENTS, MAX_FOOTPRINT_SIDE, SERVICE_KINDS, UTILITY_KINDS, type PlaceableKind } from '../types.ts';
import { BALANCE } from './balance.ts';
import {
  catalogSpec,
  DEFAULT_POWER_KIND,
  DEFAULT_WATER_KIND,
  defaultKindOf,
  EXPENSE_LINES,
  KIND_ROLES,
  kindsOf,
  kindsOfDepartment,
  kindsOfRole,
  PLACEABLE_KINDS,
  placeableSpec,
  producesFor,
  serviceOfKind,
  utilityKindsOf,
} from './civic.ts';

/** GAME_DESIGN proto-3 §2: id → [w, h, cost, upkeep]. The catalog must say exactly this. */
const GAME_DESIGN_TABLE: Readonly<Record<PlaceableKind, readonly [number, number, number, number]>> = {
  police_post: [1, 1, 80, 40],
  police_station: [3, 2, 250, 125],
  police_headquarters: [3, 3, 800, 250],
  fire_station: [1, 2, 250, 125],
  fire_headquarters: [3, 2, 800, 250],
  primary_school: [2, 2, 300, 400],
  secondary_school: [4, 4, 1050, 750],
  clinic: [2, 2, 400, 400],
  medical_center: [3, 3, 1100, 1200],
  lawn: [1, 1, 40, 5],
  park: [1, 1, 40, 5],
  playground: [1, 1, 90, 10],
  square: [1, 1, 90, 10],
  green: [2, 2, 160, 15],
  plaza: [2, 2, 210, 25],
  large_park: [3, 3, 320, 25],
  large_plaza: [3, 3, 400, 35],
  // Proto-5 (P5-01): SC4 Beach, BALANCE §24 P; size AP-58.
  beach: [3, 2, 70, 5],
  wind_turbine: [2, 1, 500, 50],
  gas_plant: [4, 4, 9000, 400],
  coal_plant: [4, 4, 10000, 250],
  oil_plant: [4, 4, 17000, 600],
  water_tower: [1, 1, 150, 50],
  water_pump: [1, 1, 1400, 350],
  // GAME_DESIGN proto-4 §1 (BALANCE §15 P).
  water_treatment: [7, 6, 15000, 350],
  recycling_center: [3, 2, 5000, 350],
  waste_to_energy: [4, 4, 25000, 1000],
};

describe('proto-3 catalog (P3-00, GAME_DESIGN §2)', () => {
  it('has one record for every utility and civic kind, none for R/C/I', () => {
    expect([...PLACEABLE_KINDS].sort()).toEqual([...UTILITY_KINDS, ...CIVIC_KINDS].sort());
    expect(PLACEABLE_KINDS).toHaveLength(27); // proto-4 added the water treatment plant (P4-00), proto-5 the beach (P5-01)
    for (const kind of PLACEABLE_KINDS) expect(placeableSpec(kind).kind).toBe(kind);
    for (const zone of ['R', 'C', 'I', 'landfill', 'power_plant', 'school', 'hospital', 'incinerator']) expect(catalogSpec(zone)).toBeNull();
  });

  it('every kind of GAME_DESIGN §2 with its SC4 size, price and upkeep', () => {
    expect(Object.keys(GAME_DESIGN_TABLE).sort()).toEqual([...PLACEABLE_KINDS].sort());
    for (const kind of PLACEABLE_KINDS) {
      const [w, h, cost, upkeep] = GAME_DESIGN_TABLE[kind];
      expect(placeableSpec(kind), kind).toMatchObject({ w, h, cost, upkeep });
      expect(w <= MAX_FOOTPRINT_SIDE && h <= MAX_FOOTPRINT_SIDE, kind).toBe(true);
    }
  });

  it('SC4 numbers of each role: strength and radius, places, output, park effects', () => {
    expect(placeableSpec('police_post')).toMatchObject({ strength: 100, strengthEdge: 0, radius: 12 });
    expect(placeableSpec('police_station')).toMatchObject({ strength: 200, strengthEdge: 0, radius: 24 });
    expect(placeableSpec('police_headquarters')).toMatchObject({ strength: 300, strengthEdge: 0, radius: 37 });
    for (const kind of kindsOf('fire')) expect(placeableSpec(kind)).toMatchObject({ strength: 200, strengthEdge: 50 });
    expect(placeableSpec('fire_headquarters').radius).toBe(37);
    expect(placeableSpec('primary_school')).toMatchObject({ places: 500, radius: 24, fleetShare: 100 / 400 });
    expect(placeableSpec('secondary_school')).toMatchObject({ places: 750, radius: 32, fleetShare: 100 / 750 });
    expect(placeableSpec('clinic')).toMatchObject({ places: 500, radius: 24, fleetShare: 100 / 400 });
    expect(placeableSpec('medical_center')).toMatchObject({ places: 3000, radius: 37, fleetShare: 100 / 1200 });
    expect(placeableSpec('coal_plant').output).toEqual({ resource: 'power', amount: 6000 });
    expect(placeableSpec('coal_plant').air).toEqual({ strength: 200, radius: 16 });
    expect(placeableSpec('wind_turbine').air).toBeNull();
    expect(placeableSpec('water_pump').output).toEqual({ resource: 'water', amount: 20000 });
    expect(placeableSpec('water_tower').consumption).toEqual({ power: 1, water: 0 });
    expect(placeableSpec('waste_to_energy').output).toEqual({ resource: 'power', amount: 5000 });
    expect(placeableSpec('large_park').parkEffect).toEqual({ res: { strength: 75, radius: 45 }, com: { strength: 30, radius: 15 } });
    expect(placeableSpec('large_park').air).toEqual({ strength: -15, radius: 6 });
    expect(placeableSpec('playground').parkEffect?.com).toEqual({ strength: 0, radius: 0 });
  });

  it('roles, departments and budget lines', () => {
    expect(new Set(PLACEABLE_KINDS.map((k) => placeableSpec(k).role))).toEqual(new Set(KIND_ROLES));
    for (const kind of UTILITY_KINDS) {
      const s = placeableSpec(kind);
      expect(s.class).toBe('utility');
      // Power and water are departments since proto-4 (P4-00, DECISIONS P4-D07).
      expect(s.department).toBe(s.role);
      expect(s.expenseLine).toBe(s.role);
      // Every utility produces its resource, but the water treatment plant, which cleans water (P4-04).
      expect(s.output?.resource ?? null).toBe(kind === 'water_treatment' ? null : s.role);
    }
    for (const kind of CIVIC_KINDS) {
      const s = placeableSpec(kind);
      expect(s.class).toBe('civic');
      expect(DEPARTMENTS).toContain(s.department);
      expect(s.expenseLine).toBe(s.department);
      expect(EXPENSE_LINES).toContain(s.expenseLine);
      // Police, fire, schools and health work without a road (P3-05–P3-07); every other civic kind needs one.
      expect(s.needs.road).toBe(s.service === null);
    }
    expect(DEPARTMENTS.flatMap(kindsOfDepartment).sort()).toEqual([...CIVIC_KINDS].sort()); // civic kinds only: utilities are in power and water
    expect(kindsOfRole('parks')).toEqual(['lawn', 'park', 'playground', 'square', 'green', 'plaza', 'large_park', 'large_plaza', 'beach']);
    expect(kindsOfDepartment('waste')).toEqual(['recycling_center', 'waste_to_energy']);
    expect(utilityKindsOf('power')).toEqual(['wind_turbine', 'gas_plant', 'coal_plant', 'oil_plant']);
    expect(utilityKindsOf('water')).toEqual(['water_tower', 'water_pump']);
  });

  it('several kinds per service; the default kind is the successor of the proto-2 building', () => {
    expect(kindsOf('police')).toEqual(['police_post', 'police_station', 'police_headquarters']);
    expect(kindsOf('fire')).toEqual(['fire_station', 'fire_headquarters']);
    expect(kindsOf('education')).toEqual(['primary_school', 'secondary_school']);
    expect(kindsOf('health')).toEqual(['clinic', 'medical_center']);
    for (const service of SERVICE_KINDS) {
      expect(kindsOf(service)).toContain(defaultKindOf(service));
      for (const kind of kindsOf(service)) expect(serviceOfKind(kind)).toBe(service);
    }
    expect(SERVICE_KINDS.map(defaultKindOf)).toEqual(['police_station', 'fire_station', 'primary_school', 'clinic']);
    expect([DEFAULT_POWER_KIND, DEFAULT_WATER_KIND]).toEqual(['coal_plant', 'water_pump']);
    expect(serviceOfKind('R')).toBeNull();
    expect(serviceOfKind('park')).toBeNull();
    expect(producesFor('gas_plant')).toBe('power');
    expect(producesFor('water_tower')).toBe('water');
    // The waste plant makes power from waste, but it is not a utility of the network until P3-09/P3-10.
    expect(producesFor('waste_to_energy')).toBeNull();
    expect(producesFor('I')).toBeNull();
  });

  it('own funding for police, fire, schools, health and power plants (GAME_DESIGN §3); buses and ambulances only at schools and health', () => {
    const funded = PLACEABLE_KINDS.filter((k) => placeableSpec(k).buildingFunding);
    expect(funded.sort()).toEqual([...kindsOf('police'), ...kindsOf('fire'), ...kindsOf('education'), ...kindsOf('health'), ...utilityKindsOf('power'), 'waste_to_energy'].sort());
    const fleet = PLACEABLE_KINDS.filter((k) => placeableSpec(k).fleetShare > 0);
    expect(fleet.sort()).toEqual([...kindsOf('education'), ...kindsOf('health')].sort());
  });

  it('whole non-negative numbers, flammability 0–255, demolition below the price', () => {
    for (const kind of PLACEABLE_KINDS) {
      const s = placeableSpec(kind);
      for (const n of [s.cost, s.upkeep, s.demolishCost, s.buildDays, s.powerUse, s.waterUse, s.capacity, s.radius, s.strength, s.places]) {
        expect(Number.isInteger(n) && n >= 0, `${kind}: ${n}`).toBe(true);
      }
      expect(s.cost).toBeGreaterThan(0);
      expect(s.upkeep).toBeGreaterThan(0);
      expect(s.demolishCost).toBeGreaterThan(0);
      expect(s.demolishCost).toBeLessThan(s.cost);
      expect(s.flammability >= 0 && s.flammability <= 255, kind).toBe(true);
      expect(s.fleetShare >= 0 && s.fleetShare < 1, kind).toBe(true);
    }
  });

  it('the bridge keeps the proto-2 rule values of the successor kinds (DECISIONS P3-D09)', () => {
    // The networks left the bridge's units with P3-10: a station's capacity is its SC4 output in MWh or m³ a month, a
    // kind draws its SC4 consumption (a pump 3 MWh, a tower 1, a kiosk 1 MWh and 1 m³ — AP-20).
    expect(placeableSpec('coal_plant').capacity).toBe(6000);
    expect(placeableSpec('wind_turbine').capacity).toBe(200);
    expect(placeableSpec('water_pump')).toMatchObject({ capacity: 20000, powerUse: 3, waterUse: 0 });
    expect(placeableSpec('water_tower')).toMatchObject({ capacity: 2400, powerUse: 1, waterUse: 0 });
    expect(placeableSpec('police_post')).toMatchObject({ powerUse: 1, waterUse: 1 });
    expect(placeableSpec('coal_plant')).toMatchObject({ powerUse: 0, waterUse: 0 });
    expect(BALANCE.bridge).not.toHaveProperty('powerUnitsPerMWh');
    expect(BALANCE.bridge).not.toHaveProperty('waterUnitsPerM3');
    // The air of the plants is SC4's since P3-08 (no bridge: from the footprint's edge, AP-12).
    expect(placeableSpec('coal_plant').air).toEqual({ strength: 200, radius: 16 });
    // The services left the bridge's places and reach: police and fire with P3-05, P3-06 (fields), schools and
    // health with P3-07 (SC4 places within the SC4 radius from the centre).
    expect(placeableSpec('police_station')).toMatchObject({ capacity: 0, strength: 200, radius: 24, buildDays: 45 });
    expect(placeableSpec('fire_station')).toMatchObject({ capacity: 0, strength: 200, strengthEdge: 50, radius: 24, buildDays: 45 });
    expect(placeableSpec('primary_school')).toMatchObject({ capacity: 0, places: 500, radius: 24, buildDays: 60 });
    expect(placeableSpec('medical_center')).toMatchObject({ capacity: 0, places: 3000, radius: 37, buildDays: 60 });
    expect(BALANCE.bridge).not.toHaveProperty('serviceCapacity');
    expect(BALANCE.bridge).not.toHaveProperty('serviceReach');
    // The waste plants left the bridge with P3-09: a recycling centre serves 25 000 residents, the waste-to-energy
    // plant burns 500 a month (`sanitation`); recycling needs a road and power, the burner (a power plant) a road.
    expect(placeableSpec('recycling_center')).toMatchObject({ capacity: BALANCE.sanitation.recycling.residents, needs: { road: true, power: true, water: false } });
    expect(placeableSpec('waste_to_energy')).toMatchObject({ capacity: BALANCE.sanitation.burning.perMonth, needs: { road: true, power: false, water: false } });
    expect(placeableSpec('waste_to_energy').waterUse).toBeGreaterThan(0);
    expect(BALANCE.bridge).not.toHaveProperty('recyclingCapacity');
    expect(BALANCE.bridge).not.toHaveProperty('burnCapacity');
    // Parks left the bridge's bonus and reach with P3-08: their radius is the larger SC4 effect.
    expect(placeableSpec('park')).toMatchObject({ radius: 15, buildDays: 10 });
    expect(placeableSpec('plaza')).toMatchObject({ radius: 25, buildDays: 20 });
    expect(BALANCE.bridge).not.toHaveProperty('parkBonus');
    expect(BALANCE.bridge).not.toHaveProperty('pollutionStrength');
    // A kind needs a resource exactly when it draws some — except the four services, which draw both and need
    // neither (P3-05–P3-07); parks and plants need only a road.
    for (const kind of PLACEABLE_KINDS) {
      const s = placeableSpec(kind);
      if (s.service !== null) {
        expect(s.needs, kind).toEqual({ road: false, power: false, water: false });
        expect(s.powerUse > 0 && s.waterUse > 0, kind).toBe(true);
        continue;
      }
      if (s.role === 'waste') continue; // they draw water without needing it (P3-09)
      if (kind === 'water_treatment') {
        // It needs power, draws water when watered and does not need it (BALANCE §15 P: pipes it does not need).
        expect(s.needs, kind).toEqual({ road: true, power: true, water: false });
        expect([s.powerUse, s.waterUse]).toEqual([50, 100]);
        continue;
      }
      expect(s.needs.power, kind).toBe(s.powerUse > 0);
      expect(s.needs.water, kind).toBe(s.waterUse > 0);
    }
    for (const kind of [...kindsOfRole('parks'), ...utilityKindsOf('power')]) expect(placeableSpec(kind).needs).toEqual({ road: true, power: false, water: false });
    for (const kind of utilityKindsOf('water')) expect(placeableSpec(kind).needs).toEqual({ road: true, power: true, water: false });
    // Sources of air (P3-08): the plants that burn fuel, the pump, the waste plants, the treatment plant (1 / 3, P4-00); parks clean.
    const sources = PLACEABLE_KINDS.filter((k) => (placeableSpec(k).air?.strength ?? 0) > 0);
    expect(sources.sort()).toEqual(['coal_plant', 'gas_plant', 'oil_plant', 'recycling_center', 'waste_to_energy', 'water_pump', 'water_treatment']);
    const cleaners = PLACEABLE_KINDS.filter((k) => (placeableSpec(k).air?.strength ?? 0) < 0);
    expect(cleaners.sort()).toEqual(['green', 'large_park', 'lawn', 'park', 'playground']);
  });

  it('every number of the catalog section has a source comment (P3-D06)', () => {
    const text = readFileSync(new URL('./balance-proto3.ts', import.meta.url), 'utf8');
    const catalog = text.slice(text.indexOf('  catalog: {'), text.indexOf('  } satisfies {'));
    // Each kind row follows a comment that names a BALANCE section or an approximation.
    const rows = catalog.split('\n').filter((line) => /^\s+\w+: \{ w: /.test(line));
    expect(rows).toHaveLength(25);
    const groups = catalog.split(/\n\s{4}\w+: \{\n/).slice(1);
    for (const group of groups) expect(group, group.slice(0, 80)).toMatch(/BALANCE §\d+|AP-\d+/);
  });

  it('records are frozen: callers cannot change the catalog', () => {
    expect(Object.isFrozen(placeableSpec('primary_school'))).toBe(true);
  });
});
