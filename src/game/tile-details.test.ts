import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { placeableSpec } from '../core/config/civic.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, stampPlaceable, stampPlant, wire } from '../core/rules/test-helpers.ts';
import { lot, pinDemand, place, roadColumn, setDesirability, zoneRect } from '../core/sim/growth-fixtures.ts';
import { desirabilityTermsAt, recomputeFields } from '../core/sim/fields.ts';
import { shortageView } from '../core/sim/diagnostics.ts';
import { troubleTown } from '../core/sim/diagnostics-fixtures.ts';
import { kindUpkeepAt, upkeepAtFunding } from '../core/sim/finance.ts';
import { allocateServices, serviceDemandOf } from '../core/sim/services.ts';
import { capacityOf, maxStageOf, stageUse } from '../core/sim/stages.ts';
import { recomputeUtilities } from '../core/sim/utilities.ts';
import { describeTile } from './tile-details.ts';
import { applyDepartmentFunding } from '../core/rules/cmd-finance.ts';

describe('describeTile', () => {
  it('is null off the map', () => {
    const state = blankGame();
    expect(describeTile(state, -1, 0)).toBeNull();
    expect(describeTile(state, 0, 32)).toBeNull();
  });

  it('describes zone, roads and access', () => {
    const state = blankGame();
    roadColumn(state, 10, HIGHWAY_ROW + 1, HIGHWAY_ROW + 4);
    run(state, { type: 'buildRoad', path: [{ x: 20, y: 20 }, { x: 21, y: 20 }] });
    run(state, { type: 'zone', rect: { x: 11, y: 6, w: 1, h: 1 }, zone: 'C' });

    expect(describeTile(state, 3, HIGHWAY_ROW)).toMatchObject({ road: 'highway', roadConnected: true });
    expect(describeTile(state, 10, HIGHWAY_ROW + 2)).toMatchObject({ road: 'road', roadConnected: true });
    expect(describeTile(state, 20, 20)).toMatchObject({ road: 'road', roadConnected: false });
    expect(describeTile(state, 11, 6)).toMatchObject({ zone: 'C', road: null, access: true, building: null });
    expect(describeTile(state, 25, 28)).toMatchObject({ zone: null, access: false, power: false, water: false });
  });

  it('describes zone buildings: stage, state, capacity, age, needs', () => {
    const state = blankGame();
    state.tick = 30 * 14 + 5;
    const home = stampBuilding(state, { x: 2, y: 10, kind: 'R', stage: 4, bornAt: 30 * 2 });
    stampBuilding(state, { x: 4, y: 10, kind: 'I', stage: 2, state: 'abandoned', troubleMonths: 2 });
    stampBuilding(state, { x: 6, y: 10, kind: 'C', state: 'construction', readyAt: state.tick + 12, bornAt: state.tick - 8 });
    const shop = stampBuilding(state, { x: 8, y: 10, kind: 'C', stage: 3, w: 2, h: 2 });

    expect(describeTile(state, 2, 10)?.building).toMatchObject({
      kind: 'R',
      stage: 4,
      state: 'active',
      capacity: capacityOf(home),
      capacityUnit: 'residents',
      // P5-02 (AP-57): by capacity; stage 4 of R2 needs water (X38).
      powerUse: stageUse(home, 'power'),
      waterUse: stageUse(home, 'water'),
      ageMonths: 12,
      readyInDays: null,
      output: null,
    });
    expect(describeTile(state, 4, 10)?.building).toMatchObject({ state: 'abandoned', capacity: 0, capacityUnit: 'jobs', troubleMonths: 2, powerUse: 0 });
    expect(describeTile(state, 6, 10)?.building).toMatchObject({ state: 'construction', capacity: 0, readyInDays: 12 });
    expect(stageUse(home, 'water')).toBeGreaterThan(0);
    // Any tile of a larger lot shows the whole building.
    expect(describeTile(state, 9, 11)?.building).toMatchObject({ stage: 3, capacity: capacityOf(shop), w: 2, h: 2 });
  });

  it('describes utilities: output, whether they work, upkeep', () => {
    const state = blankGame();
    const COAL = placeableSpec('coal_plant');
    const PUMP = placeableSpec('water_pump');
    place(state, 'coal_plant', 3, HIGHWAY_ROW + 1); // 4×4: tiles 3..6 × 5..8
    const plant = describeTile(state, 4, HIGHWAY_ROW + 2)?.building;
    expect(plant).toMatchObject({
      kind: 'coal_plant',
      w: COAL.w,
      h: COAL.h,
      output: { resource: 'power', capacity: COAL.capacity, nominal: COAL.capacity, working: true },
      upkeep: COAL.upkeep,
      upkeepFull: COAL.upkeep,
      capacityUnit: null,
    });
    // It takes neither power nor water from the networks: the land section does not warn about either (P4-09 playtest).
    expect(plant?.takes).toEqual({ power: false, water: false });
    // SC4 MWh a month (P3-10); at 50 % of its own funding half of it (AP-17), the catalog's as `nominal`.
    expect(plant?.output?.capacity).toBe(6000);
    run(state, { type: 'setBuildingFunding', id: state.buildings.find((b) => b.kind === 'coal_plant')!.id, funding: 50 });
    expect(describeTile(state, 4, HIGHWAY_ROW + 2)?.building?.output).toMatchObject({ capacity: 3000, nominal: 6000, working: true });
    // The slider shows the mean of the plants (50 %); sparks and strikes keep the department's own level (AP-36).
    expect(describeTile(state, 4, HIGHWAY_ROW + 2)?.building?.funding).toMatchObject({ department: 'power', departmentLevel: 50, departmentOwn: 100 });
    // Halfway through its life (P4-03): 92 % of its output, as new 3 000 at this funding; condition and upkeep follow.
    state.buildings.find((b) => b.kind === 'coal_plant')!.wear = 500_000;
    const aged = describeTile(state, 4, HIGHWAY_ROW + 2)?.building;
    expect(aged?.output).toMatchObject({ capacity: 2760, asNew: 3000, nominal: 6000 });
    expect(aged?.wear).toMatchObject({ condition: 50, share: 0.5, output: 0.92, upkeep: 1.05, ended: false });
    expect(aged?.upkeep).toBe(Math.round(COAL.upkeep * 0.5 * 1.05));
    state.buildings.find((b) => b.kind === 'coal_plant')!.wear = 0;

    place(state, 'water_pump', 20, 20); // far from roads: no access, no power
    expect(describeTile(state, 20, 20)?.building).toMatchObject({
      output: { resource: 'water', capacity: PUMP.capacity, nominal: PUMP.capacity, working: false },
      upkeep: PUMP.upkeep,
      takes: { power: true, water: false },
    });
    expect(describeTile(state, 7, HIGHWAY_ROW + 1)).toMatchObject({ power: true });
    // Every utility kind tells what it produces.
    place(state, 'wind_turbine', 12, HIGHWAY_ROW + 1);
    place(state, 'water_tower', 15, HIGHWAY_ROW + 1);
    expect(describeTile(state, 13, HIGHWAY_ROW + 1)?.building?.output).toMatchObject({ resource: 'power', capacity: placeableSpec('wind_turbine').capacity });
    expect(describeTile(state, 15, HIGHWAY_ROW + 1)?.building?.output).toMatchObject({ resource: 'water', capacity: placeableSpec('water_tower').capacity });
  });

  it('says why the tile does not grow (T15, P2-D51): status, the checklist, the chance when nothing blocks, what drags desirability', () => {
    const state = blankGame();
    pinDemand(state, { R: 50 });
    expect(describeTile(state, 3, 20)?.growth).toEqual({ status: [{ code: 'no_zone' }], next: null, checks: [], chance: null, drags: [], troubleLimit: null });
    // P5-02: a lot of stage 1 (1×1…1×3) touches a road with its front: the tile and the one between it and the highway.
    zoneRect(state, 'R', 3, HIGHWAY_ROW + 1, 1, 2);
    // Nothing is built without power (P3-08): a turbine across the highway, 4 tiles from the lot (P4-01).
    place(state, 'wind_turbine', 7, HIGHWAY_ROW - 2);
    const lotGrowth = describeTile(state, 3, 6)?.growth;
    expect(lotGrowth).toMatchObject({ status: [], next: 'lot' });
    expect(lotGrowth?.checks.map((c) => [c.code, c.blocker])).toEqual([['road', null], ['power', null], ['lot', null], ['demand', null], ['desirability', null]]);
    expect(lotGrowth?.chance).toBeGreaterThan(0);

    // A house next to a power plant: the plant's pollution keeps it at stage 1.
    state.tick = 24 * 30;
    place(state, 'coal_plant', 6, HIGHWAY_ROW + 1);
    place(state, 'water_pump', 10, HIGHWAY_ROW + 1); // next to the plant: in its grid (P4-01)
    lot(state, 5, HIGHWAY_ROW + 2);
    recomputeFields(state);
    const house = describeTile(state, 5, HIGHWAY_ROW + 2)?.growth;
    // P5-03: so unattractive it is under 30 % full — it empties once no longer new (AP-55); stage 2 waits for 300 of its kind.
    expect(house?.status.map((b) => b.code)).toEqual(['too_empty']);
    expect(house?.checks.filter((c) => c.blocker).map((c) => c.blocker!.code)).toEqual(['low_desirability', 'stage_threshold']);
    expect(house?.drags[0]?.term).toBe('air');
    expect(house?.chance).toBeNull();
    setDesirability(state, 90, 5, HIGHWAY_ROW + 2);
    expect(describeTile(state, 5, HIGHWAY_ROW + 2)?.growth?.drags).toEqual([]);

    // Utilities never grow: no section.
    expect(describeTile(state, 6, HIGHWAY_ROW + 1)?.growth).toBeNull();
  });

  it('describes a civic building by its class: no stage, no capacity, catalog upkeep, no growth (P2-00)', () => {
    const state = blankGame();
    stampPlaceable(state, 'primary_school', 12, 12);
    const school = placeableSpec('primary_school');
    const tile = describeTile(state, 13, 13);
    expect(tile?.building).toMatchObject({
      kind: 'primary_school',
      class: 'civic',
      stage: null,
      capacity: 0,
      capacityUnit: null,
      output: null,
      upkeep: school.upkeep,
      powerUse: school.powerUse,
      waterUse: school.waterUse,
    });
    expect(tile?.growth).toBeNull();
    stampBuilding(state, { x: 2, y: 12, kind: 'R', w: 2, h: 3, stage: 3 });
    expect(describeTile(state, 3, 13)?.building).toMatchObject({ class: 'zone', stage: 3, status: null });
  });

  it('a park says whether it works and why not; upkeep is shown either way (P2-02)', () => {
    const state = blankGame();
    stampBuilding(state, { x: 10, y: HIGHWAY_ROW + 2, kind: 'park', state: 'construction', readyAt: 10 });
    stampBuilding(state, { x: 12, y: HIGHWAY_ROW + 2, kind: 'park' });
    stampPlaceable(state, 'plaza', 12, 20);
    const upkeep = placeableSpec('park').upkeep;
    expect(describeTile(state, 10, HIGHWAY_ROW + 2)?.building).toMatchObject({ status: 'construction', upkeep, readyInDays: 10 });
    expect(describeTile(state, 12, HIGHWAY_ROW + 2)?.building).toMatchObject({ status: 'working', upkeep, class: 'civic' });
    expect(describeTile(state, 13, 21)?.building).toMatchObject({ status: 'no_road', upkeep: placeableSpec('plaza').upkeep });
    expect(describeTile(state, 13, 21)?.growth).toBeNull();
    applyDepartmentFunding(state, 'parks', 0);
    expect(describeTile(state, 12, HIGHWAY_ROW + 2)?.building?.status).toBe('unfunded');
    stampBuilding(state, { x: 20, y: HIGHWAY_ROW + 1, kind: 'water_pump' });
    expect(describeTile(state, 20, HIGHWAY_ROW + 1)?.building).toMatchObject({ class: 'utility', status: null });
  });

  it('a service facility says whether it works and why not: power, water, funding (P2-04)', () => {
    const state = blankGame();
    stampPlaceable(state, 'clinic', 1, HIGHWAY_ROW + 1); // 2×2: tiles 1..2 × 5..6
    stampPlaceable(state, 'police_station', 4, HIGHWAY_ROW + 1); // 3×2: tiles 4..6 × 5..6
    stampPlaceable(state, 'fire_station', 8, HIGHWAY_ROW + 1); // 1×2: tiles 8 × 5..6
    recomputeUtilities(state);
    const status = (): unknown => describeTile(state, 2, HIGHWAY_ROW + 2)?.building?.status;
    const police = () => describeTile(state, 5, HIGHWAY_ROW + 2)?.building;
    const fire = () => describeTile(state, 8, HIGHWAY_ROW + 2)?.building;
    const clinic = () => describeTile(state, 2, HIGHWAY_ROW + 2)?.building;
    // Police, fire and clinics work without power and water (P3-05–P3-07): they say what they lack.
    expect(clinic()).toMatchObject({ status: 'working', facility: { shortages: ['no_power', 'no_water'], effective: 500, radius: 24, grade: 5 } });
    expect(police()).toMatchObject({ status: 'working', facility: { shortages: ['no_power', 'no_water'] } });
    expect(fire()).toMatchObject({ status: 'working', facility: { shortages: ['no_power', 'no_water'], effective: 200, radius: 24 } });
    stampPlant(state);
    wire(state); // P4-01: a line from the plant to the services
    expect(clinic()).toMatchObject({ status: 'working', facility: { shortages: ['no_water'] } });
    stampPlaceable(state, 'water_pump', 30, HIGHWAY_ROW - 1);
    recomputeUtilities(state);
    expect(clinic()).toMatchObject({ status: 'working', upkeep: placeableSpec('clinic').upkeep, facility: { shortages: [] } });
    expect(police()).toMatchObject({ status: 'working', facility: { shortages: [] } });
    expect(fire()).toMatchObject({ status: 'working', facility: { shortages: [] } });
    applyDepartmentFunding(state, 'health', 0);
    expect(status()).toBe('unfunded');
    applyDepartmentFunding(state, 'fire', 0);
    expect(fire()).toMatchObject({ status: 'unfunded', facility: { effective: 0, radius: 0 } });
  });
});

describe('describeTile: proto-2 diagnostics (P2-11)', () => {
  it('a home: density and its stage limit, services, indicators, backlog; the breakdown is the function growth reads', () => {
    const { state, near, far } = troubleTown();
    recomputeFields(state);
    const house = near[0]!;
    const tile = describeTile(state, house.x, house.y)!;
    expect(tile.density).toEqual({ density: 'high', maxStage: maxStageOf('R', 'high'), above: false });
    const zone = tile.building!.zoneInfo!;
    const allocation = allocateServices(state);
    for (const s of zone.services) {
      if (s.service === 'police') {
        // A field, no places (P3-05): the unfunded station would reach it.
        expect(s).toMatchObject({ demand: 0, strength: 0, gap: 'not_working' });
        continue;
      }
      if (s.service === 'fire') {
        // A field, no places (P3-06): the town has no fire station.
        expect(s).toMatchObject({ demand: 0, strength: 0, gap: 'out_of_range' });
        continue;
      }
      const c = allocation[s.service].consumers.find((x) => x.id === house.id)!;
      expect(s).toMatchObject({ demand: c.demand, served: c.served, gap: c.gap });
    }
    expect(zone.education?.value).toBe(house.education);
    expect(tile.building!.facility).toBeNull();
    // The breakdown is `desirabilityTermsAt`; right after a recompute its total is the layer growth reads.
    expect(tile.breakdown!.terms).toEqual(desirabilityTermsAt(state, house.x, house.y));
    expect(tile.breakdown!.terms.total).toBe(tile.breakdown!.layer);
    expect(tile.breakdown!.layer).toBe(tile.desirability);
    // Street waste of the southern houses.
    expect(describeTile(state, far[0]!.x, far[0]!.y)!.building!.zoneInfo!.backlog).toMatchObject({ units: 12, reachable: true });
    expect(tile.shortage).toEqual(shortageView(state));
  });

  it('low desirability: the drags come from the same terms, social ones included', () => {
    const { state, far } = troubleTown();
    const b = far[0]!;
    state.tick = 24 * 30;
    pinDemand(state, { R: 60 });
    b.stage = 1;
    recomputeFields(state);
    setDesirability(state, 5, b.x, b.y);
    const tile = describeTile(state, b.x, b.y)!;
    expect(tile.growth!.next).toBe(2);
    expect(tile.growth!.checks.find((c) => c.code === 'desirability')).toMatchObject({ value: 5, blocker: { code: 'low_desirability' } });
    const terms = tile.breakdown!.terms;
    for (const d of tile.growth!.drags) expect(d.value).toBe(Math.round(terms[d.term]));
    expect(tile.growth!.drags.some((d) => d.term === 'garbage')).toBe(true);
  });

  it('a civic building: status, funding, capacity, load and upkeep at its funding; a park its effect', () => {
    const { state, police, school, hospital, near } = troubleTown();
    const p = describeTile(state, hospital.x, hospital.y)!.building!;
    const patients = near.reduce((n, b) => n + serviceDemandOf(b, 'health'), 0);
    expect(p.facility).toMatchObject({ status: 'working', funding: 10, overloaded: patients > 50 });
    // Staff at 10 %, ambulances at 60 % (P3-07): 300 · 0.1 + 100 · 0.6.
    expect(p.upkeep).toBe(Math.round(kindUpkeepAt('clinic', 10, 60)));
    expect(p.upkeep).toBe(90);
    expect(p.upkeepFull).toBe(placeableSpec('clinic').upkeep);
    expect(p.facility).toMatchObject({ places: 50, radius: 14.4 });
    // P5-02: SC4 lot capacities (AP-47) — the small houses by it may fit its 50 places; at 1 % it has 5 and is short.
    hospital.funding = 1;
    const short = describeTile(state, hospital.x, hospital.y)!.building!.facility;
    expect(short).toMatchObject({ funding: 1, places: placeableSpec('clinic').places / 100, overloaded: true });
    hospital.funding = 10;
    expect(describeTile(state, school.x, school.y)!.building!.facility!.status).toBe('unfunded');
    expect(describeTile(state, police.x + 1, police.y + 1)!.building!.facility!.status).toBe('unfunded');
    expect(describeTile(state, police.x, police.y)!.building!.upkeep).toBe(upkeepAtFunding(placeableSpec('police_station').upkeep, 0));
    expect(describeTile(state, hospital.x, hospital.y)!.breakdown).toBeNull();

    const park = stampBuilding(state, { kind: 'park', x: 13, y: 9 });
    const parkTile = describeTile(state, park.x, park.y)!;
    expect(parkTile.building!.park!.lots).toBeGreaterThan(0);
    expect(parkTile.building!.facility).toBeNull();
    expect(parkTile.growth).toBeNull();
  });

  it('a landfill tile: mass, intake, when it can be dezoned; it does not grow', () => {
    const { state, landfillTiles } = troubleTown();
    const i = landfillTiles[0]!;
    const tile = describeTile(state, i % state.world.width, Math.floor(i / state.world.width))!;
    expect(tile.landfill).toMatchObject({ stored: BALANCE.sanitation.landfill.capacityPerTile, intakeStop: 'full', canDezone: false });
    expect(tile.growth).toBeNull();
    expect(tile.density).toBeNull();
    expect(tile.breakdown).toBeNull();
  });
});

describe('describeTile: networks and the station window (P4-07)', () => {
  it('a lot out of reach of the power grid and the pipes says how far and why; a line under it is named', () => {
    const state = blankGame();
    state.world.access.fill(1);
    stampPlaceable(state, 'coal_plant', 24, HIGHWAY_ROW - 4);
    zoneRect(state, 'R', 3, 24, 2, 2);
    recomputeUtilities(state);
    const tile = describeTile(state, 3, 24)!;
    expect(tile.networks.powerCause).toMatchObject({ cause: 'no_power_reach' });
    expect(tile.networks.waterCause).toMatchObject({ cause: 'no_pipe_reach', distance: null });
    expect(tile.networks.grid).toMatchObject({ supply: 0 });
    expect(tile.networks.water).toBeNull();
    // Bare land needs nothing: no cause.
    expect(describeTile(state, 15, 15)!.networks.powerCause).toBeNull();
  });

  it('a plant: its grid and load, how fast it ages; a ruin: what bulldozing and a new one cost', () => {
    const state = blankGame();
    const plant = stampPlant(state);
    wire(state);
    const station = describeTile(state, plant.x + 1, plant.y + 1)!.building!.station!;
    expect(station.network).toMatchObject({ resource: 'power', supply: placeableSpec('coal_plant').capacity });
    expect(station.replace).toBeNull();
    plant.state = 'abandoned';
    plant.abandonCause = 'explosion';
    const ruin = describeTile(state, plant.x + 1, plant.y + 1)!.building!.station!;
    expect(ruin.replace).toEqual({ demolish: placeableSpec('coal_plant').demolishCost, build: placeableSpec('coal_plant').cost });
  });
});
